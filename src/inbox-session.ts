import { announcementText } from "./announcement.ts";
import { FEATURES, parseMessage, PROTOCOL_VERSION, type ChangedEvent, type ClosedEvent, type PushResult, type ReadyEvent } from "./contract.ts";
import type { MessageStore } from "./message-store.ts";
import { RENEW_EVERY_MS, type Ownership } from "./ownership.ts";
import { withCleanNote } from "./provider-note.ts";
import { statusLine, type InboxStatus } from "./status-line.ts";
import { oneLine } from "./text.ts";
import { WakeGate } from "./wake-gate.ts";

export const POLL_MS = 1_000;
export const BATCH_MS = 1_500;
/** Long enough for the previous owner to notice and disconnect its providers. */
export const HANDOVER_MS = 2 * POLL_MS;
/** How long a provider has to acknowledge a change before it is repeated. */
export const REDELIVER_MS = 60_000;
const CHANGES_PER_POLL = 100;
const KEEP_HANDLED_CONTENT_MS = 30 * 24 * 60 * 60 * 1_000;

export type SessionStart = "startup" | "replaced" | "reloaded";

/** What the inbox needs from pi. */
export interface InboxHost {
  ready(event: ReadyEvent): void;
  closed(event: ClosedEvent): void;
  changed(event: ChangedEvent): void;
  announce(text: string): void;
  setToolsActive(active: boolean): void;
  setStatus(text: string): void;
  notify(text: string, level: "info" | "warning" | "error"): void;
  isIdle(): boolean;
}

export interface InboxSessionOptions {
  store: MessageStore;
  ownership: Ownership;
  projectRoot: string;
  host: InboxHost;
}

const describeError = (error: unknown): string => error instanceof Error ? error.message : String(error);

export class InboxSession {
  readonly store: MessageStore;
  readonly #ownership: Ownership;
  readonly #projectRoot: string;
  readonly #host: InboxHost;
  readonly #gate: WakeGate;
  #owns = false;
  #providersConnected = false;
  #lastRenewal = 0;
  #errorReported = false;
  #closed = false;
  #lastDelivered = 0;
  #deliveryStarted = 0;
  #poll: NodeJS.Timeout | undefined;
  #handover: NodeJS.Timeout | undefined;

  constructor({ store, ownership, projectRoot, host }: InboxSessionOptions) {
    this.store = store;
    this.#ownership = ownership;
    this.#projectRoot = projectRoot;
    this.#host = host;
    this.#gate = new WakeGate({
      batchMs: BATCH_MS,
      canWake: () => this.#canWake(),
      wake: () => this.#reportingErrors(() => this.#announce()),
    });
  }

  start(start: SessionStart): void {
    this.#host.setToolsActive(false);
    const owns = start === "startup" ? this.#ownership.claimIfVacant() : this.#ownership.inheritFromProcess();
    if (owns) {
      this.#becomeOwner({ newConversation: start !== "reloaded" });
      this.#connectProviders();
    }
    this.refresh();
    this.#poll = setInterval(() => this.#reportingErrors(() => this.#tick()), POLL_MS);
  }

  close(quitting: boolean): void {
    this.#closed = true;
    clearInterval(this.#poll);
    this.#disconnect("shutdown");
    if (quitting) { this.#ownership.release(); }
  }

  push(input: unknown): PushResult {
    if (!this.#providersConnected) { return { status: "closed" }; }
    const parsed = parseMessage(input);
    if (!parsed.ok) { return { status: "invalid", reason: parsed.reason }; }
    try {
      const status = this.store.add(withCleanNote(parsed.message));
      if (status === "accepted") {
        this.#gate.request();
        this.refresh();
      }
      return { status };
    } catch (error) {
      return { status: "failed", reason: describeError(error) };
    }
  }

  take(): "taken" | "already-owner" {
    if (this.#ownership.isMine()) { return "already-owner"; }
    const { replacedLiveOwner } = this.#ownership.take();
    this.#becomeOwner({ newConversation: true });
    if (replacedLiveOwner) {
      this.#handover = setTimeout(() => this.#reportingErrors(() => {
        if (this.#ownership.isMine()) { this.#connectProviders(); }
      }), HANDOVER_MS);
    } else {
      this.#connectProviders();
    }
    this.refresh();
    return "taken";
  }

  release(): boolean {
    if (!this.#ownership.isMine()) { return false; }
    this.#ownership.release();
    this.#disconnect("released");
    this.refresh();
    return true;
  }

  setPaused(paused: boolean): void {
    this.store.setPaused(paused);
    if (!paused) { this.#gate.request(); }
    this.refresh();
  }

  status(): InboxStatus {
    const owner = this.#ownership.current();
    let role: InboxStatus["role"];
    if (this.#ownership.isMine()) { role = "owner"; }
    else if (owner) { role = "observer"; }
    else { role = "vacant"; }
    return { role, ownerName: owner?.sessionName, unread: this.store.unreadCount(), paused: this.store.isPaused() };
  }

  isOwner(): boolean {
    return this.#ownership.isMine();
  }

  refresh(): void {
    this.#host.setStatus(statusLine(this.status()));
  }

  rename(sessionName: string): void {
    this.#ownership.rename(sessionName);
  }

  agentSettled(aborted: boolean): void {
    this.#gate.agentSettled(aborted);
    this.#gate.request();
  }

  userPrompted(): void {
    this.#gate.userPrompted();
  }

  dialogOpened(): void {
    this.#gate.setDialogOpen(true);
  }

  dialogClosed(): void {
    this.#gate.setDialogOpen(false);
  }

  #tick(): void {
    if (this.#owns) { this.#keepOwnership(); }
    if (this.#owns && this.store.hasUnannounced()) { this.#gate.request(); }
    if (this.#providersConnected) { this.#deliverChanges(); }
    this.refresh();
  }

  #keepOwnership(): void {
    const renewalDue = Date.now() - this.#lastRenewal >= RENEW_EVERY_MS;
    const stillMine = renewalDue ? this.#ownership.renew() : this.#ownership.isMine();
    if (renewalDue) { this.#lastRenewal = Date.now(); }
    if (stillMine) { return; }
    this.#disconnect("taken");
    const newOwner = this.#ownership.current()?.sessionName;
    this.#host.notify(newOwner ? `The inbox was taken by ${oneLine(newOwner, 60)}.` : "This session no longer owns the inbox.", "warning");
  }

  #deliverChanges(): void {
    if (Date.now() - this.#deliveryStarted >= REDELIVER_MS) {
      this.#deliveryStarted = Date.now();
      this.#lastDelivered = 0;
    }
    for (const { sequence, change } of this.store.changes.pending(this.#lastDelivered, CHANGES_PER_POLL)) {
      this.#lastDelivered = sequence;
      this.#host.changed({ ...change, ack: () => this.#confirm(sequence) });
    }
  }

  /** An acknowledgement that comes too late to be saved only means the next owner repeats the event. */
  #confirm(sequence: number): void {
    if (this.#closed) { return; }
    this.#reportingErrors(() => this.store.changes.confirm(sequence));
  }

  #becomeOwner({ newConversation }: { newConversation: boolean }): void {
    this.#owns = true;
    this.#lastRenewal = Date.now();
    this.store.eraseHandledBefore(Date.now() - KEEP_HANDLED_CONTENT_MS);
    this.store.changes.dropBefore(Date.now() - KEEP_HANDLED_CONTENT_MS);
    if (newConversation) { this.store.announceUnreadAgain(); }
  }

  #connectProviders(): void {
    this.#providersConnected = true;
    this.#deliveryStarted = 0;
    this.#host.setToolsActive(true);
    this.#host.ready({ protocol: PROTOCOL_VERSION, projectRoot: this.#projectRoot, features: [...FEATURES] });
    this.#gate.request();
  }

  #disconnect(reason: ClosedEvent["reason"]): void {
    this.#owns = false;
    this.#gate.cancel();
    clearTimeout(this.#handover);
    if (!this.#providersConnected) { return; }
    this.#providersConnected = false;
    this.#host.setToolsActive(false);
    this.#host.closed({ reason });
  }

  #canWake(): boolean {
    return this.#providersConnected && this.#host.isIdle();
  }

  #announce(): void {
    if (!this.#ownership.isMine() || this.store.isPaused()) { return; }
    const announcement = this.store.takeAnnouncement();
    if (announcement) { this.#host.announce(announcementText(announcement)); }
  }

  /** Timers run outside pi's error handling, where an exception would end the process. */
  #reportingErrors(work: () => void): void {
    try {
      work();
      this.#errorReported = false;
    } catch (error) {
      if (this.#errorReported) { return; }
      this.#errorReported = true;
      this.#host.notify(`The inbox has a storage problem: ${describeError(error)}`, "error");
    }
  }
}

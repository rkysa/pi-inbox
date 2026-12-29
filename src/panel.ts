import type { KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import type { MessageStore, StoredMessage } from "./message-store.ts";
import { bodyColumns, bodyRows, frame, type KeyHint } from "./panel-frame.ts";
import { noteLine } from "./provider-note.ts";
import type { InboxStatus } from "./status-line.ts";
import { oneLine, plainText } from "./text.ts";

const REFRESH_MS = 1_000;
const MAX_MESSAGES = 200;
const SOURCE_COLUMNS = 22;
const SENDER_COLUMNS = 18;
const MAX_TITLE = 300;

const LIST_HINTS: KeyHint[] = [
  { key: "↑↓", action: "Move" }, { key: "Enter", action: "Open" }, { key: "r", action: "Read/unread" },
  { key: "d", action: "Dismiss" }, { key: "Esc", action: "Close" },
];
const DETAIL_HINTS: KeyHint[] = [
  { key: "↑↓", action: "Scroll" }, { key: "r", action: "Read/unread" }, { key: "d", action: "Dismiss" }, { key: "Esc", action: "Back" },
];

export interface InboxPanelOptions {
  store: MessageStore;
  theme: Theme;
  keybindings: Pick<KeybindingsManager, "matches">;
  terminal: { readonly rows: number };
  status(): InboxStatus;
  /** Called after the user changes a message. */
  changed(): void;
  requestRender(): void;
  close(): void;
}

const clamp = (value: number, max: number): number => Math.max(0, Math.min(value, max));
const column = (text: string, columns: number): string => truncateToWidth(oneLine(text, columns), columns, "…", true);

function describeStatus({ role, ownerName, unread, paused }: InboxStatus): string {
  const owner = {
    owner: "This session owns the inbox",
    observer: `Owned by ${oneLine(ownerName ?? "another session", 60)}`,
    vacant: "No owner, /inbox take to own it",
  }[role];
  return `${owner} · ${unread} unread${paused ? " · wake-ups paused" : ""}`;
}

function detailText({ message }: StoredMessage, theme: Theme): string {
  const note = noteLine(message);
  return [
    oneLine(message.title, MAX_TITLE),
    `From ${oneLine(message.sender, 200)} · ${new Date(message.occurredAt).toLocaleString()}`,
    ...(message.url ? [plainText(message.url)] : []),
    ...(note ? ["", theme.fg("accent", note)] : []),
    "",
    plainText(message.body).replaceAll("\t", "  "),
  ].join("\n");
}

export class InboxPanel implements Component {
  readonly #options: InboxPanelOptions;
  readonly #timer: NodeJS.Timeout;
  #messages: StoredMessage[] = [];
  #status: InboxStatus = { role: "vacant", unread: 0, paused: false };
  #selectedNumber: number | undefined;
  #selectedIndex = 0;
  #detailOpen = false;
  #scroll = 0;
  #problem: string | undefined;
  #wrapped: { number: number; width: number; lines: string[] } | undefined;

  constructor(options: InboxPanelOptions) {
    this.#options = options;
    this.refresh();
    this.#timer = setInterval(() => {
      this.refresh();
      this.#options.requestRender();
    }, REFRESH_MS);
  }

  dispose(): void {
    clearInterval(this.#timer);
  }

  invalidate(): void {
    this.#wrapped = undefined;
  }

  refresh(): void {
    this.#reportingProblems(() => this.#load());
  }

  render(width: number): string[] {
    const capacity = bodyRows(this.#options.terminal.rows);
    const stored = this.#detailOpen ? this.#selected() : undefined;
    return stored ? this.#renderDetail(stored, width, capacity) : this.#renderList(width, capacity);
  }

  handleInput(data: string): void {
    this.#reportingProblems(() => this.#handleKey(data));
    this.#options.requestRender();
  }

  #handleKey(data: string): void {
    const pressed = (binding: Parameters<KeybindingsManager["matches"]>[1]) => this.#options.keybindings.matches(data, binding);
    const page = bodyRows(this.#options.terminal.rows) - 1;
    if (pressed("tui.select.cancel")) { this.#back(); }
    else if (pressed("tui.select.up")) { this.#move(-1); }
    else if (pressed("tui.select.down")) { this.#move(1); }
    else if (pressed("tui.select.pageUp")) { this.#move(-page); }
    else if (pressed("tui.select.pageDown")) { this.#move(page); }
    else if (pressed("tui.select.confirm")) { this.#openDetail(); }
    else if (data === "r") { this.#toggleRead(); }
    else if (data === "d") { this.#dismiss(); }
  }

  #selected(): StoredMessage | undefined {
    return this.#messages[this.#selectedIndex];
  }

  #select(index: number): void {
    this.#selectedIndex = clamp(index, this.#messages.length - 1);
    this.#selectedNumber = this.#selected()?.number;
  }

  #load(): void {
    this.#messages = this.#options.store.recent(MAX_MESSAGES);
    this.#status = this.#options.status();
    const sameMessage = this.#messages.findIndex(({ number }) => number === this.#selectedNumber);
    if (sameMessage < 0) { this.#detailOpen = false; }
    this.#select(sameMessage < 0 ? this.#selectedIndex : sameMessage);
  }

  #move(step: number): void {
    if (this.#detailOpen) { this.#scroll = Math.max(0, this.#scroll + step); }
    else { this.#select(this.#selectedIndex + step); }
  }

  #openDetail(): void {
    if (this.#detailOpen || !this.#selected()) { return; }
    this.#detailOpen = true;
    this.#scroll = 0;
  }

  #back(): void {
    if (this.#detailOpen) { this.#detailOpen = false; }
    else { this.#options.close(); }
  }

  #toggleRead(): void {
    const stored = this.#selected();
    if (!stored) { return; }
    if (stored.state === "unread") { this.#options.store.markRead([stored.number], "user"); }
    else { this.#options.store.markUnread([stored.number], "user"); }
    this.#changed();
  }

  #dismiss(): void {
    const stored = this.#selected();
    if (!stored) { return; }
    this.#options.store.dismiss([stored.number], "user");
    this.#changed();
  }

  #changed(): void {
    this.#load();
    this.#options.changed();
  }

  #summary(): string {
    const { theme } = this.#options;
    return this.#problem ? theme.fg("error", `Storage problem: ${this.#problem}`) : theme.fg("muted", describeStatus(this.#status));
  }

  #renderList(width: number, capacity: number): string[] {
    const { theme } = this.#options;
    const rows = capacity - 1;
    const start = clamp(this.#selectedIndex - Math.floor(rows / 2), this.#messages.length - rows);
    const visible = this.#messages.slice(start, start + rows).map((stored, index) => this.#listRow(stored, start + index === this.#selectedIndex));
    const body = [this.#summary(), ...(visible.length > 0 ? visible : [theme.fg("dim", "No messages")])];
    return frame(theme, width, { title: "Inbox", body, hints: LIST_HINTS });
  }

  #listRow({ number, state, message }: StoredMessage, selected: boolean): string {
    const { theme } = this.#options;
    const label = `#${number}`.padEnd(5);
    const line = [
      `${selected ? "›" : " "} ${state === "unread" ? "●" : "○"} ${label}`,
      column(`${message.source}/${message.kind}`, SOURCE_COLUMNS),
      column(message.sender, SENDER_COLUMNS),
      oneLine(message.title, MAX_TITLE),
    ].join(" ");
    if (selected) { return theme.fg("accent", line); }
    return state === "unread" ? line : theme.fg("muted", line);
  }

  #renderDetail(stored: StoredMessage, width: number, capacity: number): string[] {
    const { theme } = this.#options;
    const lines = this.#wrap(stored, bodyColumns(width));
    const rows = capacity - 1;
    this.#scroll = clamp(this.#scroll, lines.length - rows);
    const title = `#${stored.number} ${stored.message.source}/${stored.message.kind} · ${stored.state}`;
    return frame(theme, width, { title, body: [this.#summary(), ...lines.slice(this.#scroll, this.#scroll + rows)], hints: DETAIL_HINTS });
  }

  #wrap(stored: StoredMessage, width: number): string[] {
    if (this.#wrapped?.number !== stored.number || this.#wrapped.width !== width) {
      this.#wrapped = { number: stored.number, width, lines: wrapTextWithAnsi(detailText(stored, this.#options.theme), width) };
    }
    return this.#wrapped.lines;
  }

  /** Neither the refresh timer nor key handling has a caller that could catch an exception. */
  #reportingProblems(work: () => void): void {
    try {
      work();
      this.#problem = undefined;
    } catch (error) {
      this.#problem = error instanceof Error ? error.message : String(error);
    }
  }
}

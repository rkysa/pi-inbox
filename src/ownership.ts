import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { inTransaction } from "./database.ts";

export const RENEW_EVERY_MS = 5_000;
export const STALE_AFTER_MS = 30_000;

export interface SessionIdentity {
  pid: number;
  sessionName: string;
}

export interface Owner extends SessionIdentity {
  claimedAt: number;
}

export interface Machine {
  now(): number;
  isRunning(pid: number): boolean;
}

interface OwnerRow {
  token: string;
  pid: number;
  session_name: string;
  claimed_at: number;
  renewed_at: number;
}

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const thisMachine: Machine = { now: () => Date.now(), isRunning: isProcessRunning };

/** At most one session per inbox holds the current token; every check compares against the shared database. */
export class Ownership {
  readonly #database: DatabaseSync;
  readonly #session: SessionIdentity;
  readonly #machine: Machine;
  readonly #token = randomUUID();

  constructor(database: DatabaseSync, session: SessionIdentity, machine: Machine = thisMachine) {
    this.#database = database;
    this.#session = { ...session };
    this.#machine = machine;
  }

  current(): Owner | undefined {
    const row = this.#row();
    return row && this.#isLive(row) ? { pid: row.pid, sessionName: row.session_name, claimedAt: row.claimed_at } : undefined;
  }

  isMine(): boolean {
    return this.#row()?.token === this.#token;
  }

  claimIfVacant(): boolean {
    return inTransaction(this.#database, () => {
      if (this.current()) { return this.isMine(); }
      this.#claim();
      return true;
    });
  }

  /** Keeps ownership across /new, /resume and /reload, which replace the session but not the process. */
  inheritFromProcess(): boolean {
    return inTransaction(this.#database, () => {
      if (this.#row()?.pid !== this.#session.pid) { return false; }
      this.#claim();
      return true;
    });
  }

  take(): { replacedLiveOwner: boolean } {
    return inTransaction(this.#database, () => {
      const replacedLiveOwner = !this.isMine() && this.current() !== undefined;
      this.#claim();
      return { replacedLiveOwner };
    });
  }

  /** False when another session has taken the inbox or it was released. */
  renew(): boolean {
    const { changes } = this.#database.prepare("UPDATE owner SET renewed_at = ? WHERE token = ?").run(this.#machine.now(), this.#token);
    return Number(changes) === 1;
  }

  release(): void {
    this.#database.prepare("DELETE FROM owner WHERE token = ?").run(this.#token);
  }

  rename(sessionName: string): void {
    this.#session.sessionName = sessionName;
    this.#database.prepare("UPDATE owner SET session_name = ? WHERE token = ?").run(sessionName, this.#token);
  }

  #row(): OwnerRow | undefined {
    return this.#database.prepare("SELECT token, pid, session_name, claimed_at, renewed_at FROM owner").get() as OwnerRow | undefined;
  }

  #isLive(row: OwnerRow): boolean {
    if (row.token === this.#token) { return true; }
    const isAnotherProcess = row.pid !== this.#session.pid;
    return isAnotherProcess && this.#machine.isRunning(row.pid) && this.#machine.now() - row.renewed_at <= STALE_AFTER_MS;
  }

  #claim(): void {
    const now = this.#machine.now();
    this.#database
      .prepare("INSERT OR REPLACE INTO owner (slot, token, pid, session_name, claimed_at, renewed_at) VALUES (1, ?, ?, ?, ?, ?)")
      .run(this.#token, this.#session.pid, this.#session.sessionName, now, now);
  }
}

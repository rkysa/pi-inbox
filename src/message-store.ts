import type { DatabaseSync } from "node:sqlite";
import { ChangeLog } from "./change-log.ts";
import type { Actor, ChangedState, InboxMessage } from "./contract.ts";
import { inTransaction } from "./database.ts";

export type MessageState = "unread" | "read";

export interface StoredMessage {
  number: number;
  state: MessageState;
  receivedAt: number;
  message: InboxMessage;
}

export interface SourceCount {
  source: string;
  count: number;
}

export interface Announcement {
  fresh: number;
  unread: number;
  freshBySource: SourceCount[];
}

export interface UnreadQuery {
  source?: string;
  limit?: number;
}

interface MessageRow {
  number: number;
  state: MessageState;
  received_at: number;
  content: string;
}

const COLUMNS = "number, state, received_at, content";
const NO_LIMIT = -1;

const TRANSITIONS: Record<ChangedState, { allowed: string; update: string }> = {
  read: {
    allowed: "SELECT 1 FROM messages WHERE number = ? AND state = 'unread'",
    update: "UPDATE messages SET state = 'read', handled_at = ? WHERE number = ?",
  },
  unread: {
    allowed: "SELECT 1 FROM messages WHERE number = ? AND state = 'read'",
    update: "UPDATE messages SET state = 'unread', announced = 0, handled_at = ? WHERE number = ?",
  },
  dismissed: {
    allowed: "SELECT 1 FROM messages WHERE number = ? AND state != 'dismissed'",
    update: "UPDATE messages SET state = 'dismissed', content = NULL, handled_at = ? WHERE number = ?",
  },
};

function toStoredMessage(row: unknown): StoredMessage {
  const { number, state, received_at, content } = row as MessageRow;
  return { number, state, receivedAt: received_at, message: JSON.parse(content) as InboxMessage };
}

export class MessageStore {
  readonly changes: ChangeLog;
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
    this.changes = new ChangeLog(database);
  }

  add(message: InboxMessage): "accepted" | "duplicate" {
    const { changes } = this.#database
      .prepare("INSERT INTO messages (source, external_id, content, received_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING")
      .run(message.source, message.id, JSON.stringify(message), Date.now());
    return Number(changes) === 1 ? "accepted" : "duplicate";
  }

  unread({ source, limit = NO_LIMIT }: UnreadQuery = {}): StoredMessage[] {
    return this.#database
      .prepare(`SELECT ${COLUMNS} FROM messages WHERE state = 'unread' AND source = coalesce(?, source) ORDER BY number LIMIT ?`)
      .all(source ?? null, limit)
      .map(toStoredMessage);
  }

  unreadCount(source?: string): number {
    const row = this.#database
      .prepare("SELECT count(*) AS total FROM messages WHERE state = 'unread' AND source = coalesce(?, source)")
      .get(source ?? null);
    return Number(row?.total);
  }

  /** Newest first, without dismissed messages. */
  recent(limit: number): StoredMessage[] {
    return this.#database
      .prepare(`SELECT ${COLUMNS} FROM messages WHERE state != 'dismissed' ORDER BY number DESC LIMIT ?`)
      .all(limit)
      .map(toStoredMessage);
  }

  find(number: number): StoredMessage | undefined {
    const row = this.#database.prepare(`SELECT ${COLUMNS} FROM messages WHERE number = ? AND state != 'dismissed'`).get(number);
    return row && toStoredMessage(row);
  }

  markRead(numbers: number[], by: Actor): void {
    this.#change(numbers, "read", by);
  }

  /** The agent is told about these messages again. */
  markUnread(numbers: number[], by: Actor): void {
    this.#change(numbers, "unread", by);
  }

  /** Erases the content but keeps the ID, so a repeated push is still a duplicate. */
  dismiss(numbers: number[], by: Actor): void {
    this.#change(numbers, "dismissed", by);
  }

  latestNumber(): number {
    return Number(this.#database.prepare("SELECT coalesce(max(number), 0) AS latest FROM messages").get()?.latest);
  }

  dismissUpTo(latest: number, by: Actor): number {
    const numbers = this.#database
      .prepare("SELECT number FROM messages WHERE state != 'dismissed' AND number <= ? ORDER BY number")
      .all(latest)
      .map(row => Number(row.number));
    return this.#change(numbers, "dismissed", by);
  }

  eraseHandledBefore(time: number): void {
    this.#database.prepare("UPDATE messages SET state = 'dismissed', content = NULL WHERE state = 'read' AND handled_at < ?").run(time);
  }

  hasUnannounced(): boolean {
    return this.#database.prepare("SELECT 1 FROM messages WHERE state = 'unread' AND announced = 0 LIMIT 1").get() !== undefined;
  }

  takeAnnouncement(): Announcement | undefined {
    return inTransaction(this.#database, () => {
      const freshBySource = this.#database
        .prepare("SELECT source, count(*) AS count FROM messages WHERE state = 'unread' AND announced = 0 GROUP BY source ORDER BY count DESC, source")
        .all()
        .map(row => ({ source: String(row.source), count: Number(row.count) }));
      if (freshBySource.length === 0) { return undefined; }
      this.#database.exec("UPDATE messages SET announced = 1 WHERE state = 'unread'");
      const fresh = freshBySource.reduce((total, { count }) => total + count, 0);
      return { fresh, unread: this.unreadCount(), freshBySource };
    });
  }

  announceUnreadAgain(): void {
    this.#database.exec("UPDATE messages SET announced = 0 WHERE state = 'unread'");
  }

  isPaused(): boolean {
    return this.#database.prepare("SELECT value FROM settings WHERE name = 'paused'").get()?.value === 1;
  }

  setPaused(paused: boolean): void {
    this.#database
      .prepare("INSERT INTO settings (name, value) VALUES ('paused', ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value")
      .run(Number(paused));
  }

  /** Returns how many messages actually changed. */
  #change(numbers: number[], to: ChangedState, by: Actor): number {
    return inTransaction(this.#database, () => {
      const isAllowed = this.#database.prepare(TRANSITIONS[to].allowed);
      const update = this.#database.prepare(TRANSITIONS[to].update);
      const changing = numbers.filter(number => isAllowed.get(number) !== undefined);
      for (const number of changing) {
        this.changes.record(number, to, by);
        update.run(Date.now(), number);
      }
      return changing.length;
    });
  }
}

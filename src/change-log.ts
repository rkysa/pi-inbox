import type { DatabaseSync } from "node:sqlite";
import type { Actor, ChangedState, MessageChange } from "./contract.ts";

export interface PendingChange {
  sequence: number;
  change: MessageChange;
}

interface ChangeRow {
  sequence: number;
  source: string;
  external_id: string;
  state: ChangedState;
  actor: Actor;
  ref: string | null;
}

function toPendingChange(row: unknown): PendingChange {
  const { sequence, source, external_id, state, actor, ref } = row as ChangeRow;
  return { sequence, change: { source, id: external_id, state, by: actor, ...(ref !== null && { ref: JSON.parse(ref) }) } };
}

/** Changes that providers have not acknowledged yet, at most one per message: the latest. */
export class ChangeLog {
  readonly #database: DatabaseSync;

  constructor(database: DatabaseSync) {
    this.#database = database;
  }

  /** Call before the message's content is erased, because the ref is copied from it. */
  record(number: number, state: ChangedState, by: Actor): void {
    this.#database
      .prepare(`INSERT OR REPLACE INTO changes (number, state, actor, ref, changed_at)
        SELECT number, ?, ?, json_extract(content, '$.ref'), ? FROM messages WHERE number = ?`)
      .run(state, by, Date.now(), number);
  }

  pending(after: number, limit: number): PendingChange[] {
    return this.#database
      .prepare(`SELECT sequence, source, external_id, changes.state, actor, ref FROM changes JOIN messages USING (number)
        WHERE sequence > ? ORDER BY sequence LIMIT ?`)
      .all(after, limit)
      .map(toPendingChange);
  }

  confirm(sequence: number): void {
    this.#database.prepare("DELETE FROM changes WHERE sequence = ?").run(sequence);
  }

  dropBefore(time: number): void {
    this.#database.prepare("DELETE FROM changes WHERE changed_at < ?").run(time);
  }
}

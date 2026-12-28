import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const BUSY_TIMEOUT_MS = 2000;

/** Never edit a published step; add a new one. The database version is the number of steps applied. */
const MIGRATIONS = [`
  CREATE TABLE messages (
    number INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    external_id TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'unread' CHECK (state IN ('unread', 'read', 'dismissed')),
    announced INTEGER NOT NULL DEFAULT 0,
    content TEXT,
    received_at INTEGER NOT NULL,
    handled_at INTEGER,
    UNIQUE (source, external_id)
  );
  CREATE INDEX messages_by_state ON messages (state, number);
  CREATE TABLE owner (
    slot INTEGER PRIMARY KEY CHECK (slot = 1),
    token TEXT NOT NULL,
    pid INTEGER NOT NULL,
    session_name TEXT NOT NULL,
    claimed_at INTEGER NOT NULL,
    renewed_at INTEGER NOT NULL
  );
  CREATE TABLE settings (
    name TEXT PRIMARY KEY,
    value INTEGER NOT NULL
  );
`, `
  CREATE TABLE changes (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    number INTEGER NOT NULL UNIQUE,
    state TEXT NOT NULL,
    actor TEXT NOT NULL,
    ref TEXT,
    changed_at INTEGER NOT NULL
  );
`];

export function inTransaction<T>(database: DatabaseSync, work: () => T): T {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    if (database.isTransaction) { database.exec("ROLLBACK"); }
    throw error;
  }
}

function schemaVersion(database: DatabaseSync): number {
  return Number(database.prepare("PRAGMA user_version").get()?.user_version);
}

function migrate(database: DatabaseSync): void {
  inTransaction(database, () => {
    const version = schemaVersion(database);
    if (version > MIGRATIONS.length) {
      throw new Error("The inbox database was created by a newer version of pi-inbox. Update the extension.");
    }
    for (const step of MIGRATIONS.slice(version)) { database.exec(step); }
    database.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  });
}

export function openDatabase(path: string): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const database = new DatabaseSync(path);
  try {
    chmodSync(path, 0o600);
    database.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON;`);
    migrate(database);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

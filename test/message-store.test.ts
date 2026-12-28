import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../src/database.ts";
import { MessageStore } from "../src/message-store.ts";
import { message, nth, tempDir } from "./helpers.ts";

function open(t: TestContext, path = join(tempDir(t), "nested", "inbox.db")) {
  const database = openDatabase(path);
  t.after(() => { if (database.isOpen) { database.close(); } });
  return { path, database, store: new MessageStore(database) };
}
const numbers = (store: MessageStore) => store.unread().map(m => m.number);

test("a stored message comes back whole, unread and numbered", t => {
  const { store } = open(t);
  const full = message("a", { url: "https://x.example", ref: { room: "r1", direct: true } });
  assert.equal(store.add(full), "accepted");
  const stored = nth(store.unread(), 0);
  assert.deepEqual(stored.message, full);
  assert.equal(stored.state, "unread");
  assert.equal(stored.number, 1);
});

test("the same source and id is a duplicate, even after reading or dismissing", t => {
  const { store } = open(t);
  store.add(message("a"));
  assert.equal(store.add(message("a", { title: "again" })), "duplicate");
  assert.equal(store.add(message("a", { source: "email" })), "accepted");
  store.markRead([1], "user");
  store.dismiss([2], "user");
  assert.equal(store.add(message("a")), "duplicate");
  assert.equal(store.add(message("a", { source: "email" })), "duplicate");
});

test("messages survive reopening, and only the user can read the files", t => {
  const { path, database, store } = open(t);
  store.add(message("a"));
  database.close();
  assert.equal(open(t, path).store.unread().length, 1);
  if (process.platform !== "win32") {
    assert.equal(statSync(path).mode & 0o077, 0);
    assert.equal(statSync(dirname(path)).mode & 0o077, 0);
  }
});

test("a database from a newer version is refused instead of damaged", t => {
  const path = join(tempDir(t), "inbox.db");
  const newer = new DatabaseSync(path);
  newer.exec("PRAGMA user_version = 99");
  newer.close();
  assert.throws(() => openDatabase(path), /newer version/);
});

test("unread lists oldest first, filtered by source and limited", t => {
  const { store } = open(t);
  for (const id of ["a", "b", "c"]) { store.add(message(id)); }
  store.add(message("d", { source: "email" }));
  assert.deepEqual(numbers(store), [1, 2, 3, 4]);
  assert.deepEqual(store.unread({ source: "email" }).map(m => m.number), [4]);
  assert.deepEqual(store.unread({ limit: 2 }).map(m => m.number), [1, 2]);
  assert.equal(store.unreadCount(), 4);
  assert.equal(store.unreadCount("chatto"), 3);
});

test("reading, unreading and dismissing move messages between states", t => {
  const { store } = open(t);
  for (const id of ["a", "b", "c"]) { store.add(message(id)); }
  store.markRead([1, 2], "user");
  assert.deepEqual(numbers(store), [3]);
  store.markUnread([1], "user");
  assert.deepEqual(numbers(store), [1, 3]);
  store.dismiss([1], "user");
  assert.deepEqual(numbers(store), [3]);
  assert.deepEqual(store.recent(10).map(m => m.number), [3, 2]);
  assert.equal(store.find(1), undefined);
  store.markUnread([1], "user");
  assert.equal(store.find(1), undefined, "a dismissed message has no content left to bring back");
});

test("dismissing erases the content from the database", t => {
  const { store, database } = open(t);
  store.add(message("a", { body: "secret", ref: { room: "secret" } }));
  assert.equal(store.dismissUpTo(store.latestNumber(), "user"), 1);
  assert.doesNotMatch(JSON.stringify(database.prepare("SELECT * FROM messages").all()), /secret|Title|Ana/);
});

test("clearing spares messages that arrive after the user decided", t => {
  const { store } = open(t);
  assert.equal(store.latestNumber(), 0);
  store.add(message("a"));
  const latest = store.latestNumber();
  store.add(message("b"));
  assert.equal(store.dismissUpTo(latest, "user"), 1);
  assert.deepEqual(numbers(store), [2]);
});

test("each message is announced once, with totals per source", t => {
  const { store } = open(t);
  store.add(message("a"));
  store.add(message("b"));
  store.add(message("c", { source: "email" }));
  assert.equal(store.hasUnannounced(), true);
  assert.deepEqual(store.takeAnnouncement(), { fresh: 3, unread: 3, freshBySource: [{ source: "chatto", count: 2 }, { source: "email", count: 1 }] });
  assert.equal(store.hasUnannounced(), false);
  assert.equal(store.takeAnnouncement(), undefined);
  store.add(message("d"));
  assert.deepEqual(store.takeAnnouncement(), { fresh: 1, unread: 4, freshBySource: [{ source: "chatto", count: 1 }] });
});

test("marking unread or a new session announces unread messages again, but never read ones", t => {
  const { store } = open(t);
  store.add(message("a"));
  store.add(message("b"));
  store.takeAnnouncement();
  store.markRead([1, 2], "user");
  store.markUnread([1], "user");
  assert.equal(store.takeAnnouncement()?.fresh, 1);
  store.announceUnreadAgain();
  assert.equal(store.takeAnnouncement()?.fresh, 1);
});

test("old handled messages lose their content but still count as duplicates", t => {
  const { store } = open(t);
  store.add(message("a"));
  store.add(message("b"));
  store.markRead([1], "user");
  store.eraseHandledBefore(Date.now() + 1000);
  assert.equal(store.find(1), undefined);
  assert.equal(store.find(2)?.state, "unread");
  assert.equal(store.add(message("a")), "duplicate");
});

test("pausing is remembered and shared by every open session", t => {
  const { path, store } = open(t);
  assert.equal(store.isPaused(), false);
  store.setPaused(true);
  assert.equal(open(t, path).store.isPaused(), true);
  store.setPaused(false);
  assert.equal(store.isPaused(), false);
});

test("a version 1 database is upgraded and keeps its messages", t => {
  const { path, database, store } = open(t);
  store.add(message("a"));
  database.exec("DROP TABLE changes; PRAGMA user_version = 1");
  database.close();
  const upgraded = open(t, path).store;
  assert.equal(upgraded.unread().length, 1);
  upgraded.markRead([1], "user");
  assert.equal(upgraded.changes.pending(0, 10).length, 1);
});

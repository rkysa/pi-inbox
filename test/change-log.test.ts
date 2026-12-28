import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openDatabase } from "../src/database.ts";
import { MessageStore } from "../src/message-store.ts";
import { message, nth, tempDir } from "./helpers.ts";

function storeWith(t: TestContext, ...ids: string[]) {
  const database = openDatabase(join(tempDir(t), "inbox.db"));
  t.after(() => database.close());
  const store = new MessageStore(database);
  for (const id of ids) { store.add(message(id, { ref: { room: `room ${id}` } })); }
  return store;
}
const pending = (store: MessageStore) => store.changes.pending(0, 100).map(({ change }) => change);

test("reading records who did it, with the ID and ref the provider needs", t => {
  const store = storeWith(t, "a", "b");
  assert.deepEqual(pending(store), [], "a new message is not a change");
  store.markRead([1], "agent");
  assert.deepEqual(pending(store), [{ source: "chatto", id: "a", state: "read", by: "agent", ref: { room: "room a" } }]);
});

test("dismissing keeps the ref for the provider although the content is erased", t => {
  const store = storeWith(t, "a", "b");
  store.dismiss([1], "user");
  store.dismissUpTo(2, "user");
  assert.deepEqual(pending(store).map(({ id, state, ref }) => [id, state, ref?.room]), [["a", "dismissed", "room a"], ["b", "dismissed", "room b"]]);
});

test("a message without a ref has none in its change", t => {
  const store = storeWith(t);
  store.add(message("plain"));
  store.markRead([1], "user");
  assert.deepEqual(pending(store), [{ source: "chatto", id: "plain", state: "read", by: "user" }]);
});

test("doing nothing records nothing", t => {
  const store = storeWith(t, "a", "b");
  store.markRead([1], "agent");
  store.dismiss([2], "user");
  for (const { sequence } of store.changes.pending(0, 10)) { store.changes.confirm(sequence); }
  store.markRead([1, 2, 99], "user");
  store.markUnread([2], "user");
  store.dismiss([2], "user");
  store.eraseHandledBefore(Date.now() + 1000);
  assert.deepEqual(pending(store), [], "erasing old content is housekeeping, not a change");
});

test("only the latest state of a message is pending, and confirming an older one does not remove it", t => {
  const store = storeWith(t, "a");
  store.markRead([1], "agent");
  const older = nth(store.changes.pending(0, 10), 0);
  store.markUnread([1], "user");
  store.changes.confirm(older.sequence);
  assert.deepEqual(pending(store).map(({ state, by }) => [state, by]), [["unread", "user"]]);
  store.changes.confirm(nth(store.changes.pending(0, 10), 0).sequence);
  assert.deepEqual(pending(store), []);
});

test("pending changes come in order, after a position and up to a limit", t => {
  const store = storeWith(t, "a", "b", "c");
  store.markRead([1, 2, 3], "agent");
  const [first, second] = store.changes.pending(0, 2);
  assert.deepEqual([first?.change.id, second?.change.id], ["a", "b"]);
  assert.deepEqual(store.changes.pending(second!.sequence, 2).map(({ change }) => change.id), ["c"]);
});

test("changes nobody confirms are dropped after a while", t => {
  const store = storeWith(t, "a");
  store.markRead([1], "agent");
  store.changes.dropBefore(Date.now() - 1000);
  assert.equal(pending(store).length, 1);
  store.changes.dropBefore(Date.now() + 1000);
  assert.equal(pending(store).length, 0);
});

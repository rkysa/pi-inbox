import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openDatabase } from "../src/database.ts";
import { Ownership, STALE_AFTER_MS } from "../src/ownership.ts";
import { tempDir } from "./helpers.ts";

function machine(t: TestContext) {
  const path = join(tempDir(t), "inbox.db");
  const running = new Set<number>();
  const clock = { now: 1_000_000 };
  const session = (pid: number, name = `session ${pid}`) => {
    running.add(pid);
    const database = openDatabase(path);
    t.after(() => database.close());
    return new Ownership(database, { pid, sessionName: name }, { now: () => clock.now, isRunning: id => running.has(id) });
  };
  return { session, running, clock };
}

test("the first session claims the inbox and a second one does not", t => {
  const { session } = machine(t);
  const first = session(1, "lead"), second = session(2);
  assert.equal(first.claimIfVacant(), true);
  assert.equal(second.claimIfVacant(), false);
  assert.equal(first.isMine(), true);
  assert.equal(second.isMine(), false);
  assert.equal(second.current()?.sessionName, "lead");
});

test("taking moves ownership at once and says whether a live session lost it", t => {
  const { session } = machine(t);
  const first = session(1), second = session(2);
  assert.deepEqual(first.take(), { replacedLiveOwner: false });
  assert.deepEqual(second.take(), { replacedLiveOwner: true });
  assert.equal(first.isMine(), false);
  assert.equal(first.renew(), false, "the old owner must not win it back by renewing");
  assert.equal(second.isMine(), true);
});

test("releasing leaves no owner, and only the owner can release", t => {
  const { session } = machine(t);
  const first = session(1), second = session(2);
  first.claimIfVacant();
  second.release();
  assert.equal(first.isMine(), true);
  first.release();
  assert.equal(first.current(), undefined);
  assert.equal(second.claimIfVacant(), true);
});

test("a crashed owner leaves the inbox vacant", t => {
  const { session, running } = machine(t);
  session(1).claimIfVacant();
  running.delete(1);
  const next = session(2);
  assert.equal(next.current(), undefined);
  assert.equal(next.claimIfVacant(), true);
});

test("a reused process ID does not keep a dead owner alive", t => {
  const { session, clock } = machine(t);
  session(1).claimIfVacant();
  clock.now += STALE_AFTER_MS + 1;
  assert.equal(session(2).claimIfVacant(), true);
});

test("renewing keeps the owner alive, even after the machine slept", t => {
  const { session, clock } = machine(t);
  const first = session(1);
  first.claimIfVacant();
  clock.now += STALE_AFTER_MS * 10;
  assert.equal(first.renew(), true);
  assert.equal(session(2).claimIfVacant(), false);
});

test("the next session in the same process inherits ownership, other processes do not", t => {
  const { session } = machine(t);
  const before = session(1);
  before.claimIfVacant();
  assert.equal(session(2).inheritFromProcess(), false);
  const after = session(1, "renamed");
  assert.equal(after.inheritFromProcess(), true);
  assert.equal(after.current()?.sessionName, "renamed");
  assert.equal(before.isMine(), false);
});

test("inheriting does nothing after a release", t => {
  const { session } = machine(t);
  const first = session(1);
  first.claimIfVacant();
  first.release();
  assert.equal(session(1).inheritFromProcess(), false);
});

test("renaming the owner session updates the name others see", t => {
  const { session } = machine(t);
  const first = session(1), second = session(2);
  first.claimIfVacant();
  first.rename("release lead");
  second.rename("ignored");
  assert.equal(second.current()?.sessionName, "release lead");
});

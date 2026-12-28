import assert from "node:assert/strict";
import { test } from "node:test";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { INBOX_EVENTS, MAX_MESSAGE_CHARS, parseMessage, pushMessage, type PushRequest } from "../src/contract.ts";
import { message } from "./helpers.ts";

test("a complete message is accepted unchanged, with optional url and ref", () => {
  const full = message("1", { url: "https://chat.example/r/1", ref: { room: "r1", thread: 7, direct: true } });
  assert.deepEqual(parseMessage(full), { ok: true, message: full });
});

test("timestamps are normalised to UTC and unknown fields are dropped", () => {
  const parsed = parseMessage({ ...message("1", { occurredAt: "2026-12-28T12:00:00+02:00" }), extra: "x" });
  assert.deepEqual(parsed, { ok: true, message: message("1") });
});

const rejected: [string, unknown, RegExp][] = [
  ["not an object", "hello", /object/],
  ["an uppercase source", message("1", { source: "Chatto Mail" }), /source/],
  ["a missing kind", { ...message("1"), kind: undefined }, /kind/],
  ["an empty id", message(""), /id/],
  ["a blank title", message("1", { title: "  " }), /title/],
  ["a body that is not text", { ...message("1"), body: 5 }, /body/],
  ["a missing sender", { ...message("1"), sender: undefined }, /sender/],
  ["an unreadable date", message("1", { occurredAt: "yesterday" }), /occurredAt/],
  ["a script url", message("1", { url: "javascript:alert(1)" }), /url/],
  ["a nested ref", { ...message("1"), ref: { room: { id: 1 } } }, /ref/],
  ["an oversized url", message("1", { url: `https://x.example/${"u".repeat(2_000)}` }), /url/],
  ["an oversized ref", message("1", { ref: { data: "r".repeat(2_000) } }), /ref/],
  ["an oversized message", message("1", { body: "x".repeat(MAX_MESSAGE_CHARS + 1) }), /large/],
];
for (const [name, input, reason] of rejected) {
  test(`${name} is invalid, with a reason naming the problem`, () => {
    const parsed = parseMessage(input);
    assert.equal(parsed.ok, false);
    assert.match(parsed.ok ? "" : parsed.reason, reason);
  });
}

test("pushMessage returns the inbox's answer", () => {
  const events = createEventBus();
  events.on(INBOX_EVENTS.push, data => (data as PushRequest).ack?.({ status: "duplicate" }));
  assert.deepEqual(pushMessage(events, message("1")), { status: "duplicate" });
});

test("pushMessage reports closed when no inbox extension answers", () => {
  assert.deepEqual(pushMessage(createEventBus(), message("1")), { status: "closed" });
});

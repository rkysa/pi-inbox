import assert from "node:assert/strict";
import { test } from "node:test";
import { statusLine } from "../src/status-line.ts";

test("the footer shows who owns the inbox and how much is unread", () => {
  assert.equal(statusLine({ role: "owner", unread: 3, paused: false }), "inbox ● 3 unread");
  assert.equal(statusLine({ role: "owner", unread: 0, paused: true }), "inbox ⏸ 0 unread");
  assert.equal(statusLine({ role: "observer", ownerName: "lead\x1b[31m", unread: 3, paused: false }), "inbox ○ owned by lead");
  assert.equal(statusLine({ role: "vacant", unread: 3, paused: false }), "inbox ○ no owner, /inbox take");
});

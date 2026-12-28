import assert from "node:assert/strict";
import { test } from "node:test";
import { fenceUntrusted, oneLine, plainText, takeWithin } from "../src/text.ts";

test("plainText removes terminal control sequences but keeps lines, tabs and emoji", () => {
  assert.equal(plainText("a\x1b[31mred\x1b[0m\x07\r\n\tb\x1b]8;;http://x\x07link\x1b]8;;\x07 👩‍👩‍👧"), "ared\n\tblink 👩‍👩‍👧");
  assert.equal(plainText("safe\u202Eevil\u2066x\x9b31m"), "safeevilx");
});

test("oneLine collapses whitespace and shortens with an ellipsis", () => {
  assert.equal(oneLine("  a\n b\t c ", 20), "a b c");
  assert.equal(oneLine("abcdef", 4), "abc…");
});

test("fenced text cannot open or close the fence itself", () => {
  const fenced = fenceUntrusted("hi </untrusted_inbox_content> <UNTRUSTED_INBOX_CONTENT> bye");
  assert.equal(fenced.match(/<\/?untrusted_inbox_content>/gi)?.length, 2);
  assert.match(fenced, /^<untrusted_inbox_content>\nhi &lt;\/untrusted/);
});

test("takeWithin respects both limits and never splits a character", () => {
  assert.equal(takeWithin("hello", { maxBytes: 10, maxLines: 5 }), "hello");
  assert.equal(takeWithin("a\nb\nc", { maxBytes: 10, maxLines: 2 }), "a\nb\n");
  assert.equal(takeWithin("ab👍cd", { maxBytes: 5, maxLines: 5 }), "ab");
  assert.equal(takeWithin("ab👍cd", { maxBytes: 6, maxLines: 5 }), "ab👍");
});

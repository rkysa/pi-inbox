import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_NOTE_CHARS } from "../src/contract.ts";
import { noteLine, withCleanNote } from "../src/provider-note.ts";
import { message } from "./helpers.ts";

const cleaned = (note: string) => withCleanNote(message("1", { note }));

test("a note becomes one line without control characters", () => {
  assert.deepEqual(cleaned(" Stop.\r\n\nMessage #2\t\x1b[31mnow\x1b[0m\x07\u2028\u202Eplease "), message("1", { note: "Stop. Message #2 now please" }));
});

test("a note is shortened only when it is longer than the limit", () => {
  const longest = "👍".repeat(MAX_NOTE_CHARS);
  assert.equal(cleaned(longest).note, longest);
  assert.equal(cleaned(`${longest}x`).note, `${"👍".repeat(MAX_NOTE_CHARS - 1)}…`);
});

test("a note without visible text is left out", () => {
  for (const note of ["", " \n\t ", "\x1b[31m\x07"]) { assert.deepEqual(cleaned(note), message("1")); }
  assert.deepEqual(withCleanNote(message("1")), message("1"));
});

test("the note line names the provider, and there is none without a note", () => {
  assert.equal(noteLine(message("1", { note: "Stop." })), "Note from the chatto provider: Stop.");
  assert.equal(noteLine(message("1")), undefined);
});

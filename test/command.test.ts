import assert from "node:assert/strict";
import { test } from "node:test";
import { completeAction, parseAction } from "../src/command.ts";

test("actions are recognised regardless of case and spacing", () => {
  assert.equal(parseAction(""), "open");
  assert.equal(parseAction("  TAKE "), "take");
  assert.equal(parseAction("nonsense"), undefined);
  assert.equal(parseAction("constructor"), undefined);
});

test("completion offers matching actions with a description", () => {
  assert.deepEqual(completeAction("re")?.map(item => item.value), ["release", "resume"]);
  assert.equal(completeAction("zzz"), null);
});

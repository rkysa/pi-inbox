import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { INBOX_EVENTS, pushMessage, type PushResult } from "../../src/contract.ts";
import { message } from "../helpers.ts";
import { gitProject, startPi, until } from "./harness.ts";

const inboxTools = ["inbox_list", "inbox_read"];
const activeInboxTools = (names: string[]) => names.filter(name => inboxTools.includes(name));

test("a provider's messages wake the agent once, and it lists and reads them with the tools", async t => {
  const project = gitProject(t);
  const results: PushResult[] = [];
  const provider: ExtensionFactory = pi => {
    pi.events.on(INBOX_EVENTS.ready, () => {
      for (const id of ["a", "b", "a"]) { results.push(pushMessage(pi.events, message(id, { ref: { room: "r1" } }))); }
    });
  };
  const { session, model, pi, errors, status } = await startPi(t, {
    ...project, provider,
    responses: [
      fauxAssistantMessage([fauxToolCall("inbox_list", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("inbox_read", { numbers: [1, 2] })], { stopReason: "toolUse" }),
      fauxAssistantMessage("Handled."),
    ],
  });
  assert.deepEqual(results.map(result => result.status), ["accepted", "accepted", "duplicate"]);
  assert.deepEqual(activeInboxTools(pi.getActiveTools()), inboxTools);
  await until(() => model.state.callCount === 3 && session.isIdle);
  const transcript = JSON.stringify(session.messages);
  assert.match(transcript, /Inbox: 2 new messages \(2 chatto\)/);
  assert.match(transcript, /Body a/);
  assert.match(transcript, /room/);
  assert.equal(status(), "inbox ● 0 unread");
  await sleep(3_000);
  assert.equal(model.state.callCount, 3);
  assert.deepEqual(errors, []);
});

test("print and rpc sessions never own the inbox or see its tools", async t => {
  const project = gitProject(t);
  for (const mode of ["print", "rpc"] as const) {
    const { pi, status } = await startPi(t, { ...project, mode });
    assert.deepEqual(activeInboxTools(pi.getActiveTools()), []);
    assert.deepEqual(pushMessage(pi.events, message("a")), { status: "closed" });
    assert.equal(status(), undefined);
  }
});

test("a linked worktree has no inbox and says why", async t => {
  const project = gitProject(t);
  const worktree = join(project.base, "feature");
  project.git("worktree", "add", "-q", worktree);
  const { session, pi, notices } = await startPi(t, { ...project, cwd: worktree });
  assert.deepEqual(activeInboxTools(pi.getActiveTools()), []);
  await session.prompt("/inbox take");
  assert.match(notices.join(), /primary checkout/);
});

test("commands release, take, pause, resume and clear the inbox", async t => {
  const project = gitProject(t);
  const { session, pi, notices, status } = await startPi(t, project);
  await session.prompt("/inbox pause");
  pushMessage(pi.events, message("a"));
  assert.equal(status(), "inbox ⏸ 1 unread");
  await session.prompt("/inbox clear");
  assert.equal(notices.at(-1), "Dismissed 1 message.");
  await session.prompt("/inbox resume");
  assert.equal(status(), "inbox ● 0 unread");
  await session.prompt("/inbox release");
  assert.equal(status(), "inbox ○ no owner, /inbox take");
  assert.deepEqual(activeInboxTools(pi.getActiveTools()), []);
  await session.prompt("/inbox take");
  assert.deepEqual(activeInboxTools(pi.getActiveTools()), inboxTools);
  await session.prompt("/inbox dance");
  assert.match(notices.at(-1) ?? "", /Use \/inbox/);
});

test("a tool call after losing the inbox fails instead of marking messages read", async t => {
  const project = gitProject(t);
  const { session, model, pi } = await startPi(t, {
    ...project,
    responses: [
      () => { void session.prompt("/inbox release"); return fauxAssistantMessage([fauxToolCall("inbox_read", { numbers: [1] })], { stopReason: "toolUse" }); },
      fauxAssistantMessage("Done."),
    ],
  });
  pushMessage(pi.events, message("a"));
  await until(() => model.state.callCount === 2 && session.isIdle);
  assert.doesNotMatch(JSON.stringify(session.messages), /Body a/);
});

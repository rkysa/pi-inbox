import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { INBOX_EVENTS, type ChangedEvent, type PushResult, type ReadyEvent } from "../../src/contract.ts";
import demoProvider from "../../examples/demo-provider.ts";
import { findProject, inboxDatabasePath } from "../../src/project.ts";
import { message, pushMessage } from "../helpers.ts";
import { gitProject, startPi, until } from "./harness.ts";

const inboxTools = ["inbox_list", "inbox_read"];
const activeInboxTools = (names: string[]) => names.filter(name => inboxTools.includes(name));

test("a provider's messages wake the agent once, and it lists and reads them with the tools", async t => {
  const project = gitProject(t);
  const results: PushResult[] = [];
  const changes: ChangedEvent[] = [];
  const provider: ExtensionFactory = pi => {
    pi.events.on(INBOX_EVENTS.changed, data => {
      const event = data as ChangedEvent;
      changes.push(event);
      event.ack();
    });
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
  assert.deepEqual(changes.map(({ id, state, by, ref }) => [id, state, by, ref?.room]), [["a", "read", "agent", "r1"], ["b", "read", "agent", "r1"]]);
  assert.deepEqual(errors, []);
});

test("a provider that sees note support can tell the agent how to handle a message", async t => {
  const provider: ExtensionFactory = pi => {
    pi.events.on(INBOX_EVENTS.ready, data => {
      if (!(data as ReadyEvent).features?.includes("note")) { return; }
      pushMessage(pi.events, message("a", { note: "Two bots talked for too long.\nDo not reply." }));
    });
  };
  const { session, model, errors } = await startPi(t, {
    ...gitProject(t), provider,
    responses: [
      fauxAssistantMessage([fauxToolCall("inbox_read", { numbers: [1] })], { stopReason: "toolUse" }),
      fauxAssistantMessage("Understood."),
    ],
  });
  await until(() => model.state.callCount === 2 && session.isIdle);
  const results = session.messages.flatMap(item => item.role === "toolResult" ? item.content : []);
  const text = results.map(part => part.type === "text" ? part.text : "").join();
  assert.match(text, /^Message #1\nNote from the chatto provider: Two bots talked for too long\. Do not reply\.\n<untrusted_inbox_content>\n/);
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

test("an unusable database disables the inbox with a clear message and leaves pi working", async t => {
  const project = gitProject(t);
  const path = inboxDatabasePath(project.agentDir, findProject(project.cwd));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "this is not a database, but it is long enough to be mistaken for one by nobody at all");
  const { session, pi, notices, errors } = await startPi(t, project);
  assert.match(notices.join(), /could not be opened/);
  assert.deepEqual(pushMessage(pi.events, message("a")), { status: "closed" });
  await session.prompt("/inbox");
  assert.match(notices.at(-1) ?? "", /could not be opened/);
  assert.deepEqual(errors, []);
});

test("a start that fails halfway counts as closed, not half open", async t => {
  const project = gitProject(t);
  const path = inboxDatabasePath(project.agentDir, findProject(project.cwd));
  mkdirSync(dirname(path), { recursive: true });
  const broken = new DatabaseSync(path);
  broken.exec("PRAGMA user_version = 1");
  broken.close();
  const { session, notices, errors } = await startPi(t, project);
  await session.prompt("/inbox take");
  assert.match(notices.at(-1) ?? "", /could not be opened/);
  assert.deepEqual(errors, []);
});

test("the example provider delivers its waiting messages when the inbox is ready", async t => {
  const project = gitProject(t);
  const { session, model, notices } = await startPi(t, { ...project, provider: demoProvider, responses: [fauxAssistantMessage("Seen.")] });
  await session.prompt("/inbox release");
  await session.prompt("/inbox-demo Deploy finished");
  assert.match(notices.at(-1) ?? "", /waiting/i);
  await session.prompt("/inbox take");
  await until(() => model.state.callCount === 1 && session.isIdle);
  assert.match(JSON.stringify(session.messages), /1 new message \(1 demo\)/);
  await session.prompt("/inbox clear");
  await until(() => notices.some(notice => /demo message was dismissed by the user/i.test(notice)));
});

test("a push without an ack is stored too", async t => {
  const { pi, status } = await startPi(t, gitProject(t));
  pi.events.emit(INBOX_EVENTS.push, { message: message("a") });
  assert.equal(status(), "inbox ● 1 unread");
});

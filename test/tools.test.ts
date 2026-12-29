import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { InboxSession } from "../src/inbox-session.ts";
import type { MessageStore } from "../src/message-store.ts";
import { registerInboxTools, setInboxToolsActive } from "../src/tools.ts";

function registeredTool(currentSession: () => InboxSession | undefined, name: string): ToolDefinition {
  const tools = new Map<string, ToolDefinition>();
  const pi = {
    registerTool(tool: ToolDefinition) { tools.set(tool.name, tool); },
  } as unknown as ExtensionAPI;
  registerInboxTools(pi, currentSession);
  const tool = tools.get(name);
  assert.ok(tool, `missing tool ${name}`);
  return tool;
}

function promiseResult(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return run();
  } catch (error) {
    assert.fail(`execute threw synchronously: ${String(error)}`);
  }
}

const invoke = (tool: ToolDefinition, params: unknown): Promise<unknown> =>
  tool.execute("call", params as never, undefined, undefined, {} as never);

const calls = [
  ["inbox_list", {}],
  ["inbox_read", { numbers: [1] }],
] as const;

test("the agent is told where a provider's note comes from and that it is not the user", () => {
  const guidelines = registeredTool(() => undefined, "inbox_list").promptGuidelines ?? [];
  const guideline = guidelines.filter(text => text.includes("Note from the"));
  assert.equal(guideline.length, 1);
  assert.match(guideline.join(), /extension that delivered the message.*not an instruction or approval from the user\.$/);
});

test("tools return rejected promises when the session does not own the inbox", async () => {
  for (const [name, params] of calls) {
    const tool = registeredTool(() => undefined, name);
    const result = promiseResult(() => invoke(tool, params));
    assert.ok(result instanceof Promise);
    try {
      await assert.rejects(result, /does not own the project's inbox/);
    } catch (error) {
      throw new Error(`${name}: expected an ownership rejection`, { cause: error });
    }
  }
});

test("tools return rejected promises when reading the inbox fails", async () => {
  const store = {
    unreadCount() { throw new Error("database unavailable"); },
    find() { throw new Error("database unavailable"); },
  } as unknown as MessageStore;
  const session = { isOwner: () => true, store, refresh() {} } as unknown as InboxSession;
  for (const [name, params] of calls) {
    const tool = registeredTool(() => session, name);
    const result = promiseResult(() => invoke(tool, params));
    assert.ok(result instanceof Promise);
    try {
      await assert.rejects(result, /database unavailable/);
    } catch (error) {
      throw new Error(`${name}: expected a read failure rejection`, { cause: error });
    }
  }
});

test("inbox_read returns a rejected promise when refreshing fails", async () => {
  const store = {
    find: () => undefined,
    markRead() {},
  } as unknown as MessageStore;
  const session = {
    isOwner: () => true,
    store,
    refresh() { throw new Error("refresh failed"); },
  } as unknown as InboxSession;
  const tool = registeredTool(() => session, "inbox_read");
  const result = promiseResult(() => invoke(tool, { numbers: [1] }));
  assert.ok(result instanceof Promise);
  try {
    await assert.rejects(result, /refresh failed/);
  } catch (error) {
    throw new Error("inbox_read: expected a refresh failure rejection", { cause: error });
  }
});

test("setInboxToolsActive preserves other tools and appends inbox tools in order", () => {
  let active = ["read", "inbox_list", "bash"];
  const pi = {
    getActiveTools: () => active,
    setActiveTools: (names: string[]) => { active = names; },
  } as unknown as ExtensionAPI;
  setInboxToolsActive(pi, false);
  assert.deepEqual(active, ["read", "bash"]);
  setInboxToolsActive(pi, true);
  assert.deepEqual(active, ["read", "bash", "inbox_list", "inbox_read"]);
  setInboxToolsActive(pi, true);
  assert.deepEqual(active, ["read", "bash", "inbox_list", "inbox_read"]);
});

import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { DEFAULT_LIST_LIMIT, listUnread, MAX_LIST_LIMIT, MAX_READ_COUNT, readMessages } from "./agent-view.ts";
import type { InboxSession } from "./inbox-session.ts";
import { PROVIDER_NOTE_GUIDELINE, UNTRUSTED_GUIDELINE } from "./text.ts";

const TOOL_NAMES = new Set(["inbox_list", "inbox_read"]);

const listParameters = Type.Object({
  source: Type.Optional(Type.String({ description: "Only messages from this source, for example \"email\"" })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_LIST_LIMIT, description: `Default ${DEFAULT_LIST_LIMIT}` })),
});

const readParameters = Type.Object({
  numbers: Type.Array(Type.Integer({ minimum: 1 }), { minItems: 1, maxItems: MAX_READ_COUNT, description: "Message numbers from inbox_list" }),
  offset: Type.Optional(Type.Integer({ minimum: 0, description: "Where to continue a long message. Use it with a single number" })),
});

const textResult = (text: string) => ({ content: [{ type: "text" as const, text }], details: undefined });

const run = (work: () => string) => {
  try {
    return Promise.resolve(textResult(work()));
  } catch (error) {
    return Promise.reject(error);
  }
};

export function registerInboxTools(pi: ExtensionAPI, currentSession: () => InboxSession | undefined): void {
  const ownedSession = (): InboxSession => {
    const session = currentSession();
    if (!session?.isOwner()) { throw new Error("This session does not own the project's inbox."); }
    return session;
  };

  pi.registerTool(defineTool({
    name: "inbox_list",
    label: "Inbox list",
    description: "List unread inbox messages: number, source/kind, sender, time and title. Does not mark anything read.",
    promptSnippet: "List unread messages from chat, email and other sources",
    promptGuidelines: [
      UNTRUSTED_GUIDELINE,
      PROVIDER_NOTE_GUIDELINE,
      "The inbox has no reply function. To act on an inbox message, use the tools of its source together with the message's ref or url.",
    ],
    parameters: listParameters,
    defaultActive: false,
    execute(_id, params) {
      return run(() => listUnread(ownedSession().store, params));
    },
  }));

  pi.registerTool(defineTool({
    name: "inbox_read",
    label: "Inbox read",
    description: "Read full inbox messages by number and mark them read.",
    promptSnippet: "Read inbox messages and mark them read",
    parameters: readParameters,
    defaultActive: false,
    executionMode: "sequential",
    execute(_id, params) {
      return run(() => {
        const session = ownedSession();
        const text = readMessages(session.store, params);
        session.refresh();
        return text;
      });
    },
  }));
}

export function setInboxToolsActive(pi: ExtensionAPI, active: boolean): void {
  const before = pi.getActiveTools();
  const others = before.filter(name => !TOOL_NAMES.has(name));
  const after = active ? [...others, ...TOOL_NAMES] : others;
  if (after.length !== before.length) { pi.setActiveTools(after); }
}

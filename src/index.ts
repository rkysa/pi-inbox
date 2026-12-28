import type { DatabaseSync } from "node:sqlite";
import { getAgentDir, type ExtensionAPI, type ExtensionContext, type SessionStartEvent } from "@earendil-works/pi-coding-agent";
import { completeAction, parseAction, runAction, USAGE } from "./command.ts";
import { INBOX_EVENTS, type PushRequest, type PushResult } from "./contract.ts";
import { openDatabase } from "./database.ts";
import { InboxSession, type InboxHost, type SessionStart } from "./inbox-session.ts";
import { MessageStore } from "./message-store.ts";
import { Ownership } from "./ownership.ts";
import { findProject, inboxDatabasePath, type Project } from "./project.ts";
import { registerInboxTools, setInboxToolsActive } from "./tools.ts";

const STATUS_KEY = "inbox";
const MESSAGE_TYPE = "inbox";

interface OpenInbox {
  session: InboxSession;
  database: DatabaseSync;
}

const STARTS: Record<SessionStartEvent["reason"], SessionStart> = {
  startup: "startup", reload: "reloaded", new: "replaced", resume: "replaced", fork: "replaced",
};

const sessionName = (ctx: ExtensionContext): string =>
  ctx.sessionManager.getSessionName() ?? `session ${ctx.sessionManager.getSessionId().slice(-6)}`;

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

function createHost(pi: ExtensionAPI, ctx: ExtensionContext): InboxHost {
  return {
    ready: event => pi.events.emit(INBOX_EVENTS.ready, event),
    closed: event => pi.events.emit(INBOX_EVENTS.closed, event),
    changed: event => pi.events.emit(INBOX_EVENTS.changed, event),
    announce: content => pi.sendMessage({ customType: MESSAGE_TYPE, content, display: true }, { triggerTurn: true }),
    setToolsActive: active => setInboxToolsActive(pi, active),
    setStatus: text => ctx.ui.setStatus(STATUS_KEY, text),
    notify: (text, level) => ctx.ui.notify(text, level),
    isIdle: () => ctx.isIdle(),
  };
}

/** The database must be closed even when it is too broken to give up ownership in it. */
function closeInbox({ session, database }: OpenInbox, { quitting }: { quitting: boolean }): void {
  try {
    session.close(quitting);
  } catch {
    // A dead process no longer counts as the owner, so an unreleased claim expires by itself.
  } finally {
    database.close();
  }
}

function openInbox(pi: ExtensionAPI, ctx: ExtensionContext, project: Project): OpenInbox {
  const database = openDatabase(inboxDatabasePath(getAgentDir(), project));
  const session = new InboxSession({
    store: new MessageStore(database),
    ownership: new Ownership(database, { pid: process.pid, sessionName: sessionName(ctx) }),
    projectRoot: project.root,
    host: createHost(pi, ctx),
  });
  return { session, database };
}

export default function inbox(pi: ExtensionAPI): void {
  let open: OpenInbox | undefined;
  let unavailable = "The inbox is not open yet.";

  function close(options: { quitting: boolean }): void {
    const closing = open;
    open = undefined;
    if (closing) { closeInbox(closing, options); }
  }

  registerInboxTools(pi, () => open?.session);

  pi.events.on(INBOX_EVENTS.push, data => {
    const request = data as Partial<PushRequest> | undefined;
    const result: PushResult = open?.session.push(request?.message) ?? { status: "closed" };
    request?.ack?.(result);
  });

  pi.on("session_start", (event, ctx) => {
    if (ctx.mode !== "tui") {
      unavailable = "The inbox only works in interactive sessions.";
      setInboxToolsActive(pi, false);
      return;
    }
    const project = findProject(ctx.cwd);
    if (project.linkedWorktree) {
      unavailable = "This is a linked worktree. The inbox belongs to the project's primary checkout.";
      setInboxToolsActive(pi, false);
      return;
    }
    try {
      open = openInbox(pi, ctx, project);
      open.session.start(STARTS[event.reason]);
    } catch (error) {
      close({ quitting: true });
      unavailable = `The inbox could not be opened: ${errorText(error)}`;
      setInboxToolsActive(pi, false);
      ctx.ui.notify(unavailable, "error");
    }
  });

  pi.on("session_shutdown", event => close({ quitting: event.reason === "quit" }));

  pi.on("session_info_changed", (_event, ctx) => { open?.session.rename(sessionName(ctx)); });
  pi.on("before_agent_start", event => { if (event.messageType === "user") { open?.session.userPrompted(); } });
  pi.on("agent_settled", event => { open?.session.agentSettled(event.aborted); });
  pi.on("ui_prompt_start", () => { open?.session.dialogOpened(); });
  pi.on("ui_prompt_end", () => { open?.session.dialogClosed(); });

  pi.registerCommand("inbox", {
    description: "Open the project's inbox, or take, release, pause, resume or clear it",
    getArgumentCompletions: completeAction,
    handler: async (args, ctx) => {
      const action = parseAction(args);
      if (!action) { ctx.ui.notify(USAGE, "warning"); return; }
      if (!open) { ctx.ui.notify(unavailable, "warning"); return; }
      await runAction(action, ctx, open.session);
    },
  });
}

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import type { InboxSession } from "./inbox-session.ts";
import { InboxPanel } from "./panel.ts";
import { overlay } from "./panel-frame.ts";

export type InboxAction = "open" | "take" | "release" | "pause" | "resume" | "clear";

const DESCRIPTIONS = new Map<Exclude<InboxAction, "open">, string>([
  ["take", "Make this session the owner of the project's inbox"],
  ["release", "Give up ownership and disconnect the providers"],
  ["pause", "Keep collecting messages without waking the agent"],
  ["resume", "Wake the agent for new messages again"],
  ["clear", "Dismiss every message"],
]);

export const USAGE = `Use /inbox to open the inbox, or /inbox ${[...DESCRIPTIONS.keys()].join(" | ")}`;

export function parseAction(args: string): InboxAction | undefined {
  const word = args.trim().toLowerCase();
  if (!word) { return "open"; }
  return [...DESCRIPTIONS.keys()].find(action => action === word);
}

export function completeAction(prefix: string): AutocompleteItem[] | null {
  const typed = prefix.trim().toLowerCase();
  const items = [...DESCRIPTIONS].filter(([action]) => action.startsWith(typed)).map(([value, description]) => ({ value, label: value, description }));
  return items.length > 0 ? items : null;
}

async function openPanel(ctx: ExtensionCommandContext, session: InboxSession): Promise<void> {
  await ctx.ui.custom<void>((tui, theme, keybindings, done) => new InboxPanel({
    store: session.store,
    theme,
    keybindings,
    terminal: tui.terminal,
    status: () => session.status(),
    changed: () => session.refresh(),
    requestRender: () => tui.requestRender(),
    close: () => done(),
  }), overlay);
}

async function clear(ctx: ExtensionCommandContext, session: InboxSession): Promise<string> {
  const unread = session.store.unreadCount();
  const latest = session.store.latestNumber();
  if (unread > 0 && !await ctx.ui.confirm("Clear the inbox?", `${unread} unread ${unread === 1 ? "message" : "messages"} will be dismissed. This cannot be undone.`)) {
    return "Nothing was cleared.";
  }
  const dismissed = session.store.dismissUpTo(latest, "user");
  session.refresh();
  return `Dismissed ${dismissed} ${dismissed === 1 ? "message" : "messages"}.`;
}

export async function runAction(action: InboxAction, ctx: ExtensionCommandContext, session: InboxSession): Promise<void> {
  const say = (text: string) => ctx.ui.notify(text, "info");
  switch (action) {
    case "open": return openPanel(ctx, session);
    case "take": return say(session.take() === "taken" ? "This session now owns the inbox." : "This session already owns the inbox.");
    case "release": return say(session.release() ? "The inbox has no owner now. Use /inbox take in the session that should own it." : "This session does not own the inbox.");
    case "pause":
      session.setPaused(true);
      return say("Wake-ups are paused. Messages are still collected.");
    case "resume":
      session.setPaused(false);
      return say("Wake-ups are on.");
    case "clear": return say(await clear(ctx, session));
  }
}

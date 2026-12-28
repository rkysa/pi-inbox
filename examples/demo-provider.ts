import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { ChangedEvent, InboxMessage, PushRequest, PushResult } from "@ranalubis/pi-inbox/contract";

/** Try it with: pi -e ./src/index.ts -e ./examples/demo-provider.ts, then /inbox-demo Deploy finished */
export default function demoProvider(pi: ExtensionAPI): void {
  const waiting: InboxMessage[] = [];
  let ui: ExtensionUIContext | undefined;

  function push(message: InboxMessage): PushResult {
    let result: PushResult = { status: "closed" };
    const request: PushRequest = { message, ack: answer => { result = answer; } };
    pi.events.emit("inbox:push", request);
    return result;
  }

  /** A message leaves the queue only once the inbox has dealt with it. A real provider moves its cursor here. */
  function deliver(): void {
    for (let next = waiting[0]; next; next = waiting[0]) {
      const { status } = push(next);
      if (status === "closed" || status === "failed") { return; }
      waiting.shift();
    }
  }

  pi.events.on("inbox:ready", deliver);
  pi.on("session_start", (_event, ctx) => { ui = ctx.ui; });

  /** A real provider updates its server here, and acknowledges once that worked. */
  pi.events.on("inbox:changed", data => {
    const change = data as ChangedEvent;
    if (change.source !== "demo" || !ui) { return; }
    ui.notify(`Demo message was ${change.state === "unread" ? "marked unread" : change.state} by the ${change.by}.`, "info");
    change.ack();
  });

  pi.registerCommand("inbox-demo", {
    description: "Send a demo message to the inbox",
    handler: async (args, ctx) => {
      waiting.push({
        source: "demo",
        kind: "note",
        id: crypto.randomUUID(),
        title: args.trim() || "Hello from the demo provider",
        body: "This is what a provider's message looks like.",
        sender: "Demo",
        occurredAt: new Date().toISOString(),
        ref: { room: "demo-room" },
      });
      deliver();
      ctx.ui.notify(waiting.length === 0 ? "Delivered to the inbox." : `${waiting.length} waiting for the inbox to open.`, "info");
    },
  });
}

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { InboxMessage, PushRequest, PushResult } from "@ranalubis/pi-inbox/contract";

/** Try it with: pi -e ./src/index.ts -e ./examples/demo-provider.ts, then /inbox-demo Deploy finished */
export default function demoProvider(pi: ExtensionAPI): void {
  const waiting: InboxMessage[] = [];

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

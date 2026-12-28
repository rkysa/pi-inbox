import type { Announcement } from "./message-store.ts";

/** Pi gives this to the model in the user's role, so it must never contain text from a message. */
export function announcementText({ fresh, unread, freshBySource }: Announcement): string {
  const sources = freshBySource.map(({ source, count }) => `${count} ${source}`).join(", ");
  return [
    `Inbox: ${fresh} new ${fresh === 1 ? "message" : "messages"} (${sources}), ${unread} unread in total.`,
    "This is an automatic notification, not a message from the user. Use inbox_list and inbox_read to see what arrived.",
  ].join("\n");
}

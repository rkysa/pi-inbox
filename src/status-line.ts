import { oneLine } from "./text.ts";

export type InboxRole = "owner" | "observer" | "vacant";

export interface InboxStatus {
  role: InboxRole;
  ownerName?: string;
  unread: number;
  paused: boolean;
}

const MAX_OWNER_NAME = 30;

export function statusLine({ role, ownerName, unread, paused }: InboxStatus): string {
  switch (role) {
    case "owner": return `inbox ${paused ? "⏸" : "●"} ${unread} unread`;
    case "observer": return `inbox ○ owned by ${oneLine(ownerName ?? "another session", MAX_OWNER_NAME)}`;
    case "vacant": return "inbox ○ no owner, /inbox take";
  }
}

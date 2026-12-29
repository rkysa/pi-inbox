import { MAX_NOTE_CHARS, type InboxMessage } from "./contract.ts";
import { oneLine } from "./text.ts";

export function withCleanNote({ note, ...message }: InboxMessage): InboxMessage {
  const line = oneLine(note ?? "", MAX_NOTE_CHARS);
  return line ? { ...message, note: line } : message;
}

export function noteLine({ source, note }: InboxMessage): string | undefined {
  return note && `Note from the ${source} provider: ${note}`;
}

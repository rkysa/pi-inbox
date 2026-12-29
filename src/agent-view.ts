import type { InboxMessage } from "./contract.ts";
import type { MessageStore, StoredMessage } from "./message-store.ts";
import { noteLine } from "./provider-note.ts";
import { fenceUntrusted, neutraliseFence, oneLine, plainText, takeWithin, type TextLimits } from "./text.ts";

export const DEFAULT_LIST_LIMIT = 20;
export const MAX_LIST_LIMIT = 50;
export const MAX_READ_COUNT = 20;

const MAX_TITLE = 200;
const MAX_SENDER = 100;
/** Below pi's limit for tool output (50 KB, 2000 lines), leaving room for the first header and the closing notes. */
const OUTPUT_BUDGET: TextLimits = { maxBytes: 36_000, maxLines: 1_700 };

export interface ListParams {
  source?: string;
  limit?: number;
}

export interface ReadParams {
  numbers: number[];
  offset?: number;
}

const joinNumbers = (numbers: number[]): string => numbers.map(number => `#${number}`).join(", ");

function listLine({ number, message }: StoredMessage): string {
  return [
    `#${number} ${message.source}/${message.kind}`,
    `from ${oneLine(message.sender, MAX_SENDER)}`,
    message.occurredAt,
    oneLine(message.title, MAX_TITLE),
  ].join(" · ");
}

export function listUnread(store: MessageStore, { source, limit = DEFAULT_LIST_LIMIT }: ListParams): string {
  const total = store.unreadCount(source);
  const from = source === undefined ? "" : ` from ${source}`;
  if (total === 0) { return `No unread messages${from}.`; }
  const shown = store.unread({ source, limit });
  const heading = `${total} unread ${total === 1 ? "message" : "messages"}${from}, oldest first.`;
  const leftOut = shown.length < total ? ` Showing the first ${shown.length}.` : "";
  return `${heading}${leftOut}\n${fenceUntrusted(shown.map(listLine).join("\n"))}`;
}

function messageHeader(message: InboxMessage): string {
  return [
    `source: ${message.source}`,
    `kind: ${message.kind}`,
    `from: ${oneLine(message.sender, MAX_SENDER)}`,
    `occurred: ${message.occurredAt}`,
    ...(message.url ? [`url: ${plainText(message.url)}`] : []),
    ...(message.ref ? [`ref: ${plainText(JSON.stringify(message.ref))}`] : []),
    `title: ${oneLine(message.title, MAX_TITLE)}`,
  ].join("\n");
}

function safeNoteLine(message: InboxMessage): string {
  const note = noteLine(message);
  return note ? `${neutraliseFence(note)}\n` : "";
}

function messageBlock(stored: StoredMessage, body: string): string {
  const fenced = fenceUntrusted(`${messageHeader(stored.message)}\n\n${body}`);
  return `Message #${stored.number}\n${safeNoteLine(stored.message)}${fenced}`;
}

function spend(budget: TextLimits, text: string): TextLimits {
  return { maxBytes: budget.maxBytes - Buffer.byteLength(text), maxLines: budget.maxLines - text.split("\n").length };
}

function bodyBudget(message: InboxMessage): TextLimits {
  const note = safeNoteLine(message);
  return note ? spend(OUTPUT_BUDGET, note) : OUTPUT_BUDGET;
}

function firstPart(stored: StoredMessage, offset: number): string {
  const rest = plainText(stored.message.body).slice(offset);
  const body = takeWithin(rest, bodyBudget(stored.message));
  const block = messageBlock(stored, body);
  if (body.length === rest.length) { return block; }
  const next = offset + body.length;
  return `${block}\nThe message continues. Call inbox_read with numbers [${stored.number}] and offset ${next}.`;
}

/** Marks a message read only when it is actually part of the returned text. */
export function readMessages(store: MessageStore, { numbers, offset = 0 }: ReadParams): string {
  const requested = [...new Set(numbers)];
  const found = requested.map(number => store.find(number)).filter(stored => stored !== undefined);
  const missing = requested.filter(number => !found.some(stored => stored.number === number));
  const [first, ...others] = found;

  const blocks: string[] = [];
  const shown: number[] = [];
  if (first) {
    const firstBlock = firstPart(first, offset);
    blocks.push(firstBlock);
    shown.push(first.number);
    let budget = spend(OUTPUT_BUDGET, firstBlock);
    for (const stored of others) {
      const block = messageBlock(stored, plainText(stored.message.body));
      if (takeWithin(block, budget).length < block.length) { break; }
      blocks.push(block);
      shown.push(stored.number);
      budget = spend(budget, block);
    }
  }
  store.markRead(shown, "agent");

  const deferred = found.filter(stored => !shown.includes(stored.number)).map(stored => stored.number);
  if (deferred.length > 0) { blocks.push(`Not shown because the output is full, still unread: ${joinNumbers(deferred)}`); }
  if (missing.length > 0) { blocks.push(`Not in the inbox (unknown or dismissed): ${joinNumbers(missing)}`); }
  return blocks.join("\n\n");
}

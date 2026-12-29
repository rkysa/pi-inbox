export const INBOX_EVENTS = {
  ready: "inbox:ready",
  closed: "inbox:closed",
  push: "inbox:push",
  changed: "inbox:changed",
} as const;

export const PROTOCOL_VERSION = 1;
export const FEATURES: readonly string[] = ["note"];
export const MAX_MESSAGE_CHARS = 1_000_000;
export const MAX_URL_CHARS = 2_000;
export const MAX_REF_CHARS = 2_000;
export const MAX_NOTE_CHARS = 500;

export type RefValue = string | number | boolean;

export interface InboxMessage {
  /** Where the message comes from, such as "chatto" or "email". */
  source: string;
  /** What happened, such as "mention" or "assigned". */
  kind: string;
  /** The provider's own stable ID. A repeated `source` + `id` is a duplicate. */
  id: string;
  title: string;
  body: string;
  sender: string;
  /** ISO 8601. */
  occurredAt: string;
  url?: string;
  /** What the provider's own tools need to act on the message, such as a room and thread ID. */
  ref?: Record<string, RefValue>;
  /**
   * What the agent should know about handling this message. It is shown outside the untrusted
   * markers, so the provider must write it itself: never free text from outside, such as a message, title or
   * display name; a short value such as a login or ID only after checking that it contains nothing but the
   * characters it may have. Stored as one line, shortened to `MAX_NOTE_CHARS`.
   */
  note?: string;
}

export type PushResult =
  | { status: "accepted" }
  | { status: "duplicate" }
  /** Pushing the same message again cannot succeed. */
  | { status: "invalid"; reason: string }
  /** This session does not own the inbox. Wait for `inbox:ready`. */
  | { status: "closed" }
  /** The message was not stored. Try again later. */
  | { status: "failed"; reason: string };

/** Only move a provider's cursor forward after "accepted", "duplicate" or "invalid". */
export interface PushRequest {
  message: InboxMessage;
  /** Called before `emit()` returns. */
  ack?: (result: PushResult) => void;
}

export interface ReadyEvent {
  protocol: number;
  projectRoot: string;
  /** Optional parts of the protocol this inbox supports, such as "note". Older versions do not send it. */
  features?: string[];
}

export interface ClosedEvent {
  reason: "taken" | "released" | "shutdown";
}

export type ChangedState = "read" | "unread" | "dismissed";
export type Actor = "agent" | "user";

export interface MessageChange {
  source: string;
  id: string;
  state: ChangedState;
  by: Actor;
  ref?: Record<string, RefValue>;
}

export interface ChangedEvent extends MessageChange {
  /** For the provider of `source` only. Until it is called, now or later, the event is repeated. */
  ack(): void;
}

export type ParsedMessage = { ok: true; message: InboxMessage } | { ok: false; reason: string };

const LABEL = /^[a-z0-9][a-z0-9_-]{0,31}$/;

class InvalidMessage extends Error {}

function requireText(input: Record<string, unknown>, field: string): string {
  const value = input[field];
  if (typeof value !== "string") { throw new InvalidMessage(`${field} must be text`); }
  return value;
}

function requireFilledText(input: Record<string, unknown>, field: string): string {
  const value = requireText(input, field);
  if (!value.trim()) { throw new InvalidMessage(`${field} must not be empty`); }
  return value;
}

function requireLabel(input: Record<string, unknown>, field: string): string {
  const value = requireText(input, field);
  if (!LABEL.test(value)) {
    throw new InvalidMessage(`${field} must be 1 to 32 lowercase letters, digits, "-" or "_"`);
  }
  return value;
}

function requireTimestamp(input: Record<string, unknown>, field: string): string {
  const time = Date.parse(requireText(input, field));
  if (Number.isNaN(time)) { throw new InvalidMessage(`${field} must be an ISO 8601 date`); }
  return new Date(time).toISOString();
}

function optionalUrl(input: Record<string, unknown>): string | undefined {
  if (input.url === undefined) { return undefined; }
  const url = requireText(input, "url");
  if (!URL.canParse(url) || !["http:", "https:"].includes(new URL(url).protocol)) {
    throw new InvalidMessage("url must be an http(s) address");
  }
  if (url.length > MAX_URL_CHARS) { throw new InvalidMessage(`url must be at most ${MAX_URL_CHARS} characters`); }
  return url;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isRefValue = (value: unknown): value is RefValue =>
  typeof value === "string" || typeof value === "boolean" || Number.isFinite(value);

function optionalRef(input: Record<string, unknown>): Record<string, RefValue> | undefined {
  if (input.ref === undefined) { return undefined; }
  if (!isRecord(input.ref) || !Object.values(input.ref).every(isRefValue)) {
    throw new InvalidMessage("ref must be a flat object of text, numbers and booleans");
  }
  if (JSON.stringify(input.ref).length > MAX_REF_CHARS) {
    throw new InvalidMessage(`ref must be at most ${MAX_REF_CHARS} characters as JSON`);
  }
  return input.ref as Record<string, RefValue>;
}

function optionalNote(input: Record<string, unknown>): string | undefined {
  return input.note === undefined ? undefined : requireText(input, "note");
}

function toMessage(input: unknown): InboxMessage {
  if (!isRecord(input)) { throw new InvalidMessage("message must be an object"); }
  const url = optionalUrl(input);
  const ref = optionalRef(input);
  const note = optionalNote(input);
  const message: InboxMessage = {
    source: requireLabel(input, "source"),
    kind: requireLabel(input, "kind"),
    id: requireFilledText(input, "id"),
    title: requireFilledText(input, "title"),
    body: requireText(input, "body"),
    sender: requireText(input, "sender"),
    occurredAt: requireTimestamp(input, "occurredAt"),
    ...(url !== undefined && { url }),
    ...(ref !== undefined && { ref }),
  };
  if (JSON.stringify(message).length > MAX_MESSAGE_CHARS) {
    throw new InvalidMessage(`message is too large (over ${MAX_MESSAGE_CHARS} characters)`);
  }
  return { ...message, ...(note !== undefined && { note }) };
}

export function parseMessage(input: unknown): ParsedMessage {
  try {
    return { ok: true, message: toMessage(input) };
  } catch (error) {
    if (error instanceof InvalidMessage) { return { ok: false, reason: error.message }; }
    throw error;
  }
}

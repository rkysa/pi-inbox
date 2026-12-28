import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { INBOX_EVENTS, type InboxMessage, type PushRequest, type PushResult } from "../src/contract.ts";

export function nth<T>(list: ArrayLike<T> | undefined, index: number): T {
  const item = list?.[index];
  assert.ok(item !== undefined, `expected an item at index ${index}`);
  return item;
}

export function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-inbox-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function message(id: string, changes: Partial<InboxMessage> = {}): InboxMessage {
  return {
    source: "chatto",
    kind: "mention",
    id,
    title: `Title ${id}`,
    body: `Body ${id}`,
    sender: "Ana",
    occurredAt: "2026-12-28T10:00:00.000Z",
    ...changes,
  };
}

interface Emitter {
  emit(channel: string, data: unknown): void;
}

export function pushMessage(events: Emitter, item: InboxMessage): PushResult {
  let result: PushResult = { status: "closed" };
  const request: PushRequest = { message: item, ack: answer => { result = answer; } };
  events.emit(INBOX_EVENTS.push, request);
  return result;
}

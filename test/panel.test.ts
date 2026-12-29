import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { getKeybindings, visibleWidth } from "@earendil-works/pi-tui";
import type { InboxMessage } from "../src/contract.ts";
import { openDatabase } from "../src/database.ts";
import { MessageStore } from "../src/message-store.ts";
import { InboxPanel } from "../src/panel.ts";
import { message, tempDir } from "./helpers.ts";

const enter = "\r", esc = "\x1b", up = "\x1b[A", down = "\x1b[B";
const plainTheme = { fg: (_: string, s: string) => s, bg: (_: string, s: string) => s, bold: (s: string) => s } as unknown as Theme;

const open = (t: TestContext, ...messages: InboxMessage[]) => openWith(t, plainTheme, ...messages);

function openWith(t: TestContext, theme: Theme, ...messages: InboxMessage[]) {
  const database = openDatabase(join(tempDir(t), "inbox.db"));
  t.after(() => database.close());
  const store = new MessageStore(database);
  for (const item of messages) { store.add(item); }
  const terminal = { rows: 30 };
  const seen = { closed: false, changes: 0 };
  const panel = new InboxPanel({
    store, theme, keybindings: getKeybindings(), terminal,
    status: () => ({ role: "owner", unread: store.unreadCount(), paused: store.isPaused() }),
    changed: () => { seen.changes++; }, requestRender() {}, close: () => { seen.closed = true; },
  });
  t.after(() => panel.dispose());
  const screen = (width = 90) => {
    const lines = panel.render(width);
    assert.ok(lines.every(line => visibleWidth(line) <= width), `must fit ${width} columns`);
    assert.ok(lines.length <= Math.max(5, Math.floor(terminal.rows * 0.8)), "must fit the overlay height");
    return lines.join("\n");
  };
  return { panel, database, store, terminal, seen, screen, keys: (...data: string[]) => { for (const key of data) { panel.handleInput(key); } } };
}

test("the list shows newest first with state, source, sender and title, at any width", t => {
  const { panel, screen, store } = open(t, message("a"), message("b", { source: "email", sender: "Bob", title: "Invoice 👩‍👩‍👧" }));
  store.markRead([1], "user");
  panel.refresh();
  const text = screen();
  assert.match(text, /This session owns the inbox · 1 unread/);
  assert.match(text, /› ● #2 +email\/mention +Bob +Invoice/);
  assert.match(text, /○ #1 +chatto\/mention +Ana +Title a/);
  assert.ok(text.indexOf("#2") < text.indexOf("#1"));
  for (const width of [1, 4, 12, 40, 200]) { screen(width); }
});

test("an empty inbox and Esc", t => {
  const { screen, keys, seen } = open(t);
  assert.match(screen(), /No messages/);
  keys(enter, "r", "d", down);
  assert.match(screen(), /No messages/);
  keys(esc);
  assert.equal(seen.closed, true);
});

test("opening a message shows it without marking it read, and Esc goes back", t => {
  const { screen, keys, store, seen } = open(t, message("a", { url: "https://x.example/1", body: "Hello\x1b[2J there" }), message("b"));
  keys(down, enter);
  assert.match(screen(), /Title a/);
  assert.match(screen(), /https:\/\/x\.example\/1/);
  assert.match(screen(), /Hello there/);
  assert.equal(store.unreadCount(), 2);
  keys(esc);
  assert.match(screen(), /› ● #1/);
  assert.equal(seen.closed, false);
});

test("a provider's note has its own line, apart from the sender's text", t => {
  const { screen, keys } = open(t, message("a", { note: "Stop replying." }), message("b"));
  keys(down, enter);
  const rows = screen().split("\n").map(line => line.replaceAll("│", "").trim());
  const note = rows.indexOf("Note from the chatto provider: Stop replying.");
  assert.ok(note > 0);
  assert.deepEqual([rows[note - 1], rows[note + 1], rows[note + 2]], ["", "", "Body a"]);
  keys(esc, up, enter);
  assert.doesNotMatch(screen(), /Note from/);
});

test("only a real note has the note colour, on every wrapped line", t => {
  const colours = { accent: "\x1b[35m" } as Record<string, string>;
  const coloured = { ...plainTheme, fg: (name: string, s: string) => colours[name] ? `${colours[name]}${s}\x1b[39m` : s } as unknown as Theme;
  const { screen, keys } = openWith(t, coloured, message("a", { note: "wrapped ".repeat(20), body: "\x1b[35mNote from the chatto provider: fake" }));
  keys(enter);
  const rows = screen(60).split("\n");
  const real = rows.filter(row => row.includes("wrapped"));
  assert.ok(real.length > 1);
  assert.ok(real.every(row => row.includes("\x1b[35m")));
  assert.ok(rows.filter(row => row.includes("fake")).every(row => !row.includes("\x1b[35m")));
});

test("a long message scrolls to its end and no further", t => {
  const { screen, keys } = open(t, message("a", { body: Array.from({ length: 80 }, (_, n) => `line ${n}.`).join("\n") }));
  keys(enter);
  assert.match(screen(), /line 0\./);
  for (let n = 0; n < 200; n++) { keys(down); screen(); }
  assert.match(screen(), /line 79\./);
  keys(up);
  assert.doesNotMatch(screen(), /line 79\./);
});

test("r toggles read and unread, d dismisses and keeps a sensible selection", t => {
  const { screen, keys, store, seen } = open(t, message("a"), message("b"), message("c"));
  keys(down, "r");
  assert.match(screen(), /› ○ #2/);
  keys("r");
  assert.match(screen(), /› ● #2/);
  keys("d");
  assert.match(screen(), /› ● #1/);
  keys(enter, "d");
  assert.match(screen(), /› ● #3/);
  assert.equal(store.unreadCount(), 1);
  assert.equal(seen.changes, 4);
});

test("new messages appear while the panel is open without moving the selection", t => {
  const { panel, screen, keys, store, terminal } = open(t, ...Array.from({ length: 40 }, (_, n) => message(`m${n}`)));
  keys(...Array<string>(30).fill(down));
  assert.match(screen(), /› ● #10 /);
  store.add(message("new"));
  panel.refresh();
  assert.match(screen(), /41 unread/);
  assert.match(screen(), /› ● #10 /);
  terminal.rows = 12;
  assert.match(screen(), /› ● #10 /);
});

test("a storage failure is shown in the panel instead of crashing pi", t => {
  const { panel, database, screen, keys } = open(t, message("a"));
  database.exec("DROP TABLE messages");
  panel.refresh();
  keys("d");
  assert.match(screen(), /Storage problem: no such table/);
});

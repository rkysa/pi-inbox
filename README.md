# pi-inbox

A notification inbox for the [pi](https://pi.dev) coding agent. Other extensions push messages into it from chat, email, a task tracker or anything else. When the agent is idle, it is told that unread messages are waiting and can read them with two tools.

It works like the notification list on a phone: everything arrives in one place, and you act on a message in the app it came from. The inbox itself cannot reply.

## Install

```bash
pi install npm:@ranalubis/pi-inbox
```

For local development, clone this repository and run `pi install /path/to/pi-inbox`. The inbox does nothing visible until a provider extension pushes messages into it. To see it work without one:

```bash
pi -e ./src/index.ts -e ./examples/demo-provider.ts
```

Then type `/inbox-demo Deploy finished`.

## How it behaves

- **One inbox per project.** The project is the git repository you start pi in, or the folder itself outside git.
- **One owner.** Only the owning session connects providers, wakes its agent and has the inbox tools. The first interactive session you start becomes the owner.
- **One wake-up per batch.** Messages that arrive close together cause a single turn. Each message is announced once per conversation, so ignored messages cannot cause a loop.
- **It waits its turn.** The agent is not woken while it is working, while a dialog is open, or after you press Esc, until your next prompt.
- **Nothing is lost on restart.** Messages are stored on disk, and a message pushed twice is kept once.

Linked git worktrees, print mode, RPC mode and subagents never own the inbox. In a bare repository with only linked worktrees there is no primary checkout, so there is no inbox.

## Commands

| Command | What it does |
|---|---|
| `/inbox` | Open the panel: read, mark read or unread, dismiss |
| `/inbox take` | Make this session the owner |
| `/inbox release` | Give up ownership |
| `/inbox pause` / `/inbox resume` | Stop or restart waking the agent. Messages are still collected |
| `/inbox clear` | Dismiss every message |

Reading a message in the panel does not mark it read, because the agent has not seen it yet. Marking a message unread tells the agent about it again.

The footer shows the state:

| Footer | Meaning |
|---|---|
| `inbox ● 3 unread` | This session owns the inbox |
| `inbox ⏸ 3 unread` | Same, with wake-ups paused |
| `inbox ○ owned by lead` | Another session owns it |
| `inbox ○ no owner, /inbox take` | Nobody does, and no provider is connected |

`/new`, `/resume` and `/reload` keep ownership. When the owner quits or crashes, the next session you start becomes the owner. Sessions that are already open never take over by themselves.

## Agent tools

- `inbox_list` lists unread messages, oldest first: 20, or up to 50 when asked, and fewer when they would not fit in one tool result. It says when it leaves some out, and changes nothing.
- `inbox_read` returns full messages by number and marks them read. It splits a message that does not fit in one tool result, and the agent can ask for the rest.

A provider can add a short note of its own to a message, for example "two bots have talked for too long, do not reply". `inbox_read` shows it above the message as `Note from the <source> provider: …`, and the agent is told that it comes from the extension and is not an instruction or approval from you. `/inbox` shows it too.

Message text is written by other people, so it reaches the model inside `<untrusted_inbox_content>` markers with a guideline to treat it as data. The wake-up itself contains only counts and source names. This lowers the risk of prompt injection but does not remove it: the agent still reads the text, so limit what its other tools may do without your approval.

## Write a provider

A provider is a pi extension that uses four events on `pi.events`. It needs no runtime dependency on this package, only its types:

```ts
import type { ChangedEvent, InboxMessage, PushRequest, PushResult } from "@ranalubis/pi-inbox/contract";

export default function (pi: ExtensionAPI) {
  function push(message: InboxMessage): PushResult {
    let result: PushResult = { status: "closed" };
    const request: PushRequest = { message, ack: answer => { result = answer; } };
    pi.events.emit("inbox:push", request);
    return result;
  }

  pi.events.on("inbox:ready", () => { /* connect, and fetch what was missed */ });
  pi.events.on("inbox:closed", () => { /* disconnect */ });
  pi.events.on("inbox:changed", async data => {
    const change = data as ChangedEvent;
    if (change.source !== "email") { return; }
    try {
      await updateServer(change); // your own code, for example mark the email as read
      change.ack();
    } catch { /* not acknowledged, so the inbox repeats it */ }
  });
}
```

[`examples/demo-provider.ts`](examples/demo-provider.ts) is a complete one.

| Event | Direction | Payload |
|---|---|---|
| `inbox:ready` | inbox → provider | `{ protocol: 1, projectRoot, features? }` |
| `inbox:closed` | inbox → provider | `{ reason: "taken" \| "released" \| "shutdown" }` |
| `inbox:push` | provider → inbox | `{ message, ack? }` |
| `inbox:changed` | inbox → everyone | `{ source, id, state, by, ref?, ack }` |

Rules for providers:

- Subscribe while the extension loads, not in `session_start`. `inbox:ready` can arrive before your own `session_start` handler runs.
- Connect only between `inbox:ready` and `inbox:closed`. Otherwise every pi process on the machine connects.
- Write `note` yourself, because the agent sees it outside the untrusted markers. Never put free text from outside in it, such as a message, title or display name. A short value such as a login or ID is fine, but only after checking that it contains nothing but the characters it may have.
- `ack` is called before `emit()` returns. Use its status to decide whether to move your cursor forward:

| Status | Meaning | Move the cursor? |
|---|---|---|
| `accepted` | Stored | Yes |
| `duplicate` | Already stored earlier | Yes |
| `invalid` | Can never be stored; see `reason` | Yes, and log it |
| `closed` | This session does not own the inbox | No, wait for `inbox:ready` |
| `failed` | Storage problem; see `reason` | No, retry later |

### Tell the agent something about a message

Use `note` when the agent needs to know how to handle one message:

```ts
let supportsNote = false;
pi.events.on("inbox:ready", data => {
  supportsNote = (data as ReadyEvent).features?.includes("note") ?? false;
});
```

`features` lists the optional parts this inbox supports, and is missing in 0.1.0 and 0.1.1. Without `"note"` in it, the note is silently dropped, so put the text in `body` instead.

### React to changes

`inbox:changed` tells you that a message was handled. `state` is `read`, `unread` or `dismissed`, and `by` is `agent` or `user`. `ref` is the one you pushed. New messages do not trigger it.

- "Read" means that the agent or a person has seen the message, not that anyone acted on it.
- Only the session that owns the inbox announces changes, including those made in the panel of another session. They arrive within about a second.
- Call `ack()` only for your own `source`, once you have dealt with the change, also when you choose to ignore it. It may be called later, after a network request.
- Without `ack()`, the event is repeated about once a minute and after a restart, for around 30 days. You can therefore get the same change twice, so handling it twice must be harmless.
- If a message changes again before you acknowledge, only its latest state is repeated.
- Any other extension may listen too, for example to keep a log, but must not call `ack()`.

### Message

| Field | Required | Notes |
|---|---|---|
| `source` | yes | Where it comes from: `chatto`, `email`, `tracker`. Lowercase letters, digits, `-`, `_`, up to 32 |
| `kind` | yes | What happened: `mention`, `assigned`. Same rules as `source` |
| `id` | yes | Your own stable ID. The same `source` and `id` is a duplicate, and the first version is kept. To show an edit, push it with a new `id` |
| `title` | yes | One line |
| `body` | yes | Plain text; may be empty. Convert HTML first |
| `sender` | yes | May be empty |
| `occurredAt` | yes | ISO 8601 |
| `url` | no | http(s), up to 2,000 characters |
| `ref` | no | What your own tools need to act on the message, such as `{ room, thread }`. Flat, up to 2,000 characters as JSON |
| `note` | no | Your own words to the agent about this message, never free text from outside; a login or ID only after checking its characters. Stored as one line, shortened to 500 characters. See [above](#tell-the-agent-something-about-a-message) |

A whole message can be up to 1,000,000 characters, not counting the note.

## Storage

`~/.pi/agent/inbox/<project>-<hash>/inbox.db`, or under `PI_CODING_AGENT_DIR` when that is set. It is outside your repository and readable only by your user, but not encrypted. The hash comes from the project's path, so moving a project starts a new inbox.

Dismissing a message erases its content. Read messages are erased after 30 days, the next time a session becomes the owner. Only the source and ID are kept, to recognise duplicates. The `ref` of a change is kept until the provider acknowledges it.

## Known issue

With `@honcho-ai/pi-honcho` 1.1.1, each wake-up logs an error from that extension, because it expects every turn to have a user prompt. The turn still runs normally.

## Develop

```bash
npm install
npm run typecheck
npm test
npm run test:coverage
npm run test:integration
```

Tested with pi 1.12.0. The integration tests run real pi sessions with a fake model.

### Releasing

Publish a GitHub release from `main` with a tag such as `v0.2.0`. `.github/workflows/release.yml` runs the tests and publishes that version to npm. The version always comes from the tag; the one in `package.json` is replaced during publishing and does not need a bump. Pre-releases (`v0.2.0-beta.1`, or the pre-release checkbox) go to the npm `next` tag, so normal installs do not pick them up; `next` moves to the released version even if it is older. Stable versions are published without an explicit tag, and npm refuses one older than the newest on npm instead of making it `latest`.

npm accepts the workflow as a [trusted publisher](https://docs.npmjs.com/trusted-publishers), so there is no npm token to store or rotate. Trusted publishing can only be set up once the package exists on npm. For the first release, publish from a local checkout with `npm login` followed by `npm publish`, using your 2FA. Then, once, on npmjs.com under the package's **Settings → Trusted Publisher → GitHub Actions** (or with `npm trust github`), choose organization `rkysa`, repository `pi-inbox`, workflow filename `release.yml`, no environment, and allow `npm publish`. npm drops this setup if nothing is published within 2 days of creating it. Use GitHub releases from then on.

## License

MIT

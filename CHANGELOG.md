# Changelog

## Unreleased

- Providers can add a `note` to a message: their own words to the agent, shown by `inbox_read` and `/inbox` outside the sender's text. `inbox:ready` now has `features`, which contains `"note"` when the inbox supports it.

## 0.1.0

- Code checks on every push and pull request, and releases published to npm from GitHub releases.
- First version: a per-project inbox that other extensions fill through `pi.events`, with batched wake-ups, `inbox_list` and `inbox_read` for the agent, and `/inbox` for people.
- `inbox:changed` tells providers when a message is read, marked unread or dismissed, and by whom. It is saved and repeated until the provider acknowledges it.

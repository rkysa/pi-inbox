import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { findProject, inboxDatabasePath } from "../src/project.ts";
import { tempDir } from "./helpers.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "protocol.file.allow=always", ...args], { cwd, stdio: "pipe" });

function repository(parent: string, name: string): string {
  const root = join(parent, name);
  mkdirSync(join(root, "src", "deep"), { recursive: true });
  git(root, "init", "-q");
  git(root, "commit", "-q", "--allow-empty", "-m", "first");
  return realpathSync.native(root);
}

test("any folder inside the primary checkout belongs to the same project", t => {
  const root = repository(tempDir(t), "shop");
  assert.deepEqual(findProject(root), { root, name: "shop", linkedWorktree: false });
  assert.deepEqual(findProject(join(root, "src", "deep")), findProject(root));
});

test("a linked worktree is recognised", t => {
  const parent = tempDir(t);
  const root = repository(parent, "shop");
  git(root, "worktree", "add", "-q", join(parent, "feature"));
  assert.equal(findProject(join(parent, "feature")).linkedWorktree, true);
});

test("a submodule is its own project, not a linked worktree", t => {
  const parent = tempDir(t);
  const library = repository(parent, "library");
  const root = repository(parent, "shop");
  git(root, "submodule", "add", "-q", library, "vendor");
  assert.deepEqual(findProject(join(root, "vendor")), { root: join(root, "vendor"), name: "vendor", linkedWorktree: false });
});

test("a folder outside git is its own project", t => {
  const dir = realpathSync.native(tempDir(t));
  assert.deepEqual(findProject(dir), { root: dir, name: basename(dir), linkedWorktree: false });
});

test("projects with the same name get different databases", () => {
  const first = inboxDatabasePath("/agent", { root: "/a/shop", name: "shop", linkedWorktree: false });
  const second = inboxDatabasePath("/agent", { root: "/b/shop", name: "shop", linkedWorktree: false });
  assert.match(first, /^\/agent\/inbox\/shop-[0-9a-f]{10}\/inbox\.db$/);
  assert.notEqual(first, second);
});

test("unusual characters in a project name stay out of the path", () => {
  assert.match(inboxDatabasePath("/agent", { root: "/a/my shop!", name: "my shop!", linkedWorktree: false }), /\/my-shop-[0-9a-f]{10}\/inbox\.db$/);
});

test("every project name keeps the same database slug", () => {
  const hash = "dc8f981898";
  const cases: [string, string][] = [
    ["shop", "shop"],
    ["my shop!", "my-shop"],
    ["---", "project"],
    ["!!!", "project"],
    ["", "project"],
    ["a---b", "a---b"],
    ["---a---", "a"],
    ["-".repeat(200), "project"],
    [`a${"-".repeat(200)}b`, `a${"-".repeat(200)}b`],
    [`${"-".repeat(100)}!${"-".repeat(100)}`, "project"],
    ["__proto__.x", "__proto__.x"],
    [".", "."],
    ["-.-", "."],
    ["🚀 café", "caf"],
  ];
  for (const [name, slug] of cases) {
    const path = inboxDatabasePath("/agent", { root: "/a/root", name, linkedWorktree: false });
    assert.equal(path, `/agent/inbox/${slug}-${hash}/inbox.db`, JSON.stringify(name));
  }
});

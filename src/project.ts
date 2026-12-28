import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export interface Project {
  root: string;
  name: string;
  linkedWorktree: boolean;
}

function checkoutRoot(start: string): string | undefined {
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) { return dir; }
    if (dir === dirname(dir)) { return undefined; }
  }
}

/** Submodules also have a `.git` file, but only a linked worktree's git directory has `commondir`. */
function isLinkedWorktree(root: string): boolean {
  const marker = join(root, ".git");
  if (!statSync(marker).isFile()) { return false; }
  const gitDir = /^gitdir: (.+)$/m.exec(readFileSync(marker, "utf8"))?.[1];
  return gitDir !== undefined && existsSync(join(resolve(root, gitDir), "commondir"));
}

export function findProject(cwd: string): Project {
  const start = realpathSync.native(cwd);
  const checkout = checkoutRoot(start);
  const root = checkout ?? start;
  return { root, name: basename(root) || "root", linkedWorktree: checkout !== undefined && isLinkedWorktree(checkout) };
}

function trimHyphens(text: string): string {
  let start = 0;
  while (start < text.length && text[start] === "-") { start++; }
  let end = text.length;
  while (end > start && text[end - 1] === "-") { end--; }
  return text.slice(start, end);
}

export function inboxDatabasePath(agentDir: string, project: Project): string {
  const slug = trimHyphens(project.name.replace(/[^\w.-]+/g, "-")) || "project";
  const hash = createHash("sha256").update(project.root).digest("hex").slice(0, 10);
  return join(agentDir, "inbox", `${slug}-${hash}`, "inbox.db");
}

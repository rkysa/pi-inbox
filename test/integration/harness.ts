import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fauxProvider, type FauxResponseStep } from "@earendil-works/pi-ai";
import {
  createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
  type ExtensionAPI, type ExtensionFactory, type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import inbox from "../../src/index.ts";
import { tempDir } from "../helpers.ts";

export function gitProject(t: TestContext) {
  const base = tempDir(t);
  const cwd = join(base, "shop"), agentDir = join(base, "agent");
  mkdirSync(cwd);
  mkdirSync(agentDir);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe" });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "first");
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previous === undefined) { delete process.env.PI_CODING_AGENT_DIR; } else { process.env.PI_CODING_AGENT_DIR = previous; }
  });
  return { base, cwd, agentDir, git };
}

export interface StartOptions {
  cwd: string;
  agentDir: string;
  responses?: FauxResponseStep[];
  mode?: "tui" | "print" | "rpc";
  provider?: ExtensionFactory;
}

export async function startPi(t: TestContext, { cwd, agentDir, responses = [], mode = "tui", provider }: StartOptions) {
  const model = fauxProvider({ tokensPerSecond: 100_000 });
  model.setResponses(responses);
  const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json") });
  modelRuntime.registerNativeProvider(model.provider);
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false } });
  let api: ExtensionAPI | undefined;
  const probe: ExtensionFactory = pi => { api = pi; };
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager, extensionFactories: provider ? [inbox, provider, probe] : [inbox, probe],
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd, agentDir, model: model.getModel(), modelRuntime, resourceLoader, settingsManager, sessionManager: SessionManager.inMemory(cwd),
  });
  const errors: string[] = [], notices: string[] = [], statuses: (string | undefined)[] = [];
  const uiContext = {
    notify: (text: string) => { notices.push(text); },
    setStatus: (_key: string, text: string | undefined) => { statuses.push(text); },
    confirm: async () => true,
  } as unknown as ExtensionUIContext;
  await session.bindExtensions({ mode, uiContext, onError: error => { errors.push(error.error); } });
  t.after(async () => {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
  });
  if (!api) { throw new Error("extensions did not load"); }
  return { session, model, pi: api, errors, notices, status: () => statuses.at(-1) };
}

export async function until(condition: () => boolean, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) { throw new Error("timed out waiting for a condition"); }
    await sleep(25);
  }
}

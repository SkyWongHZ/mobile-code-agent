import type { Tier } from "../tiers.js";
import { ClaudeBackend } from "./claude.js";
import { CodexBackend } from "./codex.js";

export interface BuildContext {
  repo: string;
  // File the backend may write its final message to (codex `-o`); claude ignores it.
  lastMessageFile: string;
}

export interface Backend {
  name: string;
  // Full command incl. backend-fixed flags; `prompt` is already tier-decorated.
  buildCommand(tier: Tier, prompt: string, ctx: BuildContext): { cmd: string; args: string[] };
  // Extract a one-line summary from the run; fall back to diffSummary when none.
  extractSummary(output: string, diffSummary: string, ctx: BuildContext): string;
}

const backends: Record<string, Backend> = {
  claude: new ClaudeBackend(),
  codex: new CodexBackend(),
};

export function getBackend(name: string): Backend {
  const backend = backends[name];
  if (!backend) {
    throw new Error(`未知执行后端: ${name}(可选: ${Object.keys(backends).join(", ")})`);
  }
  return backend;
}

export function isBackendName(name: string): boolean {
  return name in backends;
}

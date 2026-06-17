import { existsSync, readFileSync } from "node:fs";
import type { Tier } from "../tiers.js";
import type { Backend, BuildContext } from "./index.js";

// codex sandbox is coarser than claude's per-command allowlist (see spec 03 §2.4):
// workspace-write can still `git commit`, so the "cannot commit" guarantee is
// enforced separately by the reset-before-commit mitigation in cli.ts runCommit.
function sandboxForTier(tier: Tier): "read-only" | "workspace-write" {
  return tier === 1 ? "read-only" : "workspace-write";
}

export class CodexBackend implements Backend {
  readonly name = "codex";

  buildCommand(tier: Tier, prompt: string, ctx: BuildContext): { cmd: string; args: string[] } {
    return {
      cmd: "codex",
      args: [
        "exec",
        "-C",
        ctx.repo,
        "-s",
        sandboxForTier(tier),
        "-o",
        ctx.lastMessageFile,
        prompt,
      ],
    };
  }

  extractSummary(output: string, diffSummary: string, ctx: BuildContext): string {
    // Prefer the final agent message codex wrote to -o; more robust than JSONL.
    let text = "";
    if (existsSync(ctx.lastMessageFile)) {
      try {
        text = readFileSync(ctx.lastMessageFile, "utf8").trim();
      } catch {
        text = "";
      }
    }
    const searchText = text || output;
    const summaryMatch = /(?:^|\n)SUMMARY:\s*(.+)\s*$/m.exec(searchText);
    if (summaryMatch?.[1]?.trim()) {
      return summaryMatch[1].trim();
    }
    if (text) {
      return text.split(/\r?\n/).filter(Boolean).at(-1)?.trim() ?? text;
    }
    return diffSummary || "未提取到摘要";
  }
}

import type { Tier } from "../tiers.js";
import type { Backend, BuildContext } from "./index.js";

// Claude permission mapping is an allowlist (deny-by-default), so it lives with
// the claude backend rather than in the backend-agnostic tier definition.
interface ClaudePermission {
  permissionMode: "plan" | "acceptEdits";
  allowedTools: string[];
}

const claudePermissions: Record<Tier, ClaudePermission> = {
  1: {
    permissionMode: "plan",
    allowedTools: [
      "Read",
      "Grep",
      "Glob",
      "Bash(ls:*)",
      "Bash(cat:*)",
      "Bash(rg:*)",
      "Bash(git status:*)",
      "Bash(git diff:*)",
      "Bash(git log:*)",
      "Bash(npm test:*)",
      "Bash(pnpm test:*)",
    ],
  },
  2: {
    permissionMode: "acceptEdits",
    allowedTools: [
      "Read",
      "Edit",
      "Write",
      "Grep",
      "Glob",
      "Bash(npm test:*)",
      "Bash(npm run test:*)",
      "Bash(npm run build:*)",
      "Bash(pnpm test:*)",
      "Bash(node --test:*)",
      "Bash(git status:*)",
      "Bash(git diff:*)",
      "Bash(git log:*)",
      "Bash(ls:*)",
      "Bash(cat:*)",
      "Bash(rg:*)",
      "Bash(mkdir:*)",
      "Bash(mv:*)",
    ],
  },
};

function extractJsonResult(output: string): string | null {
  const trimmed = output.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed) as { result?: unknown };
    if (typeof parsed.result === "string" && parsed.result.trim()) {
      return parsed.result.trim();
    }
  } catch {
    return null;
  }
  return null;
}

export class ClaudeBackend implements Backend {
  readonly name = "claude";

  buildCommand(tier: Tier, prompt: string, _ctx: BuildContext): { cmd: string; args: string[] } {
    const permission = claudePermissions[tier];
    return {
      cmd: "claude",
      args: [
        "-p",
        "--output-format",
        "json",
        "--permission-mode",
        permission.permissionMode,
        `--allowedTools=${permission.allowedTools.join(" ")}`,
        prompt,
      ],
    };
  }

  extractSummary(output: string, diffSummary: string, _ctx: BuildContext): string {
    const jsonResult = extractJsonResult(output);
    const searchText = jsonResult ?? output;
    const summaryMatch = /(?:^|\n)SUMMARY:\s*(.+)\s*$/m.exec(searchText);
    if (summaryMatch?.[1]?.trim()) {
      return summaryMatch[1].trim();
    }
    if (jsonResult) {
      return jsonResult.split(/\r?\n/).filter(Boolean).at(-1)?.trim() ?? jsonResult;
    }
    return diffSummary || "未提取到摘要";
  }
}

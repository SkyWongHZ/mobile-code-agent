export type Tier = 1 | 2;

interface TierConfig {
  permissionMode: "plan" | "acceptEdits";
  allowedTools: string[];
  promptSuffix: string;
}

const readonlySuffix = `

要求:
1. 只阅读和总结,不要修改任何文件
2. 最后一行输出:SUMMARY: <结论>`;

const editSuffix = `

要求:
1. 先快速读项目结构再动手
2. 修改前用一句话说明计划
3. 修改代码
4. 跑必要测试
5. 最后另起一行,用恰好一行输出:SUMMARY: <一句话说明改了什么>`;

const tierConfigs: Record<Tier, TierConfig> = {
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
    promptSuffix: readonlySuffix,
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
      "Bash(node:*)",
      "Bash(git status:*)",
      "Bash(git diff:*)",
      "Bash(git log:*)",
      "Bash(ls:*)",
      "Bash(cat:*)",
      "Bash(rg:*)",
      "Bash(mkdir:*)",
      "Bash(mv:*)",
    ],
    promptSuffix: editSuffix,
  },
};

export function parseTier(value: string): Tier {
  if (value === "1" || value === "2") {
    return Number(value) as Tier;
  }
  throw new Error(`权限档只能是 1 或 2,收到: ${value}`);
}

export function getTierConfig(tier: Tier): TierConfig {
  return tierConfigs[tier];
}

export function claudeArgsForTier(tier: Tier): string[] {
  const config = getTierConfig(tier);
  return [
    "--permission-mode",
    config.permissionMode,
    `--allowedTools=${config.allowedTools.join(" ")}`,
  ];
}

export function decorateTask(tier: Tier, task: string): string {
  return `${task.trim()}${getTierConfig(tier).promptSuffix}`;
}

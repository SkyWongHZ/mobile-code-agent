export type Tier = 1 | 2;

// Tier is now a backend-agnostic *intent* (readonly vs edit). Each backend maps
// it to its own permission model: claude → --allowedTools allowlist (claude.ts);
// codex → --sandbox mode (codex.ts).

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

const promptSuffixes: Record<Tier, string> = {
  1: readonlySuffix,
  2: editSuffix,
};

export function parseTier(value: string): Tier {
  if (value === "1" || value === "2") {
    return Number(value) as Tier;
  }
  throw new Error(`权限档只能是 1 或 2,收到: ${value}`);
}

export function decorateTask(tier: Tier, task: string): string {
  return `${task.trim()}${promptSuffixes[tier]}`;
}

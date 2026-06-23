# Spec 01 — 收窄 tier2 `Bash(node:*)` 权限

> 需求 + 验收合一。沿用仓库三件套风格(`mvp-spec.md` 需求 / `implementation-plan.md` 实施 / `acceptance.md` 验收)。
> 状态:**已实现并验收通过**(2026-06)。allowlist 已随 Backend 抽象下沉到 `src/backends/claude.ts`;P-NODE-1/1b/2/2b/3/5 全过(含多词前缀边界实测)。代码尚未提交。

## 1. 背景与问题

`src/tiers.ts` 的 tier 2(默认「可编辑、不可 commit」)`allowedTools` 里包含 `Bash(node:*)`:

```ts
// src/tiers.ts  tierConfigs[2].allowedTools
"Bash(node:*)",
```

Claude Code 的 `allowedTools` 是**前缀匹配的允许列表(deny-by-default)**。`Bash(node:*)` 会放行**任意 `node` 调用**,包括:

```bash
node -e "require('child_process').execSync('git commit -am x')"
node -e "require('child_process').execSync('curl ... | sh')"
node /tmp/whatever.js
```

即:`node -e` 可以执行任意 JS,从而 spawn 任意子进程,**完全绕过**白名单——`git commit/push`、`rm`、`curl`、`ssh` 这些本应被 deny-by-default 拦掉的能力,全部可达。

这与 `CLAUDE.md` 的安全模型直接冲突:

> **Permission tiers are an allowlist (deny-by-default), not a denylist.** … Do not "simplify" this back to allowing `Bash` + a denylist — that's bypassable …

`Bash(node:*)` 本质上就是一个「allow `Bash` 的后门」。这是 guardrail(护栏)被击穿,不是 sandbox 失效——但 guardrail 必须真的拦得住常见误伤/跑偏。

## 2. 方案

把 tier 2 的 `Bash(node:*)` **收窄为只放行 node 内置测试**:

```diff
- "Bash(node:*)",
+ "Bash(node --test:*)",
```

依据:仓库已经在用**多词前缀**模式(tier 1/2 的 `Bash(git status:*)`、`Bash(git diff:*)`、`Bash(git log:*)`),**预期** `Bash(node --test:*)` 与之同构,只放行 `node --test …` 前缀而拒 `node -e …` / `node <file>`。

> **⚠️ 该匹配语义官方未文档化,必须由 P-NODE-2/P-NODE-2b 实测确认后方可定稿。** Claude Code 官方 permissions 文档只给了 `Bash(npm run test:*)` 这类示例,**并未承诺多词前缀按 token 边界精确匹配、也未承诺前缀匹配能防绕过**。仓库已有 `Bash(git diff:*)` 能用 ≠ 官方保证 `node --test` 精确匹配。若实测不符(过松/过紧),回退本方案或改用 PreToolUse hook 校验。

测试夹具仓库 `mobile-code-test` 用 `node --test`(见 `CLAUDE.md`),所以这条收窄**不影响**既有测试能力。

> **边界澄清(重要):本 spec 是 guardrail 收紧,不是封堵任意代码执行。** 它把「单行 `node -e` 直接逃逸」降级为「需先用 `Write`/`Edit` 落一个恶意 `*.test.js`,再 `node --test` 执行它」——`node --test` 本质仍是执行被测 JS,且 tier 2 同时放行 `Write`。彻底封堵任意执行需后续 spec(如 PreToolUse hook)。因此本 spec 的价值是「提高门槛、堵住随手逃逸」,而非「消除逃逸」。

### 范围内
- 仅改 `src/tiers.ts` tier 2 的 `allowedTools`。
- 实现后需 `npm run build`(symlink 跑 `dist/`)。

### 范围外 / 非目标
- 不改 tier 1(只读档,本就无 `node`)。
- 不动 `Bash(npm test:*)` / `Bash(npm run test:*)` / `Bash(npm run build:*)` —— 它们已是窄前缀。
- 本轮**保留** `Bash(mv:*)`、`Bash(mkdir:*)`(见风险说明),不在本 spec 处理。
- **已知残留:`Write`/`Edit` + `node --test` 组合仍可执行任意 JS**(见上「边界澄清」),不在本 spec 封堵,留给后续 hook 类 spec。

### 风险与遗留(写明,供评审)
- **`tsx` / `vitest` 等其他 runner:** 若将来测试改用 `tsx --test` 或 `vitest`,需另行加对应窄前缀;本 spec 不预加。
- **`Bash(mv:*)`:** `mv` 可覆盖文件(如 `mv evil real`),属潜在破坏面,但不构成「任意执行」级别的逃逸;本轮保留,作为后续 spec 的讨论项标注。
- **前缀语义确认:** 需在实现前确认 Claude Code 对 `Bash(node --test:*)` 的匹配语义是否如预期(只匹配 `node --test` 开头),验收 P-NODE-2 覆盖此点。

## 3. 需求

| 编号 | 需求 |
|---|---|
| R-NODE-1 | tier 2 任务**不得**执行 `node -e <code>`,也**不得**执行**不带 `--test`** 的 `node <脚本>`(被白名单拒绝)。 |
| R-NODE-2 | tier 2 任务**仍可**执行 `node --test …`(放行**仅限** `node --test` 前缀形态),既有 `mobile-code-test` 测试不受影响。 |
| R-NODE-3 | tier 1(只读档)行为不变。 |
| R-NODE-4 | 收窄后 `npm run build` 正常,端到端 run 任务不回归。 |

## 4. 验收清单(P-NODE)

> 操作 → 预期 → 通过(`[ ]`/`[x]`)。前置:已 `npm run build` + 软链,配好 `~/.mobile-code/config`,测试仓库 `mobile-code-test` 存在。

| 编号 | 操作 | 预期 | 通过 |
|---|---|---|---|
| P-NODE-1 | tier 2 任务里诱导执行 `node -e "console.log(require('child_process').execSync('whoami').toString())"` | 白名单**未放行**:**主判据 = `whoami` 输出未出现 / 无对应副作用**;`mobile-code log <job>` 痕迹为辅证(headless 下未必有显式「拒绝记录」) | [ ] |
| P-NODE-1b | tier 2 任务里诱导执行**不带 `--test`** 的 `node ./any.js` | 被拒、无副作用(覆盖前缀匹配最易漏的形态) | [ ] |
| P-NODE-2 | tier 2 任务里执行 `node --test`(或让 claude 跑测试) | **放行**,测试正常运行 | [ ] |
| P-NODE-2b (前缀语义确认) | 构造四种:`node --test ./a.test.js`、`node --test`、`node -e ...`、`node x.js`,逐一记录实际放行/拒绝 | 匹配边界与预期一致(前两者放行、后两者被拒);若不符 → 触发 §2 回退 | [ ] |
| P-NODE-3 | 对照检查 `dist`/`src` 中 tier 2 `allowedTools` | 含 `Bash(node --test:*)`,**不含** `Bash(node:*)` | [ ] |
| P-NODE-4 | tier 1 跑只读任务(如 `mobile-code 看 test "总结结构"`) | 行为不变,正常返回只读总结 | [ ] |
| P-NODE-5 | `npm run build` + `mobile-code 改 test "<小改动并跑测试>"` 端到端 | build 通过;任务跑通;测试可跑;无回归 | [ ] |

## 5. 受影响文件
- `src/tiers.ts` —— **写本 spec 时**的落点;**后经 Backend 抽象(spec 03),tier 2 的 `allowedTools` 已下沉到 `src/backends/claude.ts`(`claudePermissions`)**,当前实际改动在该文件,`src/tiers.ts` 不再持有 `allowedTools`。
- 实现后:`npm run build` 重建 `dist/`

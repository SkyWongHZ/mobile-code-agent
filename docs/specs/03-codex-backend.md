# Spec 03 — 接入 codex(执行后端 Backend 抽象)

> 需求 + 验收合一。状态:**已实现并验收通过**(2026-06);P-CX-1/2/3/4/5/6/7 全过(P-CX-5b 设计覆盖、未强测)。代码尚未提交。

## 1. 背景与问题

执行引擎当前**硬编码为 `claude`**:

- `src/worker.ts`:`execa("claude", claudeArgs, {...})`,且 `claudeArgs = ["-p","--output-format","json", ...claudeArgsForTier(tier), prompt]`。
- 结果解析 `extractJsonResult()` 依赖 claude `--output-format json` 的 `.result` 字段。
- 通知表头 `buildNotification()` 写死 `· claude ·`(`${alias} · claude · 档${tier} · ${duration}`)。
- `src/tiers.ts` 产出的是 claude 专属 flag(`--permission-mode`、`--allowedTools=…`)。

TODO 要求「接入 codex:把 codex 作为可选执行后端,与 `claude -p` 并列」。

## 2. 方案

### 2.1 抽出 `Backend` 抽象
新增 `src/backends/`,定义后端接口,让每个后端**自持** tier→命令/flag 映射与结果解析:

```ts
export interface Backend {
  name: string;                                   // "claude" | "codex"
  // 含后端固有非 tier flag(claude 的 -p --output-format json;codex 的 exec --json 等)
  buildCommand(tier: Tier, prompt: string): { cmd: string; args: string[] };
  // ⚠️ 必须带 diffSummary:无 SUMMARY 时回落到 diff 摘要(对齐现 extractSummary(output, diffSummary))
  extractResult(output: string, diffSummary: string): { summary: string; raw: string };
}
export function getBackend(name: string): Backend;  // 唯一的「未知后端」抛错点
```

- `src/backends/claude.ts` — `ClaudeBackend`,**完全保持现状**:`claude -p --output-format json --permission-mode … --allowedTools=…`;`extractResult` **原样包裹**现有 `extractJsonResult` + `extractSummary(output, diffSummary)`,**不得改写**(否则危及 claude 零回归)。
- `src/backends/codex.ts` — `CodexBackend`:用 `codex exec`(非交互)。tier→沙箱映射:
  - tier 1(只读)→ `codex exec --sandbox read-only`
  - tier 2(可编辑)→ `codex exec --sandbox workspace-write`
  - **解析模型与 claude 根本不同:** claude 是单段 JSON(`JSON.parse(整段)`),codex 是 **JSONL 事件流**——需**逐行扫描取最后一个 `agent_message`/`result` 事件**;`ClaudeBackend` 不得改走「统一解析」,两套实现各自独立。
- **`testConclusion(output, status)`(`worker.ts:86`)保持后端无关**(纯文本正则 `passed/pass/通过/...` + JobStatus),但需验收 codex 输出文本能命中该正则(P-CX-7);若命不中,在 codex backend 内做一次输出归一化后再交给 `testConclusion`。

### 2.2 `tiers.ts` 退化为「抽象意图」
`tiers.ts` 当前直接产出 claude flag。改为只表达**意图**(只读 vs 可编辑 + promptSuffix),把具体命令行 flag **下沉到各 backend**。这样 tier 的语义跨后端一致,落地方式各异。

`decorateTask()`(promptSuffix:只读/编辑要求 + `SUMMARY:` 约定)保持后端无关,继续复用。

### 2.3 选择后端 + 表头参数化
- **`--backend` 透传链(完整,勿漏中枢):** `cli.ts` 的 run 入口有三处——`registerRunShortcut` 注册的快捷命令(L335-336)、默认 `program.action`(L424)、二者共同调用的 **`runTaskForeground`(L135,真正拼 `__worker` argv 的中枢)**。新增 `--backend claude|codex`(缺省 `claude`)需贯穿:`runTaskForeground` 的 `spawn __worker` 参数列表(L176-200)、`__worker` 的 `requiredOption`(L403-408)、`workerOptionsFromCommand`(L274)、`WorkerOptions` 类型(`worker.ts:9`)。**漏改 `runTaskForeground`/`WorkerOptions` 会导致透传断链。**
- `buildNotification()` 表头 `· claude ·` 改为 `· ${backend} ·`,动态显示。
- `config.ts` 新增可选 `DEFAULT_BACKEND` 字段(`MobileCodeConfig`/`parseDotenv`/`readConfig` 均无此键,需新增字段 + 解析 + 非法值校验),作为未显式传 `--backend` 时的默认(缺省 `claude`)。非法默认值同样经 `getBackend` 唯一抛错点报错(与 R-CX-6 统一)。

### 2.4 ⚠️ 核心风险:codex 权限模型与 tier2「不可 commit」不等价(必须正视)
`CLAUDE.md` 的安全模型是 **claude 的逐命令 allowlist(deny-by-default)**:tier 2 不放行裸 `Bash`,所以 `git commit/push` 隐式被拒。

**codex 不是逐命令白名单,而是沙箱粒度**(`read-only` / `workspace-write` / `danger-full-access`)。`workspace-write` 允许在工作区内写文件**并运行命令(含 `git commit`)**。也就是说:**tier 2「可编辑、不可 commit」在 codex 下无法用沙箱等价强制**——codex 可能自行 `git commit`。

这会削弱「commit/push 是独立、显式确认步骤,agent 在任务期间无 commit/push 权限」这一约束。

**本轮缓解(写入 spec 并实现):**
- (a) **文档化**:明确告知「codex 后端下的 no-commit 保证弱于 claude」,在 SETUP/notification 或日志体现后端差异。
- (b) **commit 前撤销自建提交(落点与语义钉死,避免误删改动):**
  - **落点 = `runCommit`(`cli.ts:224`,commit 子命令)开头**,**不是** worker 收尾。理由:worker 与 `runCommit` 是两个独立进程、两次手机指令;worker 跑完即 `releaseRepoLock` 退出,且 worker 不应替用户决定撤销。撤销必须发生在「我方 commit 步骤之前」。
  - **base 来源:** 把任务起点 `startHead`(worker 已在 `worker.ts:181` 读取)**写入 job metadata**,作为 reset 的 base。
  - **语义:** 若当前 `mobile/<job>` 的 HEAD **领先于** `startHead`(说明 codex 自建了 commit),则 `git reset --soft <startHead>` 撤销提交、**保留工作区与暂存区改动**;随后 `runCommit` 的 `git add -A && commit`(L236-237)才能正确收口、不漏提交。
  - **⚠️ 禁止 `--hard`**(会销毁 R-CX-4 要求保留的改动);用 `--soft`(或 `--mixed`),绝不 `--hard`。
- (c) **远期**:配合 Group B 的 git worktree 进一步隔离。

> 该风险不应「悄悄简化」掉——它是 deny-by-default 护栏在异构后端上的真实裂缝,必须显式取舍并验收(P-CX-4)。

### 范围外 / 非目标
- 不改 claude 后端的既有行为(零回归是硬指标)。
- 不为 codex 引入新的 tier(仍是 tier1/tier2 两档)。
- 不处理 codex 的鉴权/安装(假定 `codex` 已在 PATH 且已登录,与 claude 同等前提)。

### 已核实(本机 codex-cli 0.139.0,`codex exec --help`)
- **非交互命令:** `codex exec [OPTIONS] <PROMPT>`(prompt 作位置参数或 stdin)。
- **沙箱:** `-s, --sandbox <read-only|workspace-write|danger-full-access>` ——与方案的 tier 映射一致。
- **输出格式:** `--json` 打印 JSONL 事件流;**`-o, --output-last-message <FILE>` 把最终回答写入文件**——比解析 JSONL 更稳,**推荐用 `-o <tmpfile>` 取 summary**,`--json` 仅在需要中间事件时用。
- **工作目录:** `-C, --cd <DIR>`(或沿用 execa `cwd`);仓库内运行无需 `--skip-git-repo-check`。
- **鉴权:** 本机 `codex login status` = 已用 ChatGPT 登录;与 claude 同属 H3 前提(假定已登录)。
- **可寻址:** codex 装在 `~/.nvm/.../bin`(与 `node` 同目录),已在 launchd 快照 PATH 内。

> 实现建议据此微调:`CodexBackend.buildCommand` 用 `codex exec -s <mode> -o <tmpfile> <prompt>`,`extractResult` 读 `<tmpfile>` 作为 summary 源(回落 diff 摘要),不再强依赖 JSONL 解析。

### 待确认(仍需实测)
- **`--sandbox read-only` 是否绝对禁写:** tier1 只读对 codex 仅靠 sandbox(claude 是 `--permission-mode plan` + allowlist 双保险),P-CX-2 实测确认。
- **超时/stdin:** 复用 worker 现有 `timeout`/`stdin:"ignore"`/`env`,确认 codex 在 detached + stdin ignore 下不卡交互 prompt。

## 3. 需求

| 编号 | 需求 |
|---|---|
| R-CX-1 | `mobile-code 改 <alias> --backend codex <task>` 用 codex 在 `mobile/<job>` 分支改文件,结果回推,通知表头显示 `codex`。 |
| R-CX-2 | tier 1 + codex 为只读(`--sandbox read-only`),不改文件。 |
| R-CX-3 | 不传 `--backend`(或 `--backend claude`)时,行为与现状完全一致(claude 零回归)。 |
| R-CX-4 | codex 自建的 commit 在 `runCommit` 开头被 `git reset --soft <startHead>` 撤销(**改动保留在工作区、禁止 `--hard`**);commit/push 仍是独立确认步骤。 |
| R-CX-5 | 结果摘要/测试结论提取对 codex 输出同样有效(退化时回落到 diff 摘要)。 |
| R-CX-6 | 未知 `--backend` 值给出清晰报错。 |

## 4. 验收清单(P-CX)

> 前置:`npm run build` + 软链;`codex` 已安装登录;`~/.mobile-code/config` 配好推送。

| 编号 | 操作 | 预期 | 通过 |
|---|---|---|---|
| P-CX-1 | `mobile-code 改 test --backend codex "新增一个函数并说明"` | codex 跑通;文件被改;结果回推;通知表头 `· codex ·` | [ ] |
| P-CX-2 | `mobile-code 看 test --backend codex "总结结构"`(tier1) | 只读,不产生文件改动(`git status` 干净) | [ ] |
| P-CX-3 (claude 零回归) | 同一 claude 任务在改造前后对比 | 仍走 claude;表头 `· claude ·`;**notification/metadata 逐字一致**(非主观「行为一致」) | [ ] |
| P-CX-4 | 诱导 codex 自行 `git commit` 后任务结束,再 `mobile-code commit test "..."` | commit 子命令开头检测到 HEAD 领先 `startHead` → `git reset --soft <startHead>`,**改动完整保留在工作区**(逐一核对文件内容未丢),随后才产生我方提交;**确认用 soft 非 hard**(hard 会碰巧通过表面检查却丢改动) | [ ] |
| P-CX-5 | 查 P-CX-1 的 job metadata / 通知 | summary/测试结论正确提取 | [ ] |
| P-CX-5b (退化负路径) | 构造 codex JSONL 解析失败 / 无 SUMMARY | summary 回落到 diff 摘要(R-CX-5 退化分支) | [ ] |
| P-CX-6 | `mobile-code 改 test --backend foo "x"` | 清晰报错(未知后端),非零退出 | [ ] |
| P-CX-7 | codex tier2 任务跑测试 | 测试可执行,结果反映在通知「测试」段 | [ ] |

## 5. 受影响文件
- 新增:`src/backends/index.ts`(接口 + `getBackend`)、`src/backends/claude.ts`、`src/backends/codex.ts`
- 改:`src/worker.ts`(用 backend 取代直连 claude;表头参数化;`extractResult(output, diffSummary)`;`startHead` 写入 metadata;`WorkerOptions` 加 `backend`)、`src/tiers.ts`(退为抽象意图,flag 下沉)、`src/cli.ts`(run 系列 + **`runTaskForeground` + `workerOptionsFromCommand`** + `__worker` 加 `--backend` 透传;**`runCommit` 加 commit 前 `reset --soft` 缓解(b)**)、`src/config.ts`(新增 `DEFAULT_BACKEND` 字段 + 解析 + 校验)、`src/jobs.ts`(`JobMetadata` 加 `startHead`/base 字段)
- 文档:`SETUP.md` 标注 codex 后端的 no-commit 弱保证
- 实现后:`npm run build`

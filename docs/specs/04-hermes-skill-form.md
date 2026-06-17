# Spec 04 — agent→skill 形式接入 Hermes

> 需求 + 验收合一。状态:**已实现并验收通过**(2026-06);交付通用 Agent Skill,P-SK-1~6 全过(含手机端入站路由)。代码尚未提交。

## 1. 背景与问题

当前链路里,Hermes 靠**自然语言解析 + terminal 工具**调 `mobile-code`(见 `CLAUDE.md`:「Hermes parses the natural-language message and invokes `mobile-code`」)。这种「NL → 终端命令」的隐式约定脆弱:意图/别名/档位/子命令全靠提示词临场拼,容易拼错或漏参,且没有结构化的「何时用、怎么用」契约。

TODO 要求「将 mobile-code-agent 替换为 skill 形式,接入 Hermes agent」。

目标:用一份**业界通用的 Agent Skill(SKILL.md)契约**把 mobile-code 的意图与用法结构化下来,让编排 agent 以「技能」而非「裸终端调用」来驱动 mobile-code。CLI 仍是执行引擎,skill 是其上的使用说明书 + 触发契约。

> **设计取向(已落地):skill 做成 vendor-neutral 的通用 Agent Skill**,不绑死 Hermes。核心遵循 Anthropic Agent Skills 格式(`SKILL.md` + `name`/`description` + body),同一份文件可被 **Hermes / Claude Code / Claude.ai / Agent SDK** 加载。正文措辞用「the calling/orchestrating agent」而非写死 Hermes;不加 `metadata.hermes` 等单家私有字段。

## 2. 方案

### 2.1 交付物:随仓库的 SKILL.md
- **源文件随本仓库交付:** `skills/software-development/mobile-code/SKILL.md`(committed,真源)。
- **安装到 Hermes:** 拷贝或软链到 `~/.hermes/skills/software-development/mobile-code/SKILL.md`(写进 `SETUP.md` 的安装步骤)。category 选 `software-development`(mobile-code 是远程编程遥控工具,与该类同族)。

> 依据已调研的 Hermes 技能作者指南 `~/.hermes/skills/software-development/hermes-agent-skill-authoring/SKILL.md`:`skill_manage(action='create')` 写的是 `~/.hermes/skills/`(user-local),**不**写仓库树;in-repo 技能用 `write_file` + `git add`。本仓库不是 hermes-agent 源码树,因此采用「仓库存源 + 安装步骤拷到 user-local」的方式。

### 2.2 frontmatter(通用 Agent Skills 标准)
硬性(Agent Skills 通用核,Hermes 校验也只认这两项):
- 文件**首字节**即 `---`(无前导空行/BOM),以 `\n---\n` 收尾,后接非空 body。
- 解析为 YAML mapping;含 `name`、`description`。
- `name`:小写 + 连字符,≤ 64 字符。
- `description`:≤ 1024 字符,且**以 "Use when …" 开头**。

标准可选字段:`license`、`version`、`allowed-tools`(Claude Code 识别)、`metadata`(自由扩展)。
**不使用** `metadata.hermes`、`author: Hermes Agent` 等单家私有字段,保证跨系统可移植。

```yaml
---
name: mobile-code
description: Use when 用户从手机/IM 想遥控本机 Claude Code 编程任务……(≤1024 字符,"Use when" 开头)
license: MIT
version: 1.0.0
allowed-tools: Bash
metadata:
  tags: [mobile, remote-coding, claude-code, telegram, feishu, async]
---
```

> **可移植性:** 同一份 SKILL.md 装到 Hermes(`~/.hermes/skills/<category>/<name>/`)、Claude Code(`~/.claude/skills/<name>/` 或 `<repo>/.claude/skills/<name>/`,扁平约定)、Agent SDK / Claude.ai 均可加载;各系统只是**目录摆放约定不同**,文件本身一致。Hermes 不强制 `metadata.hermes`,只校验 `name`/`description`,故去掉私有字段不影响其加载。

### 2.3 body(同辈结构,8–15k 字符,总长 ≤ 100k)
结构:`# Title` → `## Overview` → `## When to Use`(含 "Don't use for:" 反触发)→ 主体 → `## Common Pitfalls` → `## Verification Checklist`,可选 `## One-Shot Recipes`。

主体覆盖 mobile-code 的真实命令面(对齐 `src/cli.ts`):

| 意图(NL) | 命令 | 档 |
|---|---|---|
| 看 / 查 / 读 / 分析 / 总结 | `mobile-code 看 <alias> <task>`(= read/ask/plan,tier1 只读) | 1 |
| 改 / 修 / 做 / 实现 / 新增 | `mobile-code 改 <alias> <task>`(= edit/work/do/fix,tier2 可编辑) | 2 |
| 提交 | `mobile-code commit <alias> <message>`(独立确认,不 push) | — |
| 推送 | `mobile-code push <alias>` | — |
| 看日志 | `mobile-code log [job]` | — |
| 列项目 / 注册 | `mobile-code projects` / `mobile-code 注册 <alias> <path>` | — |
| (默认,无意图词) | `mobile-code <alias> <task>` → 默认 tier2(`cli.ts:424` 顶层 action) | 2 |
| (显式档位,脚本/测试用) | `mobile-code -t 1\|-t 2 <alias> <task>` | 1/2 |

> **排除声明:** `ping` / `echo` / `detach-probe` 是 Phase 0 调试命令,**故意不纳入** skill 日常契约。

主体还须讲清非显然的运行模型与坑(来自 `CLAUDE.md`):
- **异步「受理即返回」**:run 命令秒回「已受理 job#…」,真正结果稍后由 worker 推回 IM——Hermes 不应等终端阻塞出结果。
- **commit / push 是分离且需显式确认的步骤**,agent 在 run 任务期间无 commit/push 权限;不要在一条 NL 里自动 commit。
- **权限档**:tier1 只读、tier2 可编辑不可 commit(deny-by-default 白名单)。
- **PATH / launchd 坑**:`hermes gateway install` 时快照 PATH,`~/.local/bin`(及 `claude`/`node` 所在目录)必须在内,否则 mobile-code/别名需绝对路径。

### 范围外 / 非目标
- 不重写 mobile-code 的执行逻辑;CLI 仍是引擎,skill 只是契约/说明书。
- 不在 skill 里实现飞书/codex(那是 spec 02/03);但 skill 文案可顺带提及 `--backend`、多通道回推。
- 不改 Hermes 本体或其工具集。

### 待确认 / 风险
- **安装方式(收敛为「拷贝」):** 本轮**推荐拷贝**到 `~/.hermes/skills/software-development/mobile-code/`(最稳);SETUP 写明「仓库内 SKILL.md 更新后需重新拷贝同步」。软链能否被 Hermes skill loader 跟随属未验证假设;若改用软链,P-SK-3 须加一步实测 loader 能否识别软链。
- **会话缓存(硬约束):** skill loader 在会话开始时初始化;新装 skill **必须新开 Hermes 会话才可见**(预期,非 bug)。因此 **P-SK-4/P-SK-5 也必须在 P-SK-3 的同一新会话内执行**,不可在旧会话测路由。
- **description 长度预算:** "Use when" 开头 + ≤1024 字符,需覆盖看/改/commit/push 及中英别名的触发面又不超长——建议 description 控制在 ~300–500 字符,详细命令面放 body。

## 3. 需求

| 编号 | 需求 |
|---|---|
| R-SK-1 | 仓库内存在 `skills/software-development/mobile-code/SKILL.md`,通过 Hermes frontmatter 校验规则。 |
| R-SK-2 | 提供安装步骤(SETUP),装到 `~/.hermes/skills/software-development/mobile-code/` 后,新开 Hermes 会话可加载该技能。 |
| R-SK-3 | skill 文档准确映射意图→子命令(看/改/commit/push/log/projects/注册 + **无意图词的默认 action + `-t 1/-t 2` 显式档位**)与档位,且与 `src/cli.ts` 实际命令一致;Phase 0 命令(ping/echo/detach-probe)按设计排除。 |
| R-SK-4 | skill 文档讲清异步「受理即返回」模型、commit/push 需独立确认、PATH/launchd 坑;并保留 `-t 1/-t 2` 标志说明(CLAUDE.md 硬性要求)。 |
| R-SK-5 | frontmatter 合规(name≤64 小写连字符;description≤1024 且 "Use when" 开头);采用通用 Agent Skills 标准字段(可含 license/version/allowed-tools/metadata),**不含单家私有字段**;总长 ≤100k(目标 8–15k)。 |

## 4. 验收清单(P-SK)

> 前置:仓库已写 `skills/software-development/mobile-code/SKILL.md`;Hermes 已安装。

| 编号 | 操作 | 预期 | 通过 |
|---|---|---|---|
| P-SK-1 (本地) | 跑校验脚本(见 authoring 指南):检查 `startswith("---")`、frontmatter 解析、`name`/`description` 存在、`len(description)≤1024`、`len(content)≤100000` | 全部断言通过 | [ ] |
| P-SK-2 (本地) | 核对 frontmatter(通用标准) | name 小写连字符 ≤64;description ≤1024 且 "Use when" 开头;含 `license`/`allowed-tools`/`metadata.tags`;**不含** `metadata.hermes`/`author: Hermes Agent` 等私有字段 | [ ] |
| P-SK-3 (需新会话) | **拷贝**到 `~/.hermes/skills/software-development/mobile-code/`,**新开** Hermes 会话 | `skills_list`/`skill_view` 能看到 mobile-code 技能 | [ ] |
| P-SK-4 (需新会话+端到端) | 在 P-SK-3 的同一新会话内,手机发「看 test 的结构」「改 test 加个函数」 | 分别路由到 `mobile-code 看 test …`(tier1)/`mobile-code 改 test …`(tier2) | [ ] |
| P-SK-5 (需新会话+端到端) | 同一新会话内,手机发「提交 test 改动 / 推送 test / 看 test 日志」 | 分别映射到 `commit` / `push` / `log`,且不在 run 里自动 commit | [ ] |
| P-SK-6 (本地) | 对照 `src/cli.ts` 逐条核对 skill 里的命令/别名/档位(含默认 action 与 `-t`) | 全部与实际命令一致,无过时/虚构命令;Phase 0 命令按设计排除 | [ ] |

## 5. 受影响文件
- 新增:`skills/software-development/mobile-code/SKILL.md`(随仓库交付)
- 改:`SETUP.md`(安装到 `~/.hermes/skills/...` 的步骤 + 新会话生效说明)
- 调研依据(只读参考):`~/.hermes/skills/software-development/hermes-agent-skill-authoring/SKILL.md`

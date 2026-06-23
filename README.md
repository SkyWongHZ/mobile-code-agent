# mobile-code

把手机变成你 Mac 上 [Claude Code](https://claude.ai/code) 的远程遥控器。

在 Telegram 或飞书里发一条自然语言消息，编码任务就会在你机器上的目标仓库里跑起来，
结果再推回到你的聊天里。

```
手机 (Telegram / 飞书)
   → Hermes 网关 (跑在 Mac 上，负责解析并路由消息)
      → mobile-code <别名> "<任务>"   (或快捷词，如：改 <别名> <任务>)
         → claude -p   (或 codex)  在目标仓库里执行
            → 结果推回你的聊天
```

Hermes 只是消息入口 + 路由。真正的编码由本机的 `claude` CLI 完成；`mobile-code`
是中间的胶水层，负责解析项目、强制权限分级、在隔离分支上跑任务、并把结果汇报回来。

## 已完成的需求功能

下面是项目当前**已实现并通过验收**的能力（对应 `docs/specs/` 下的各份需求文档）：

### 核心链路（MVP）
- **两进程异步模型**：`run` 命令解析项目/权限分级、拿到按仓库的锁后，**派生一个后台
  worker 并在数秒内返回**，所以网关调用绝不会被阻塞；分离出去的 worker 跑完任务后**自己**
  把结果推回聊天。
- **手机端意图快捷词**：`看`/`查`/`分析`/`总结` → 只读（tier 1）；`改`/`修`/`实现`/`新增`
  → 可编辑（tier 2）。同时保留 `-t 1`/`-t 2` 供脚本和测试使用。
- **commit / push 是独立、需显式确认的步骤**：`run` 任务只改文件，无权提交或推送；你从
  手机上分别确认 `提交` 与 `推送`。
- **每个任务跑在独立的 `mobile/<job>` 分支**上，便于隔离与回滚。
- **worker 绝不静默失败**：成功、失败、超时、异常——每一种结局都恰好推回一条消息。

### 01 · tier 2 权限收紧（node 命令窄化）
- tier 2 的 `Bash(node:*)` 收窄为 `Bash(node --test:*)`，杜绝任意 `node -e` 执行。
- 权限分级是**白名单（默认拒绝）而非黑名单**，`git commit/push`、`rm`、`sudo`、`curl`、
  `ssh` 等均被隐式拒绝。

### 02 · 多通道通知（Notifier 抽象）
- 抽出 `Notifier` 接口 + 多通道分发，重构出 `src/telegram.ts`，新增对接逻辑。
- 配置支持 `NOTIFY_CHANNELS`，并校验**至少配置一个通道**；含消息截断处理。

### 03 · Codex 后端（多后端抽象）
- 抽出 `src/backends/`，权限分级退化为后端无关的“意图”，由各后端自己映射到 flags/sandbox。
- `--backend claude|codex` 透传，job 元数据记录 `backend`/`startHead`。

### 04 · Hermes Agent Skill
- 提供通用的 `skills/software-development/mobile-code/SKILL.md`，一份文件可装到
  Hermes / Claude Code / Agent SDK，教编排型 agent 如何调用本 CLI。

### 02 / 06 · 飞书双向打通
- **出站**：`src/feishu.ts` 走飞书**自建应用**消息 API（`tenant_access_token` 缓存 +
  提前 5 分钟刷新 → `im/v1/messages`），结果可推到飞书。
- **入站**：经 Hermes 飞书网关（websocket 长连接，支持 @ 机器人触发、发送者白名单），
  实现从飞书发消息驱动编码任务。Telegram、飞书两端均已双向打通。
- 修复了飞书 gzip 响应导致 `Premature close` 而误判推送失败的问题。

> 验收状态：`docs/specs/` 01–04 + 06 **全部验收通过**，Telegram 与飞书双向均已实跑验证。

## 为什么这样设计

`mobile-code run` 解析项目和权限分级、拿到按仓库的锁后，**分离出一个后台 worker 并在数秒
内返回**，因此网关调用永远不会阻塞。分离出去的 worker 跑任务、并自己把结果推回聊天——所以
即使前台调用早已返回，结果依然能送达。完整设计见 [`CLAUDE.md`](CLAUDE.md) 与
[`mvp-spec.md`](docs/mvp-spec.md)。

## 快速开始

```bash
npm install
npm run build
mkdir -p ~/.local/bin
ln -sf "$PWD/dist/mobile-code.js" ~/.local/bin/mobile-code   # 放到 `claude` 所在的目录
mobile-code --help
```

然后创建 `~/.mobile-code/config`，至少配置一个推送通道（Telegram 和/或飞书），并配好
Hermes 网关。完整步骤——包括 bot/应用创建、权限、launchd 的 PATH 注意事项——见
[`SETUP.md`](docs/SETUP.md)。

> `dist/` 是生成的、已被 git 忽略。改完 `src/` 后要重新 `npm run build`
> （`~/.local/bin` 的符号链接指向的是编译产物，而非 TypeScript 源码）。

## 命令

```bash
mobile-code ping                       # 健康检查
mobile-code <别名> "<任务>"             # 跑任务（默认 tier 2）
mobile-code -t 1 <别名> "<任务>"        # 显式指定分级（1 = 只读，2 = 可编辑）
mobile-code --backend codex <别名> "<任务>"   # 选择执行后端（claude | codex）
mobile-code commit <别名> "<msg>"      # 提交任务改动（独立、需显式确认）
mobile-code push <别名>                # 推送任务分支（独立、需显式确认）
mobile-code log [job]                  # 打印某次 job 的日志（不传则取最新）
mobile-code projects                   # 列出项目别名
mobile-code register <别名> <路径>      # 新增项目别名
```

### 意图快捷词（日常手机使用）

比数字分级更顺手——这才是你在手机上真正会打的：

| 快捷词 | 同义词 | 分级 | 能力 |
|--------|--------|------|------|
| `看` | `查` `读` `分析` `总结` / `read` `ask` `plan` | 1 | 只读 |
| `改` | `修` `做` `实现` `新增` / `edit` `work` `fix` | 2 | 可编辑，**不能**提交/推送 |

```text
mobile-code 看 test 找出入口文件并总结
mobile-code 改 test 修复 sum 的 bug，跑 npm test
mobile-code 提交 test "fix: 修复 sum 计算错误"
mobile-code 推送 test
```

## 安全模型

- **权限分级是白名单（默认拒绝）而非黑名单。** tier 2 传入显式的 `--allowedTools`
  列表，且*不*允许裸 `Bash`，因此 `git commit/push`、`rm`、`sudo`、`curl`、`ssh`
  被隐式拒绝。这是一道护栏，不是沙箱。
- **commit 与 push 是独立、需显式确认的步骤。** `run` 任务只改文件，agent 无权提交或
  推送，你从手机上逐一确认。
- **每个任务跑在自己的 `mobile/<job>` 分支**上，便于隔离与轻松回滚。
- **worker 绝不静默失败**——成功、失败、超时、异常每种结局都会推回恰好一条消息。

## 项目结构

| 路径 | 说明 |
|------|------|
| `src/cli.ts` | commander 入口：run / commit / push / log / register / projects |
| `src/backends/` | 执行后端（`claude.ts`、`codex.ts`）+ 分级→flags 映射 |
| `src/worker.ts` | 分离出去的后台 worker |
| `src/notify.ts` `src/telegram.ts` `src/feishu.ts` | 多通道结果推送 |
| `src/tiers.ts` `src/jobs.ts` `src/lock.ts` `src/config.ts` | 分级、job 元数据、锁、配置 |
| `skills/.../mobile-code/SKILL.md` | 给编排型 agent 用的通用 Agent Skill 契约 |
| `docs/specs/` | 功能需求文档与验收清单 |

运行时状态存在仓库之外的 `~/.mobile-code/`（`config`、`projects.json`、`logs/`、
`jobs/`、`locks/`）。

## 文档

- [`SETUP.md`](docs/SETUP.md) — 安装、配置、Hermes/Telegram/飞书 设置
- [`CLAUDE.md`](CLAUDE.md) — 架构、约定与安全模型详解
- [`mvp-spec.md`](docs/mvp-spec.md) — 权威需求与设计
- [`architecture.md`](docs/architecture.md) — 架构图
- [`acceptance.md`](docs/acceptance.md) — 验证清单

## License

MIT

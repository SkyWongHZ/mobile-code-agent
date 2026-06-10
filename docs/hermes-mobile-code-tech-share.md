# 用 Hermes 搭建一个可扩展的远程 AI 编程入口

最近我做了一个小项目：`mobile-code`。

它的目标很简单：人在手机上，通过 IM 发一句话，让 Mac 上的本机 AI Coding Agent 去指定仓库里读代码、改代码、跑测试，最后把结果主动推回手机。

当前 MVP 的链路是：

```text
手机 Telegram
  -> Hermes Gateway
  -> mobile-code CLI
  -> detached worker
  -> Claude Code
  -> 本地 Git 仓库
  -> Telegram 主动推送结果
```

但这个项目真正想验证的不是“Telegram 调 Claude”这么一条固定链路，而是一个更通用的远程编程架构：

> Hermes / OpenClaw 解决“消息从哪里来、怎么路由”；Claude Code / Codex 解决“代码怎么改”；`mobile-code` 解决“远程任务如何安全、可追踪、可回滚地落到本机仓库”。

这篇文章会讲清楚三个问题：

- Hermes Agent 在这里到底扮演什么角色？
- `mobile-code` 为什么不是一个简单脚本，而是任务编排层？
- 后续如果 IM 从 Telegram 换成飞书，或者 AI Coding Agent 从 Claude Code 换成 Codex，架构怎么扩展？

## 背景：我不是想在手机上写代码

我平时已经习惯在 Mac 上用 Claude Code / Codex 操作本地仓库。

本机环境有几个优势：

- 仓库已经 clone 在本地。
- Claude Code / Codex 已经登录。
- 项目里的 `CLAUDE.md`、本地依赖、测试命令都在。
- 很多调试脚本、环境变量、私有工具只在本机可用。

所以我并不想把完整开发环境搬到手机上，也不想让手机承担 IDE 的角色。手机真正适合做的是：

- 发起任务。
- 看摘要结果。
- 在关键节点确认，比如 commit / push。

典型指令类似这样：

```text
执行 mobile-code 看 test 找出入口文件并总结
执行 mobile-code 改 test 修复 sum 的 bug,跑 npm test
执行 mobile-code 提交 test fix: 修复 sum 计算错误
执行 mobile-code 推送 test
```

实际在手机里不一定要手打这么完整的命令。更理想的体验是发自然语言，让 Hermes 按 routing 规则翻译成稳定的 CLI 调用：

```text
手机里发：帮我看看 test 项目的入口文件,顺便总结下结构
Hermes 路由成：mobile-code 看 test 找出入口文件并总结

手机里发：修一下 test 项目里 sum 的 bug,修完跑测试
Hermes 路由成：mobile-code 改 test 修复 sum 的 bug,跑 npm test
```

MVP 先选 Telegram，不是因为架构绑定 Telegram，而是因为它是 Hermes 当前容易跑通的 IM 入口之一。后面如果团队更习惯飞书，入口层可以替换，后面的任务编排逻辑不应该跟着重写。

也就是说，手机只是入口，真正干活的仍然是 Mac 本机上的 AI Coding Agent。

## Hermes Agent 不是普通 Telegram bot

一开始很容易把 Hermes 理解成“一个 Telegram bot”。但这个理解太窄了。

更准确地说，Hermes Agent 是一个长期运行的 Agent Gateway。它可以连接不同消息入口，比如 Telegram、Slack、Discord、CLI；也可以调用本机能力，比如 terminal、files、browser、tools、workflow。

社区里对 Hermes 的关注点通常不是“它能回消息”，而是这些能力：

- 长期在线。
- 能沉淀 memory / skill。
- 能把自然语言路由到本机工具。
- 能成为个人或团队的 agent control plane。

不过在这个项目里，我没有试图使用 Hermes 的全部能力。我只取它最关键的一层：

```text
Hermes = 手机消息入口 + 本机命令路由器
```

真正读代码、改代码、跑测试的不是 Hermes，而是后面的 Claude Code / Codex 这类 AI Coding Agent。

这个边界很重要。Hermes 负责“消息从哪里来、要调哪个命令”；`mobile-code` 负责“这个命令如何变成一个可追踪的 coding job”；AI Coding Agent 负责“代码怎么改”。

## 和 Claude Remote Control、Codex、OpenClaw 的区别

在远程 coding 这个问题上，其实已经有几类方案。它们不是互相替代，而是边界不同。

| 方案 | 适合场景 | 关键边界 |
|---|---|---|
| Claude Remote Control | 远程接管已有 Claude Code 会话 | 偏交互式，适合继续当前 session |
| Codex App / Codex Cloud | 官方 coding agent、本地或云端 thread、PR 工作流 | 适合官方 UI、云端并行任务、GitHub 环境 |
| Hermes / OpenClaw | 自建多渠道 Agent Gateway | 适合接 Telegram、飞书、Slack、Webhook 和私有工具链 |
| `mobile-code` | 把远程 IM 消息落成本机 coding task | 任务编排层，不替代上面的产品 |

Claude Remote Control 更像远程接管一个已经存在的 Claude Code 会话。如果刚才在电脑前做到一半，出门之后想继续操控这个 session，它很合适。

Codex App / Codex Cloud 更像官方 coding agent 工作流。Codex local thread 可以操作本机项目，Codex cloud thread 可以在隔离环境里 clone GitHub repo、跑任务、发 PR。它适合官方 UI、PR 流程和并行云任务。

Hermes / OpenClaw 更偏自建 Agent Gateway。它们解决的是“消息从哪里来、怎么路由到工具和 agent”。比如接 Telegram、飞书、Slack，或者把消息路由到不同 workflow。

而 `mobile-code` 的定位很窄：它不替代 Claude Remote Control，不替代 Codex，也不重做 Hermes。它只做一件事：

> 把远程 IM 消息稳定、安全地转成一次本机 coding task。

## 核心抽象：mobile-code 是任务编排层

我不希望把这个项目设计成“Telegram 专用脚本”，也不希望它只能调用 Claude Code。

更合理的抽象是这样：

```text
IM 入口
  -> Agent Gateway
  -> mobile-code
  -> AI Coding Agent
  -> Git Workspace
  -> 结果回推
```

![mobile-code 可扩展任务编排架构](assets/mobile-code-pluggable-architecture.png)

这张图表达的是目标架构和后续演进方向。当前 MVP 的代码还没有实现完整 adapter 抽象：入口是 Telegram，Gateway 是 Hermes，worker 里调用的 AI Coding Agent 也固定是 Claude Code。

但从设计上看，左右两边应该可以替换：

- `IM 入口` 可替换：现在是 Telegram，后面可以换成飞书、Slack、CLI。
- `Agent Gateway` 可替换：现在是 Hermes，后面可以是 OpenClaw 或自定义 Webhook。
- `AI Coding Agent` 可替换：现在是 Claude Code，后面可以接 Codex。

希望稳定不变的是中间的 `mobile-code`。它负责一次 coding task 的生命周期：

```text
alias   -> 找到目标仓库
tier    -> 决定权限档
job     -> 分配任务 id 和 metadata
lock    -> 防止同仓库并发修改
branch  -> 每个任务跑在 mobile/<job>
log     -> 保存完整执行日志
notify  -> 把 summary / diff / 测试结论推回 IM
```

这也是这个项目最核心的设计取舍：把 Hermes 的泛化能力收窄成一个稳定的 CLI 协议层。当前实现还很 MVP，比如项目 alias 仍然写在 `src/projects.ts` 里，新增项目后需要重新构建；但这个边界一旦稳定，后续再抽配置、抽 agent adapter 会更自然。

## 当前 MVP 的真实链路

抽象架构是一回事，当前 MVP 真实跑起来是另一回事。

现在这版实现里：

- IM 入口：Telegram。
- Agent Gateway：Hermes Gateway。
- 任务编排：`mobile-code`。
- AI Coding Agent：Claude Code。
- 执行方式：`claude -p`。
- 结果回推：Telegram Bot API。

![Telegram 到 Hermes 到 Claude Code 的真实链路](assets/telegram-hermes-claude-architecture.png)

完整链路如下：

```text
手机 Telegram
  -> Hermes Gateway
  -> mobile-code CLI
  -> 后台执行进程 detached worker
  -> claude -p
  -> 目标 Git 仓库
  -> Telegram 主动推送结果
```

这里的 detached worker 不是另一个 AI agent，而是 `mobile-code` 自己启动的后台 Node 子进程。它的作用是把真正耗时的任务放到后台执行，让 Hermes 不需要一直等待。

Hermes 收到消息后，只负责调用本机命令，比如：

```bash
mobile-code 改 test 修复 sum 的 bug,跑 npm test
```

`mobile-code` 前台进程不会等待 Claude Code 完整跑完。它只做几件快操作：

1. 解析项目 alias。
2. 解析权限档。
3. 创建 job。
4. 获取仓库 lock。
5. 写 job metadata。
6. 启动后台执行进程 detached worker。
7. 立刻返回“已受理 job”。

真正耗时的事情交给后台 worker：

1. 切到 `mobile/<job>` 分支。
2. 调用 `claude -p`。
3. 提示 Claude Code 按任务尝试跑测试。
4. 解析并汇总 summary、diff、测试结论。
5. 把结果主动推回 Telegram。
6. 释放仓库 lock。

源码模块也按这个边界拆开：

| 文件 | 职责 |
|---|---|
| `src/cli.ts` | 命令入口、job 创建、detached worker 启动、commit / push / log |
| `src/worker.ts` | 后台执行 Claude Code、收集摘要 / diff / 测试结论、推送结果、释放锁 |
| `src/projects.ts` | 项目 alias 到本地仓库路径 |
| `src/tiers.ts` | Tier 权限档和 `claude` 参数 |
| `src/jobs.ts` | job id 和 metadata |
| `src/lock.ts` | 每仓库互斥锁 |
| `src/telegram.ts` | Telegram 推送、截断、重试和失败兜底 |

## 为什么必须做异步两进程

这里有一个非常重要的工程问题：为什么不让 Hermes 直接同步等待 `claude -p` 跑完？

![mobile-code 异步任务模型](assets/mobile-code-async-worker-model.png)

原因有两个，而且都来自真实集成时会踩的坑。

第一，coding task 可能很久。Hermes 有 `HERMES_AGENT_TIMEOUT`，默认 600s；一个修 bug、跑测试、总结 diff 的任务，很容易超过这个时间。如果让 Hermes 一直同步等待，任务还没完成，agent turn 可能先被网关杀掉。

第二，后台进程如果持有父进程的 `stdio`，terminal 调用可能看起来一直不结束。`stdio` 就是进程的标准输入、标准输出和标准错误；背后对应的是文件描述符，也就是常说的 `fd`。Hermes 上游也有过类似问题：后台进程持有 fd 会导致 terminal 工具卡住，见 issue [#8340](https://github.com/NousResearch/hermes-agent/issues/8340)。对 IM 网关来说，这会表现成“消息发出去了，但一直没回”。

所以这里设计成两进程模型：**同步受理路径** 和 **异步执行路径**。

### 同步受理路径：Hermes 只等这一段

Hermes 调用 `mobile-code` 后，等待的是前台进程。这个前台进程只做接单动作：

```text
foreground process:
  创建 job
  获取 repo lock
  写 jobs/<job>.json
  spawn detached worker
  秒回“已受理”
```

这一步通常几秒内结束。Hermes 拿到“已受理 job#123”之后，就可以把这句话回给手机，不需要等 Claude Code 跑完。

### 异步执行路径：后台 worker 继续跑

前台进程接单后会启动一个 detached worker。它是后台执行进程，不是新的 AI agent。这个 worker 和前台进程脱钩，所以前台进程退出后，它仍然可以继续执行任务。

```text
detached worker:
  切 mobile/<job> 分支
  执行 claude -p
  收集 summary / diff / 测试结论
  推送 IM
  释放 repo lock
```

关键点是：前台进程启动 worker 时，把所有 `stdio` 都重定向到日志文件，然后调用 `.unref()`。`unref()` 可以理解成让父进程不再“记挂”这个子进程，父进程可以正常退出；worker 继续在后台跑，输出写进日志文件。这样 worker 不会占住 Hermes 的 terminal 调用。

```ts
spawn(process.execPath, [__filename, "__worker", "..."], {
  detached: true,
  stdio: ["ignore", logFd, logFd],
}).unref();
```

这样 Hermes 只需要等前台进程秒回。真实任务跑多久，都由后台 worker 自己负责。

这也是为什么结果不靠 Hermes 同步返回，而是由 worker 主动推送回 IM。

worker 跑完后，手机上收到的不是完整日志，而是一条摘要通知。大概长这样：

```text
✅ test · claude · 档2 · 38s
─ 改了什么:修复 sum(a,b) 把 b 错减的问题
─ diff:1 file changed, 1 insertion(+), 1 deletion(-) @ mobile/123
─ 测试:npm test 通过
日志:mobile-code log 123
```

完整 stdout / stderr 仍然保存在本机：

```text
~/.mobile-code/logs/<job>.log
```

## 安全模型：这是 guardrail，不是 sandbox

把手机接到本机命令是一件危险的事。这个项目的安全设计不是“给手机开一个无限制 shell”，而是把远程 coding task 收窄到几个明确边界里。

当前有两个权限档：

| 档位 | 手机话术 | 能力 |
|---|---|---|
| Tier 1 | `看` / `查` / `读` / `分析` / `总结` | 只读 |
| Tier 2 | `改` / `修` / `做` / `实现` / `新增` | 可编辑，但不能 commit / push |

这里用的是 allowlist，而不是 denylist。allowlist 的意思是只允许明确列出的工具和命令模式，没列出来的默认不能用。

Tier 2 可以编辑文件，但 allowlist 没有直接放行这些命令：

- `git commit`
- `git push`
- `rm`
- `sudo`
- `curl`
- `ssh`

不过这不是强沙箱。当前为了兼容 Node 项目的测试和脚本，Tier 2 里放行了 `Bash(node:*)`。这属于 guardrail 下的已知权衡：日常能挡住直接的 `git commit` / `git push` / `curl` / `ssh` 调用，但安全边界不能等同于容器或沙箱。后续如果要收紧，可以把 `node:*` 缩到 `node --test` 这类更小范围。

提交和推送必须由人单独确认。

提交：

```bash
mobile-code 提交 test fix: 修复 sum 计算错误
```

推送：

```bash
mobile-code 推送 test
```

另外，每个任务都会跑在独立分支：

```text
mobile/<job>
```

这样可以做到：

- 不直接污染原始分支。
- 方便回滚。
- 方便查看 diff。
- 后续可以接 PR 流程。

入口层也要收紧。Hermes Gateway 必须限制允许的 Telegram user id，例如配置 `TELEGRAM_ALLOWED_USERS=<your id>`，只允许自己的账号触发命令。`~/.mobile-code/config` 里有 bot token 和 chat id，权限需要设成 `600`。不要把 Hermes Gateway 暴露成任何人都能调用本机 terminal 的入口。

但也要诚实说明：这套机制是 guardrail，不是真正的安全沙箱。如果要进一步提高隔离边界，后续可以考虑容器、Codex sandbox 或专门的受限执行环境。

## 后续扩展一：IM 从 Telegram 换成飞书

如果后面入口从 Telegram 换成飞书，`mobile-code` 不需要重写。

需要变化的是外层：

- 飞书 bot / webhook。
- Gateway 的路由规则。
- 结果通知 adapter。

稳定命令仍然可以是：

```bash
mobile-code 改 app 修复登录页 bug,跑测试
```

也就是说，入口从哪里来，不应该影响 `mobile-code` 的任务生命周期。

从架构上看，Telegram 和飞书都只是 `IM 入口` 的不同实现：

```text
Telegram / 飞书 / Slack / CLI
  -> Agent Gateway
  -> mobile-code
```

只要 Gateway 最终能调用同一个 CLI contract，后面的 job、lock、branch、log、notify 都可以复用。

## 后续扩展二：AI Coding Agent 从 Claude Code 换成 Codex

当前 worker 调的是 Claude Code：

```bash
claude -p --output-format json ...
```

后续如果要接 Codex，可以加一个 Codex adapter。这个 adapter 当前还没有实现，下面只是演进方向：

```bash
codex exec ...
```

到那时可以设计成命令级选择：

```bash
mobile-code --agent claude 改 app 修复登录页 bug
mobile-code --agent codex 改 app 修复登录页 bug
```

也可以做成项目级默认配置：

```ts
app: {
  repo: "/path/to/app",
  agent: "codex",
}
```

无论后面接 Claude Code 还是 Codex，`mobile-code` 的核心逻辑都不应该变化：

- job id 仍然要分配。
- 仓库 lock 仍然要拿。
- `mobile/<job>` 分支仍然要建。
- 日志仍然要保存。
- summary / diff / 测试结论仍然要回推。

变化的只是“如何调用 AI Coding Agent”这一层。

## 前置条件：先准备 Hermes Gateway

这篇文章重点不是 Hermes 的完整安装教程，但如果要跑通这条链路，需要先准备好 Hermes Gateway。

我本机采用的手动安装方式是 `pipx install hermes-agent`。相比直接 `pip install`，`pipx` 会给 Hermes 单独创建虚拟环境，只把 `hermes` 命令暴露到 `~/.local/bin`，不容易污染其他 Python 项目。

```bash
pipx install hermes-agent
```

官方文档也提供一键安装方式：

```bash
curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash
```

这里的 `curl` 是命令行下载工具，这条命令的意思是下载官方安装脚本并交给 `bash` 执行。如果是 Windows 用户，官方文档里的 WSL2 指的是 Windows Subsystem for Linux 2，也就是在 Windows 上跑 Linux 环境；Mac 用户不需要管 WSL2。

安装完成后，可以先确认命令来源和版本：

```bash
hermes --version
which hermes
```

还有一个容易踩的点：Hermes Gateway 如果通过 launchd 常驻运行，PATH 是安装时快照的。`~/.local/bin`、`node`、`claude`、`mobile-code` 都要在 PATH 里；如果 PATH 后来变了，需要重新执行：

```bash
hermes gateway install
```

在本文这个项目里，Hermes 只负责接收 IM 消息并路由到 `mobile-code`。真正的 coding task 仍然由 `mobile-code` 后台 worker 调用 AI Coding Agent 完成。

还要注意：Hermes 不会凭空知道 `mobile-code` 这个命令。需要在 Hermes 的 system prompt、skill 或 routing 说明里写清楚路由规则，例如：

```text
只读/分析类任务：调用 mobile-code 看 <alias> <task>
修改/实现类任务：调用 mobile-code 改 <alias> <task>
提交代码：调用 mobile-code 提交 <alias> <message>
推送分支：调用 mobile-code 推送 <alias>
```

否则自然语言消息可能不会稳定路由到这个 CLI。

## 如何接入一个新项目

当前项目是 TypeScript CLI，构建后通过 `~/.local/bin/mobile-code` 暴露给 Hermes 调用。

构建：

```bash
npm install
npm run build
mkdir -p ~/.local/bin
ln -sf "$PWD/dist/mobile-code.js" ~/.local/bin/mobile-code
mobile-code --help
```

注意：`dist/` 才是实际运行的文件。改完 `src/` 后需要重新：

```bash
npm run build
```

配置 Telegram 推送：

```sh
TELEGRAM_BOT_TOKEN="123456:ABC..."
TELEGRAM_CHAT_ID="<your numeric Telegram user id>"
TELEGRAM_PROXY="http://127.0.0.1:7890" # optional
WORKER_TIMEOUT="20m"
```

配置文件路径：

```text
~/.mobile-code/config
```

并且需要锁权限：

```bash
chmod 600 ~/.mobile-code/config
```

项目 alias 外置在仓库外的 `~/.mobile-code/projects.json`，真实路径不会进源码。新增项目用 `注册` 命令写配置，免改源码、免 rebuild：

```bash
mobile-code 注册 app /path/to/your/repo
mobile-code projects   # 查看已注册的 alias
```

`projects.json` 大致长这样：

```json
{
  "app": "/path/to/your/repo"
}
```

`src/projects.ts` 里只保留内置示例 `test`，运行时会和 `projects.json` 合并（用户注册的优先）。

验证可以按两阶段来。

先验证最薄链路：

```bash
mobile-code ping
mobile-code detach-probe
mobile-code echo "说一句话"
```

再验证任务能力：

```bash
mobile-code 看 test 找出入口文件并总结
mobile-code 改 test 修复 sum 的 bug,跑 npm test
mobile-code 日志
mobile-code 提交 test fix: 修复 sum
mobile-code 推送 test
```

## 什么时候用什么

最后做一个简单总结。

如果你想远程接管已有 Claude Code session，用 Claude Remote Control。

如果你想用官方 Codex 本地 / 云端 / PR 工作流，用 Codex。

如果你想做多渠道、自建 Agent Gateway，用 Hermes / OpenClaw。

如果你想把 IM 稳定接到本机 AI Coding Agent，并且希望任务可追踪、可回滚、可控，用 `mobile-code` 这种任务编排层。

这个项目的关键不是“Telegram 调 Claude”，而是把几层拆开：

```text
入口
路由
任务编排
AI Coding Agent
Git 工作区
结果回推
```

拆开之后，入口可以换，agent 可以换，中间的任务生命周期仍然稳定。

## 参考资料

- Hermes Agent: https://hermes-agent.nousresearch.com/
- Hermes Agent 安装文档: https://hermes-agent.nousresearch.com/docs/zh-Hans/getting-started/installation
- Hermes Agent Tools: https://hermes-agent.nousresearch.com/docs/user-guide/features/tools/
- Claude Code Remote Control: https://code.claude.com/docs/en/remote-control
- Codex Quickstart: https://developers.openai.com/codex/quickstart
- Codex Threads: https://developers.openai.com/codex/prompting#threads
- OpenClaw docs: https://docs.openclaw.ai/
- 掘金社区文章，Hermes vs OpenClaw: https://juejin.cn/post/7628854568781545506
- 掘金社区文章，Hermes 开发实战: https://juejin.cn/post/7628842465495695412

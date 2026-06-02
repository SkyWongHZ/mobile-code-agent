# 手机遥控本机编程 — MVP 需求方案

> 日期:2026-06-02 · 状态:待评审 · 关联:`Hermes对接.md`

## 1. 背景与目标

平时坐在 Mac 前用 Claude Code / Codex 给本地仓库下指令。想换个场景:**人在手机上,用 Telegram 下发编程任务**,由跑在 Mac 上的 Hermes Gateway 接收并转发给本机的 `claude -p`,真正改代码的仍是本机 CLI(保留现有登录态、CLAUDE.md、手感)。

采用 `Hermes对接.md` 里的**模式二**:Hermes = 手机消息入口 + 任务路由器,`claude` = 真正的执行 Agent。

**链路:**
```
手机 Telegram (自然语言)
   → Hermes Gateway (Mac, 理解意图 → 调脚本)
   → mobile-code 路由脚本
   → claude -p  (在指定仓库, 带权限档, 后台跑)
   → 脚本自己把结果推回 Telegram
```

**MVP 目标:** 用一个测试仓库跑通整条链路。手机发「进 test 项目,找出入口文件只总结」→ 同步收到总结;再发「修复 sum 的 bug 跑测试」→ 秒回「已受理」,后台跑完主动推回 ✅+diff 摘要(文件被改、测试通过)。

## 2. MVP 范围

### 做什么(In scope)
- `mobile-code` CLI(**TypeScript 编写,tsup 构建成单文件**):把「项目别名 + 任务」翻译成对应仓库里的 `claude -p` 调用
- **统一异步后台 + 主动推送(做法 A)**:所有任务都后台跑,跑完用 Telegram Bot API 推结果(见 4.6)。**无同步/异步之分,Hermes 不需要判断模式**
- 子命令:跑任务 + 确认提交 + 推送 + 查日志
- 两档权限(**白名单/默认拒绝**):档1 只读、档2 可改不可提交(默认)
- **安全/隔离基线**:仓库锁(不并发改坏)、工作分支 `mobile/<job>`(隔离易回滚)、worker 保证推送+超时(不丢结果)、结构化摘要提取
- 一个项目别名:`test`
- 测试仓库 `mobile-code-test`(含故意小 bug + 测试)
- `SETUP.md`:Hermes 安装 / Telegram / launchd / 手机话术(只能手动做的部分)

### 不做(留迭代二,Out of scope)
- `mobile-code status` 任务列表面板、多并发 job 管理(MVP 只保证单任务跑完能推回 + 能查单个 job 日志)
- 档3(可提交)、codex 引擎切换
- 多项目别名、任务模板库、飞书入口

> 为什么 MVP 就要异步:Hermes 有 `HERMES_AGENT_TIMEOUT` 默认 600s 硬超时,且终端后台进程有挂死 bug([#8340](https://github.com/NousResearch/hermes-agent/issues/8340))。做法 A 用「立刻 detach + 脚本自推」彻底绕开这两个坑,改代码任务不会因超时丢结果。

### 2.1 实施顺序:先验证集成假设,再加厚(Phase 0 → Phase 1)

⚠️ **不要一次性把全部功能做完再测。** 整条链路的最大未知不在已写细的安全层,而在**没验证过的集成假设**。先用最薄的端到端打通,验证下面 3 个假设成立,再叠锁/分支/异步/超时。

**Phase 0 — Walking Skeleton(最薄端到端,目标:链路活着):**
1. `mobile-code ping` → 只回一句固定话(验证 Hermes 能调到脚本 + launchd PATH 含 `~/.local/bin`)
2. `mobile-code echo "<task>"` → **同步**直接 `claude -p "<task>"` 把 stdout 原样返回(暂不推送、不开分支、不加锁)
3. `mobile-code detach-probe` → detached 子进程写 probe 日志,父进程秒回(专门验证 #8340 fd 挂死风险)
4. 用 Telegram 实跑,确认打通:**手机 → Hermes 理解并调脚本 → claude 执行 → 结果回到聊天**

**Phase 0 必须验证的 3 个假设(任何一个不成立,后面都白做):**
- **H1 路由**:Hermes 真能把自然语言正确解析并调到 `mobile-code …`(不行就得改用更显式的话术/别名约定)
- **H2 detach 不挂**:脚本 detach 后 Hermes 终端调用秒回(验证规避 #8340 的写法有效)
- **H3 claude 在 launchd/detach 下能跑**:env/HOME/PATH/keychain 正常、**鉴权不失败、`-p` 非交互不卡 prompt**(这是"终端好好的、上 launchd 就崩"的经典坑,§4.2 的白名单外权限请求必须是"拒绝/跳过"而非"阻塞等输入")

**Phase 1 — 加厚(Phase 0 通过后):** 异步 detach + 主动推送(做法 A)、仓库锁、工作分支、worker 超时与保证推送、结构化摘要、commit/push、log。即本文 §4 全部内容。

## 3. 交互模型

**自然语言路由**:Hermes 理解「进 app 项目修复登录 bug 跑测试」并自行调 `mobile-code test "..."`。
为让 Hermes 稳定正确调用,脚本入口要简单、参数稳定、别名清晰。
(MVP 也支持手机直接发显式命令 `mobile-code test "..."`,作为兜底。)

## 4. 组件设计

### 4.0 技术栈与项目结构

**语言/构建:** TypeScript → `tsup`(esbuild)打包成**单文件带 shebang 的可执行 JS**,输出 `dist/mobile-code.js`。
**Node:** v20.18(已装);ESM。

**依赖(npm):**
- 运行时:`commander`(子命令/参数解析)、`execa`(调 `claude`/`git`,比内置 child_process 好用)、`grammy`(Telegram Bot API,TS 原生,推送用 `bot.api.sendMessage`)
- 开发:`typescript`、`@types/node`、`tsup`、`tsx`(`npm run dev` 直接跑 TS)

**项目结构:**
```
mobile-code-agent/
├─ package.json          # bin: { "mobile-code": "dist/mobile-code.js" }; scripts: build/dev
├─ tsconfig.json
├─ src/
│  ├─ cli.ts             # commander 入口:run / commit / push / log / __worker
│  ├─ projects.ts        # 别名→仓库路径映射(MVP 只 test)
│  ├─ tiers.ts           # 权限档→claude 参数(白名单)
│  ├─ worker.ts          # __worker:开分支、跑 claude、收集结果、保证推 Telegram
│  ├─ lock.ts            # 每仓库锁(防并发改坏工作区)
│  ├─ jobs.ts            # 原子 job id + job metadata
│  ├─ telegram.ts        # grammy 封装 sendMessage(+4096 截断 + 重试)
│  ├─ config.ts          # 读 ~/.mobile-code/config(token/chat id)
│  └─ paths.ts           # ~/.mobile-code 运行时路径
└─ dist/mobile-code.js   # 构建产物(可执行)
```

**源码 / 入口分离:**
- 源码 TS 在 `src/`;构建产物 `dist/mobile-code.js`(`chmod +x`,首行 `#!/usr/bin/env node`)
- 入口:`~/.local/bin/mobile-code` → 软链接到 `dist/mobile-code.js`(`~/.local/bin` 已在 `$PATH`,`claude` 同目录)
- 改源码后需 `npm run build` 才更新产物;软链不变
- ⚠️ Hermes launchd `install` 时快照 PATH,需确保含 `~/.local/bin`,否则别名用绝对路径或装完重跑 `hermes gateway install`(写进 SETUP.md)

### 4.1 命令

**用法:**
```
mobile-code [-t 1|2] <项目别名> "<任务>"   # 默认 -t 2,后台跑,跑完推 Telegram
mobile-code commit <项目别名> "<msg>"      # 第一步:确认后提交(只 commit)
mobile-code push   <项目别名>              # 第二步:确认后推送当前分支
mobile-code log <job#>                     # 查某个后台任务的完整日志
```
> **提交与推送分两步、各自显式确认**(一步步来):看完 diff → 「确认提交」→ `commit`;再 → 「推送」→ `push`。两步都由你手机发话触发,Agent 在跑任务时无权自动 commit/push(档2 白名单未放行这些命令)。
> **统一异步,无模式判断**:每个任务都后台跑 + 跑完推送。Hermes 永远只调 `mobile-code <项目> "<任务>"`。

**run 流程:**
1. commander 解析 `-t`(默认 2)、项目别名、任务文本
2. 别名 → 仓库路径(`projects.ts` 查表;未知别名报错非零退出),校验目录存在
3. **抢仓库锁(#2)**:`~/.mobile-code/locks/<repo>.lock`(存当前 job# + pid)。已被占用 → 不启动,秒回「该仓库 job#x 正在跑,稍后再试」并退出。锁内含 pid,进程已死则视为陈旧锁可抢
4. 原子生成 `job#`(短自增 id,见 4.7),日志路径 `~/.mobile-code/logs/<job>.log`,元数据路径 `~/.mobile-code/jobs/<job>.json`
5. **立刻 detach**:`spawn(process.execPath, [__filename, "__worker", job, tier, repo, task], { detached: true, stdio: ["ignore", logFd, logFd] }).unref()`
   - ⚠️ stdio 全部指向文件/`ignore` + `unref()`,不占 fd、不挂父进程,规避 #8340 终端挂死
6. 主进程**秒回** stdout:`已受理 job#<id>,跑完推 Telegram。查日志:mobile-code log <id>`(Hermes 把这句贴回聊天,远低于 600s 超时)

**`__worker` 隐藏子命令(后台真正干活,`worker.ts`):**
> 整个 worker 包在 **try/catch/finally** 里:无论成功、失败、抛错、超时,**finally 都保证发一条 Telegram**(#3)——这是异步最关键的不丢结果保证。
1. 记录起始 `branch` + `HEAD commit`;**开工作分支 `mobile/<job>`(#6)** 再改(`git -C <repo> switch -c mobile/<job>`),改动天然隔离、易回滚/审阅。起始信息写进 log 头
2. `execa` 在 `<repo>`(`cwd: repo`)跑 `claude -p`,按档位拼参数(见 4.2)+ `--output-format json`(#4),任务文本追加模板(见 4.3)。**worker 级超时**:超过 `WORKER_TIMEOUT`(默认 20min)`execa` kill 子进程并标记超时(#3)
3. 收集结果:从 claude json 的 `result` 取摘要(#4)、`git diff --stat`、测试输出(从 log 提取)、退出码、耗时、本任务改动的文件清单(`git diff --name-only`)
4. grammy `sendMessage` 推**四段式**通知(见 4.6);失败重试(见 4.6)
5. finally:释放仓库锁

**commit 流程:** 先 `git -C <repo> status` 回显让你看清将提交什么;再 `git -C <repo> add -A`(MVP 测试仓库够用,迭代二可改为只 add 本任务改动文件,见 #5 备注)+ `git commit -m "<msg>"`,回显 commit 结果(短 hash + 文件数 + 当前分支 `mobile/<job>`);**不 push**。

**push 流程:** `git -C <repo> push`(推当前分支到其 upstream;无 upstream 则 `--set-upstream origin <当前分支>`),回显远端结果。**独立子命令、需你单独发话确认**,与 commit 解耦——便于「先提交看一眼,再决定推不推」。

**健壮性:** commander 校验子命令/参数;别名、目录、空任务校验;缺 `~/.mobile-code/config` 时报错提示先配 token。

### 4.2 权限档 → claude 参数(白名单,默认拒绝 #1)

两档都用 **allowlist(只放行列出的工具,其余一律拒绝)**,而不是放开整个 `Bash` 再黑名单几个——deny-by-default 比 deny-list 安全一个量级,且不怕 `bash -c "git push"` 这类绕过。

| 档 | 语义 | claude 参数 |
|---|---|---|
| 1 | 只读 | `--permission-mode plan` `--allowedTools "Read Grep Glob Bash(ls:*) Bash(cat:*) Bash(rg:*) Bash(git status:*) Bash(git diff:*) Bash(git log:*) Bash(npm test:*) Bash(pnpm test:*)"` |
| 2 (默认) | 可改不可提交 | `--permission-mode acceptEdits` `--allowedTools "Read Edit Write Grep Glob Bash(npm test:*) Bash(npm run test:*) Bash(npm run build:*) Bash(pnpm test:*) Bash(node:*) Bash(git status:*) Bash(git diff:*) Bash(git log:*) Bash(ls:*) Bash(cat:*) Bash(rg:*) Bash(mkdir:*) Bash(mv:*)"`(**不放行裸 `Bash`** 和泛化 `npm run:*`,因此 `git commit/push`、`rm`、`sudo`、`curl`、`ssh` 等自动被拒) |

> ⚠️ **诚实声明:这是 guardrail,不是 sandbox。** claude 的工具白名单能挡住绝大多数误操作,但不是真正的安全隔离边界(模型理论上仍可能用放行命令做意外的事)。要真隔离需上容器或 codex `--sandbox`——留迭代二。当前靠「白名单 + 仓库锁 + 工作分支 + 推送需确认 + Hermes 用户白名单」多层兜底。
> 提交只能走 `mobile-code commit`(你「确认提交」时 Hermes 调它)。多值空格分隔,脚本内用数组传参。

### 4.3 任务模板(追加到档≥2 的任务文本后)

```
要求:
1. 先快速读项目结构再动手
2. 修改前用一句话说明计划
3. 修改代码
4. 跑必要测试
5. 最后另起一行,用恰好一行输出:SUMMARY: <一句话说明改了什么>
```
档1 只读不追加此模板,改追加「只阅读和总结,不要修改任何文件,最后一行输出 SUMMARY: <结论>」。

> **可靠提取摘要(#4):** worker 优先解析 `--output-format json` 的 `result` 字段;同时让 claude 末行输出 `SUMMARY:` 定界,作为兜底/二选一。两者都拿不到时,通知里的「改了什么」回退为 `git diff --stat` 首行。

### 4.4 测试仓库 `~/Documents/project/mobile-code-test`

`git init` 的最小仓库,专用于验证、不碰真实代码:
- `package.json`:`"test": "node --test"`(用 node 内置 `node:test`,零依赖)
- `index.js`:含**明显小 bug**的函数,如 `sum(a,b){ return a - b }`
- `index.test.js`:对 `sum` 的断言(当前会挂)
- `CLAUDE.md`:一句话项目说明 + 「改完跑 `npm test`」约定

### 4.5 `SETUP.md`(手动操作部分)

- **构建 mobile-code:** 在项目目录 `npm install && npm run build`;`ln -sf "$PWD/dist/mobile-code.js" ~/.local/bin/mobile-code`;`mobile-code --help` 验证
- **安装 Hermes:** `pipx install hermes-agent`(npm 备选 `npm i -g hermes-agent`);`hermes --help` 验证
- **Telegram:** `@BotFather` 建 bot 拿 token;`@userinfobot` 拿你的数字 user id(= 私聊 chat id)
- **配置 Hermes:** `hermes gateway setup` 填 token;白名单 `TELEGRAM_ALLOWED_USERS=<你的id>`(**必设**,否则带终端能力的 bot 谁都能用)
- **配置推送:** 写 `~/.mobile-code/config`(token + chat id,`chmod 600`),供脚本异步推送用(见 4.6)
- **后台运行(launchd):** `hermes gateway install` → `start` → `status`;日志 `tail -f ~/.hermes/logs/gateway.log`;装新工具后重跑 `install` 刷新 PATH
- **前置:** Mac 在线不休眠;`claude` 已登录
- **手机话术范例:**
  - 「进 test 项目,找出入口文件,只总结不要改代码」
  - 「执行 mobile-code test "修复 sum 的 bug,跑 npm test,把 diff 发我"」
  - 「确认提交,msg: fix: 修复 sum 计算错误」(→ `commit`)
  - 「推送 test」(→ `push`,提交之后再单独发)
- **如何加新项目别名:** 编辑 `src/projects.ts` 加一行映射,`npm run build`

### 4.6 异步通知(做法 A)

**配置文件 `~/.mobile-code/config`**(dotenv 风格文本,由 TypeScript 直接解析,权限 600):
```sh
TELEGRAM_BOT_TOKEN="123456:ABC..."   # 复用 Hermes 那个 bot 的 token
TELEGRAM_CHAT_ID="<你的数字 user id>"  # 与 bot 私聊时 chat id = user id
WORKER_TIMEOUT="20m"                  # 可选,worker 级超时,默认 20min
```
> token 已经存在这台 Mac 上(Hermes 也用它),不构成新增敏感面;`@userinfobot` 拿 user id。

**推送实现:** `src/telegram.ts` 用 grammy
```ts
import { Bot } from "grammy";
const bot = new Bot(TELEGRAM_BOT_TOKEN);
await bot.api.sendMessage(TELEGRAM_CHAT_ID, text);  // text 已截断到 4096 内
```
grammy 处理转义,无需手拼 JSON。

**保证送达(#3):** `sendMessage` 包**重试 3 次(指数退避)**;仍失败则把「推送失败 + 完整正文」写进 job log 末尾,便于事后 `mobile-code log <job#>` 看到。worker 的 `finally` 保证**任何结局(成功/失败/超时/异常)都至少尝试推一条**,绝不静默。

**四段式正文模板:**
```
✅ test · claude · 档2 · 2m13s          ← ❌/⏱️(超时) 时附最后 30 行
─ 改了什么:<SUMMARY 或 json.result>
─ diff:3 files, +42 -7  @ mobile/<job>  ← git diff --stat 末行 + 工作分支
─ 测试:npm test 通过 (12 passed)        ← 无测试则写「未跑测试」
日志:mobile-code log <job#>
```

**长度处理:** Telegram 单条上限 4096 字符;正文只放摘要+stat+测试结论,完整日志不入正文,留 `mobile-code log <job#>` 兜底。

### 4.7 并发、隔离与 job id

- **仓库锁(#2):** `~/.mobile-code/locks/<repo>.lock`。run 启动时抢锁,worker `finally` 释放;锁含 pid,陈旧锁(进程已死)可抢。同一仓库同时只跑一个任务,杜绝并发改坏工作区。不同仓库互不影响。
- **工作分支(#6):** 每个 run 任务在 `mobile/<job>` 分支上改,起始 `branch`+`HEAD` 记入 log。好处:改动隔离、`git switch -` 一键回原分支、不满意删分支即可、后续可直接基于它发 PR。
- **提交范围(#5):** MVP commit 用 `git add -A`(测试仓库干净够用),但**先 `git status` 回显**让你看清范围。迭代二改为 worker 记录 `git diff --name-only` 的本任务文件清单,commit 时只 add 这些,避免误纳预存改动。
- **job id(#4.7):** 短自增 id,通过 `~/.mobile-code/job-counter` 原子生成,方便手机端 `mobile-code log <id>` 打字;每个 job 另写 `~/.mobile-code/jobs/<job>.json`;`mobile-code log`(不带参)= 最近一个。

## 5. 安全

**多层兜底(单层都不是绝对边界,叠起来才稳):**
- Hermes `TELEGRAM_ALLOWED_USERS` 只放你自己的 user id(谁能下指令)
- 默认档2 **白名单(默认拒绝)**:只放行安全工具,`git commit/push`、`rm`、`sudo`、`curl`、`ssh` 等不在列即被拒(§4.2)
- **工作分支隔离**:任务改 `mobile/<job>`,不碰你当前分支,易回滚
- **仓库锁**:同仓库不并发,杜绝竞态改坏
- 未知别名报错退出,不误操作到未注册仓库
- **改 / 提交 / 推送三段解耦,各自显式确认**:任务只改文件;`commit` 需发话;`push` 再单独发话,是唯一外向操作
- ⚠️ 白名单是 guardrail 非 sandbox(§4.2),真隔离留迭代二(容器/codex sandbox)

## 6. 验证(不依赖 Hermes 也能先本机验)

> 前置:`npm install && npm run build` + 软链到 `~/.local/bin/mobile-code`;配好 `~/.mobile-code/config`。改源码后重新 `npm run build`。
> **先过 Phase 0(§2.1):** `mobile-code ping` 经 Telegram 回话 + `echo` 同步跑通 claude,验证 H1/H2/H3 成立,再做下面 Phase 1 用例。

1. `mobile-code -t 1 test "找出入口文件并总结,不要改代码"` → 秒回「已受理」;跑完 Telegram 收到只读总结;`git -C mobile-code-test status` 干净
2. `mobile-code test "修复 sum 的 bug,跑 npm test"` → 秒回「已受理 job#…」;约半分钟后 Telegram 收到 ✅ 四段式通知;`mobile-code-test` 文件被改、`npm test` 通过
3. 任务跑完后,`mobile-code-test` 处于 `mobile/<job>` 分支(`git branch` 验证),原分支无改动
4. `mobile-code log <job#>` / `mobile-code log`(不带参=最近一个)→ 打印该任务完整日志
5. 任务里诱导 `git commit/git push` → 白名单未放行,被拒(看 log)
6. **并发锁:** 一个 run 未结束时再发 run 到同仓库 → 秒回「job#x 正在跑」并拒绝
7. **保证推送:** 临时把 token 改错制造推送失败 → log 末尾出现「推送失败 + 完整正文」,不静默
8. `mobile-code commit test "fix: 修复 sum"` → 先回显 status,再成功提交(在 `mobile/<job>` 上),无 push
9. `mobile-code push test` → 推送当前分支到远端(需 `mobile-code-test` 已配 remote);无 remote 时给清晰报错
10. `mobile-code foo "x"` → 报 `Unknown project` 且非零退出
11. 故意制造长任务(>1min)→ 验证不被 Hermes 600s 超时影响(因已 detach);超 `WORKER_TIMEOUT` → 收到 ⏱️ 超时通知
12. **链路验证(手动):** Telegram 发范例 → gateway 调脚本 → 秒回受理 → 跑完推回手机

## 7. 迭代二(规划,不在 MVP)

- `mobile-code status` 任务列表面板、同仓库多任务排队(MVP 是直接拒绝)
- commit 只 add 本任务改动文件(`git diff --name-only`,#5);自动基于 `mobile/<job>` 发 PR
- **真隔离**:容器 / codex `--sandbox`(把 guardrail 升级成 sandbox)
- 档3(可提交)、codex 引擎(`-e codex` → `codex exec --cd`)
- 多项目别名、任务模板库、飞书入口

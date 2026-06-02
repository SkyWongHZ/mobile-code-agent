# 实施方案 — 手机遥控本机编程

> 三件套:`mvp-spec.md`(需求)→ 本文(实施:怎么做)→ `acceptance.md`(验收:怎么验)。
> 原则:**Phase 0 验证 3 个集成假设成立后,才做 Phase 1。** 别一次性全做。
> 每阶段做完,按 `acceptance.md` 对应小节逐条勾验。

---

## Phase 0 — Walking Skeleton(目标:链路活着)

最薄端到端:`ping` 回一句话 + `echo` 同步跑 claude + `detach-probe` 验证 detached stdio。**不**推送、不锁、不分支。

### 步骤
1. **项目骨架**
   - `npm init -y`;装 `commander execa`;dev 装 `typescript @types/node tsup tsx`
   - `tsconfig.json`(ESM、`module: NodeNext`、`strict`);`package.json` 加 `bin: { "mobile-code": "dist/mobile-code.js" }`
   - **`tsup.config.ts`**:`format: "esm"`、`banner: { js: "#!/usr/bin/env node" }`(注入 shebang;**不要**用 CLI `--banner`,不可靠)
   - **`build` 脚本**:`tsup && chmod +x dist/mobile-code.js`(⚠️ tsup 产物默认无执行权限,漏了 `chmod` 软链会 permission denied)
   - `src/cli.ts`:commander 注册 `ping`、`echo <task>`
2. **`ping` 命令** → 输出 `mobile-code ok · v<版本> · <时间戳>`(版本读 `package.json`)
3. **`echo <task>` 命令** → `execa("claude", ["-p", task], { cwd: 测试仓库路径 })`,stdout 原样打印(同步)。Phase 0 先固定 cwd 到 `mobile-code-test`,不引入别名解析
4. **`detach-probe` 命令** → detached 子进程短暂 sleep 后写 `~/.mobile-code/logs/detach-probe-*.log`,父进程必须秒回,用于提前验证 #8340 规避方式
5. **构建 + 软链**:`npm run build` → `ln -sf "$PWD/dist/mobile-code.js" ~/.local/bin/mobile-code`;`mobile-code --help` 验证可执行
6. **本机先验**(隔离变量):终端直接 `mobile-code ping`、`mobile-code detach-probe`、`mobile-code echo "说一句话"` 跑通(此步与 Hermes 无关,先排除脚本/claude 自身问题)
7. **告知 Hermes**(H1 前置,**必做**):给 Hermes 一段使用说明(system prompt / skill / 指令文件),写清「跑编程任务就调 `mobile-code <别名> "<任务>"`;别名:test=测试仓库」。自然语言路由不会凭空成立,Hermes 得先知道这命令和别名
8. **接 Telegram**:装好 Hermes Gateway(见 mvp-spec §4.5),手机发「执行 mobile-code ping」「让 test 项目说句话」

### ✅ 完成判定
→ 见 **`acceptance.md` 的 Phase 0 验收(P0-1 ~ P0-5)**,全绿才进 Phase 1。任一项不过 → 先解决,常见坑见文末。

---

## Phase 1 — 加厚(Phase 0 全绿后)

按依赖顺序叠,每步跑一下别攒着。

### 步骤
1. **模块拆分**:`projects.ts`(别名→路径)、`tiers.ts`(白名单参数 §4.2)、`config.ts`(读 `~/.mobile-code/config`)
2. **测试仓库** `~/Documents/project/mobile-code-test`:`git init` + `index.js`(含 bug `sum=a-b`)+ `index.test.js` + `package.json`(`test: node --test`)+ `CLAUDE.md`
3. **异步 + 推送**(做法 A 核心):`run` 原子生成 job#(`~/.mobile-code/job-counter`)并写 `jobs/<job>.json` → `spawn(detached, stdio 全重定向).unref()` 秒回 →  `__worker` 跑 claude → `telegram.ts`(grammy)推四段式。**先把这条异步链单独跑通**
4. **不丢结果**:worker `try/catch/finally` 保证推送 + `sendMessage` 重试3次 + `WORKER_TIMEOUT` 超时
5. **结构化摘要**:`--output-format json` 取 `result` + 末行 `SUMMARY:` 兜底
6. **权限档收紧**:档2 不允许泛化 `Bash(npm run:*)`,只允许 `npm test`、`npm run test:*`、`npm run build`
7. **隔离层**:仓库锁 `lock.ts`(§4.7)+ 工作分支 `mobile/<job>`
8. **提交链**:`commit`(先 status 再 add -A commit,不 push)、`push`(单独确认)
9. **log**:`log <job#>` / `log`(最近一个)
10. **调用审计**(便宜高价值):每次调用把 argv 追加 `~/.mobile-code/logs/invocations.log`

### ✅ 完成判定
→ 见 **`acceptance.md` 的 Phase 1 验收(P1-1 ~ P1-12)**。

---

## 踩坑预案

| 坑 | 现象 | 对策 |
|---|---|---|
| 软链不可执行 | `mobile-code` 报 permission denied | `build` 脚本里 `chmod +x dist/mobile-code.js` |
| Hermes 不知道命令 | 自然语言下发后 Hermes 不调脚本/调错(H1 不过) | 先给 Hermes 写使用说明(命令+别名),见 Phase 0 步骤6 |
| launchd PATH | Hermes 调不到 `mobile-code`/`claude` | 别名用绝对路径;装完工具重跑 `hermes gateway install` 刷新 PATH |
| claude 鉴权(H3) | `echo` 在终端好用、经 Hermes 崩 | 确认 detach 子进程 env/HOME/keychain;必要时 worker 里显式带 PATH/HOME |
| `-p` 卡 prompt | worker 跑到超时无输出 | 白名单外权限须「拒绝/跳过」而非阻塞;确认 `--permission-mode` 行为 |
| #8340 detach 挂死 | Hermes 终端调用不返回 | spawn `stdio:["ignore",logFd,logFd]` + `.unref()`,绝不留 fd 给父进程 |
| 陈旧锁 | 进程被 kill 后仓库锁不释放 | 锁含 pid,检测进程已死则可抢 |

---

## 不在本轮(迭代二)
`status` 面板、同仓库排队、commit 只 add 本任务文件、自动 PR、真沙箱隔离、档3、codex、多别名、飞书。

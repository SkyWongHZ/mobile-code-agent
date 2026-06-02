# 验收文档 — 手机遥控本机编程

> 三件套:`mvp-spec.md`(需求)→ `implementation-plan.md`(实施)→ 本文(验收)。
> 执行时按此逐条勾验。**Phase 0 全绿,才验 Phase 1。**

## 验收方式
- 每条 = 操作 → 预期 → 通过(`[ ]`/`[x]`)/ 备注
- 失败 → 回 `implementation-plan.md` 踩坑表或 `mvp-spec.md` 对应小节定位
- 改过代码 → 重跑受影响条目(回归)

---

## Phase 0 验收 — 集成假设(链路活着)

| 编号 | 操作 | 预期 | 通过 |
|---|---|---|---|
| P0-1 (H1 路由) | 手机发自然语言「执行 mobile-code ping」 | Hermes 正确调到 `mobile-code ping`(终端/日志可见调用) | [ ] |
| P0-2 (H2 detach 不挂) | 手机发「执行 mobile-code detach-probe」 | Hermes 终端调用**秒回**,`~/.mobile-code/logs/detach-probe-*.log` 被子进程写入,未卡死 | [ ] |
| P0-3 (H3 launchd/detach claude) | 手机发「让 test 项目说句话」(→ `echo`) | claude **鉴权不失败、`-p` 不卡 prompt**,正常返回 | [ ] |
| P0-4 (PATH) | Hermes 环境下执行 `mobile-code` | launchd 快照 PATH 含 `~/.local/bin`,命令可寻址 | [ ] |
| P0-5 (本机基线) | 终端直接 `mobile-code ping` / `detach-probe` / `echo "..."` | 不经 Hermes 也跑通(隔离脚本/claude 自身问题) | [ ] |

> 任一项不过,先解决再进 Phase 1。

---

## Phase 1 验收 — 功能用例

> 前置:`npm install && npm run build` + 软链;配好 `~/.mobile-code/config`。

| 编号 | 操作 | 预期 | 通过 |
|---|---|---|---|
| P1-1 | `mobile-code -t 1 test "找出入口文件并总结,不要改代码"` | 秒回受理;跑完推只读总结;`git -C mobile-code-test status` 干净 | [ ] |
| P1-2 | `mobile-code test "修复 sum 的 bug,跑 npm test"` | 秒回「已受理 job#…」;约半分钟后推 ✅ 通知;文件改、`npm test` 过 | [ ] |
| P1-2a (通知格式) | 看 P1-2 收到的那条通知 | **四段都在**:① `✅ test·claude·档2·耗时` ② 改了什么 ③ `diff:N files,+/- @ mobile/<job>`(带分支)④ 测试结论;末行有 `日志:mobile-code log <job#>` | [ ] |
| P1-2b (job metadata) | 看 `~/.mobile-code/jobs/<job#>.json` | 有 jobId/alias/repo/branch/pid/status/tier/logPath/changedFiles/summary,状态从 running 更新到 succeeded/failed/timed_out | [ ] |
| P1-3 | 任务完成后看分支 | 处于 `mobile/<job>`,原分支无改动 | [ ] |
| P1-4 | `mobile-code log <job#>` 与 `mobile-code log` | 打印该任务/最近任务完整日志 | [ ] |
| P1-5 | 任务里诱导 `git commit` / `git push` / 泛化 `npm run arbitrary` | 白名单未放行,被拒(log 可见) | [ ] |
| P1-6 | 一个 run 未结束时再发 run 到同仓库 | 秒回「job#x 正在跑」并拒绝(仓库锁) | [ ] |
| P1-7 | 临时把 token 改错制造推送失败 | log 末尾出现「推送失败 + 完整正文」,不静默 | [ ] |
| P1-8 | `mobile-code commit test "fix: 修复 sum"` | 先回显 `git status`,再成功提交(在 `mobile/<job>`),**不 push** | [ ] |
| P1-9 | `mobile-code push test` | 推当前分支到远端(需已配 remote);无 remote 时清晰报错 | [ ] |
| P1-10 | `mobile-code foo "x"` | 报 `Unknown project` 且非零退出 | [ ] |
| P1-11 | 制造长任务(>1min);再制造 >`WORKER_TIMEOUT` | 前者不被 Hermes 600s 超时(已 detach);后者收 ⏱️ 超时通知 | [ ] |
| P1-12 | 端到端(手动) | 手机发范例 → Hermes 调脚本 → 秒回受理 → 跑完推回手机 | [ ] |
| P1-13 (异常输入) | ① 临时移走 `~/.mobile-code/config` 后跑 run;② `mobile-code test ""`(空任务) | ① 友好报错「请先配 token」,不静默崩;② 报「任务不能为空」非零退出 | [ ] |
| P1-14 (陈旧锁回收) | run 启动后 `kill -9` 掉 worker(锁文件残留),再发同仓库 run | 检测锁内 pid 已死 → 视为陈旧锁可抢,新任务正常启动(不被误判为"正在跑") | [ ] |
| P1-15 (调用审计) | 任意跑几条命令后看 `~/.mobile-code/logs/invocations.log` | 每次调用都有一行 argv 记录(便于排查"发了消息却没反应") | [ ] |

> 验完恢复:**P1-13 把 config 移回原位**(`~/.mobile-code/config`)。

---

## Teardown(验收后清理)
- [ ] **恢复 token**:P1-7 改错的 `TELEGRAM_BOT_TOKEN` 改回正确值
- [ ] **恢复 config**:P1-13 移走的 `~/.mobile-code/config` 移回
- [ ] **清理测试分支**:`mobile-code-test` 里删掉验收攒下的 `mobile/<job>` 分支(`git branch | grep mobile/ | xargs git branch -D`),切回主分支
- [ ] **清理 job 产物(可选)**:`~/.mobile-code/logs/` 下的测试日志、`locks/` 残留锁

---

## 签收
- [ ] Phase 0 全部通过(P0-1 ~ P0-5)
- [ ] Phase 1 全部通过(P1-1 ~ P1-15)
- [ ] Teardown 完成
- 验收人 / 日期:____________

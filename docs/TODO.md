# TODO

后续规划清单。

## 待办

> 需求/验收文档见 [`docs/specs/`](specs/)。本期(2026-06)以下各项均已实现并验收通过;迁移到新 Mac 后又补做了一轮 tier1/tier2/commit/codex 双后端 + Telegram/飞书双通道的端到端实跑验证(并修掉迁移暴露的飞书 gzip 推送 bug)。

- [x] 收窄 tier2 的 `Bash(node:*)`：缩到 `node --test`,堵住 `node -e` 绕过白名单 — [spec 01](specs/01-tier2-node-narrowing.md),已验收(含多词前缀边界实测)
- [x] 接入 codex：作为可选执行后端(`--backend codex`,与 `claude -p` 并列) — [spec 03](specs/03-codex-backend.md),已验收
- [x] 将 mobile-code-agent 替换为 skill 形式：交付**通用 Agent Skill** `skills/software-development/mobile-code/SKILL.md`(Hermes / Claude Code / Agent SDK 通用) — [spec 04](specs/04-hermes-skill-form.md),已验收(手机端入站路由)
- [x] 项目 alias 外置化：读 ~/.mobile-code/projects.json,`mobile-code 注册 <别名> <路径>` 写配置,免改源码、免 rebuild
- [x] 接入飞书(Feishu):
  - [x] **结果回推**:Notifier 抽象 + 飞书自定义机器人 webhook — [spec 02](specs/02-feishu-notifier.md),已验收
  - [x] **双向(从飞书消息触发)**:升级为飞书**自建应用网关**(入站 Hermes `hermes-feishu` + 出站改走应用消息 API,取代 webhook) — [spec 06](specs/06-feishu-two-way-gateway.md),P-FS2-0~9 全部验收通过(真实飞书应用)

## 待讨论：对应架构图（docs/assets/19.PNG）扩充

> 以下是参考 zmetamaker 架构图（docs/assets/19.PNG）补的方向，主要补「任务生命周期 + 验收闭环」这条线，等之后有时间再一起讨论确认优先级和方案。

- [ ] 任务载体绑定 Issue：job 可选绑定 issue（`mobile-code 改 <alias> --issue 1234 <task>`），结果摘要回写到 issue 评论，获得持久 ID / 可追踪 / 可累积上下文（图：绑定 GitHub Issue）
- [ ] 开工前确认范围/验收标准：tier2 detach 前先推一条「我要做 X，验收 Y，回复 y 继续」，避免跑偏空转（图：人确认范围/验收标准，pre-flight human-in-the-loop）
- [ ] 任务迭代回流：`mobile-code 改 <alias> --on <job> <补充要求>`，复用同一 `mobile/<job>` 分支接着改，不必每次新建 job（图：不通过 → 反馈修改 → 回到同一智能体）
- [ ] 在线看 diff / 功能预览：worker 把 job 的 diff 生成静态 HTML / 临时链接推回 IM，手机可点开看完整改动，而非只看文本摘要（图：功能预览 + 在线查看代码修改 URL）
- [ ] git worktree 解除同仓库串行限制：每个 job 独立工作区，lock 收窄到只保护 commit/push（图：分支/工作区）
- [ ] 收尾延伸到 PR：`mobile-code pr <alias>` 把 `mobile/<job>` 开成 PR，而非直接 push（图：PR / Review / Merge）

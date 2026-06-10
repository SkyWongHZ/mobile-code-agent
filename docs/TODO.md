# TODO

后续规划清单。

## 待办

- [ ] 接入飞书（Feishu）：支持从飞书消息触发 mobile-code，结果回推到飞书
- [ ] 接入 codex：把 codex 作为可选的执行后端（与 `claude -p` 并列）
- [ ] 将 mobile-code-agent 替换为 skill 形式，接入 Hermes agent
- [x] 项目 alias 外置化：alias 改为读 ~/.mobile-code/projects.json，新增项目用 `mobile-code 注册 <别名> <路径>` 写配置，免改源码、免 rebuild
- [ ] 收窄 tier2 的 `Bash(node:*)`：缩到 `node --test` 等小范围，堵住 `node -e` 任意执行绕过白名单的洞

## 待讨论：对应架构图（docs/assets/19.PNG）扩充

> 以下是参考 zmetamaker 架构图（docs/assets/19.PNG）补的方向，主要补「任务生命周期 + 验收闭环」这条线，等之后有时间再一起讨论确认优先级和方案。

- [ ] 任务载体绑定 Issue：job 可选绑定 issue（`mobile-code 改 <alias> --issue 1234 <task>`），结果摘要回写到 issue 评论，获得持久 ID / 可追踪 / 可累积上下文（图：绑定 GitHub Issue）
- [ ] 开工前确认范围/验收标准：tier2 detach 前先推一条「我要做 X，验收 Y，回复 y 继续」，避免跑偏空转（图：人确认范围/验收标准，pre-flight human-in-the-loop）
- [ ] 任务迭代回流：`mobile-code 改 <alias> --on <job> <补充要求>`，复用同一 `mobile/<job>` 分支接着改，不必每次新建 job（图：不通过 → 反馈修改 → 回到同一智能体）
- [ ] 在线看 diff / 功能预览：worker 把 job 的 diff 生成静态 HTML / 临时链接推回 IM，手机可点开看完整改动，而非只看文本摘要（图：功能预览 + 在线查看代码修改 URL）
- [ ] git worktree 解除同仓库串行限制：每个 job 独立工作区，lock 收窄到只保护 commit/push（图：分支/工作区）
- [ ] 收尾延伸到 PR：`mobile-code pr <alias>` 把 `mobile/<job>` 开成 PR，而非直接 push（图：PR / Review / Merge）

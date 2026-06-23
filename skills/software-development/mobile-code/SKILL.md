---
name: mobile-code
description: Use when the user wants to remote-control Claude Code on this Mac from a phone or IM (Telegram/Feishu) — i.e. run a coding task in a registered repo and get the result pushed back. Maps natural-language intents to the local `mobile-code` CLI: 看/查/读/分析/总结 → read-only (tier 1); 改/修/做/实现/新增 → edit (tier 2); plus commit / push / log / projects / register. Use for phone/IM-triggered tasks, async job dispatch, and reviewing pushed-back results. Don't use for editing files directly in the current session, for committing/pushing on the user's behalf without an explicit commit/push command, or for non-mobile-code shell work.
license: MIT
version: 1.0.0
allowed-tools: Bash
metadata:
  tags: [mobile, remote-coding, claude-code, telegram, feishu, async]
---

# mobile-code — phone-triggered local Claude Code

## Overview

`mobile-code` is a CLI on this Mac that turns a phone/IM message into a Claude Code
coding task run in a local git repo, with the result pushed back to the IM.

Chain: **phone (Telegram/Feishu) → orchestrating agent → `mobile-code <intent> <alias> "<task>"` → `claude -p` in the target repo → result pushed back to IM.**

Your job as the orchestrating agent is only to parse the user's natural-language message
and invoke the correct `mobile-code` subcommand via the shell. `mobile-code` itself owns
execution, isolation (branch per job), permission tiers, and pushing the result.
**This skill is the contract for how to invoke that CLI — it is not an executor.**

## When to Use

- The user asks to **look at / analyze / summarize** a project → read-only task.
- The user asks to **change / fix / implement / add** something in a project → edit task.
- The user asks to **commit / push** previously made changes, **see logs**, or **list/register** projects.

**Don't use for:**
- Editing files directly in the current agent session (mobile-code runs `claude` in a *separate* repo).
- Committing or pushing automatically as part of a "change" task — commit/push are **separate, explicitly-confirmed** steps.
- Phase-0 debug commands (`ping`, `echo`, `detach-probe`) in normal use.

## Intent → command mapping

Resolve the **intent word**, the **project alias**, and the **task text**, then run:

| User intent (NL) | Command | Tier |
|---|---|---|
| 看 / 查 / 读 / 分析 / 总结 (look / read / analyze / summarize) | `mobile-code 看 <alias> <task>` | 1 (read-only) |
| 改 / 修 / 做 / 实现 / 新增 (change / fix / implement / add) | `mobile-code 改 <alias> <task>` | 2 (edit) |
| (no intent word, just "do X in <alias>") | `mobile-code <alias> <task>` | 2 (default) |
| explicit tier (scripts/tests) | `mobile-code -t 1\|-t 2 <alias> <task>` | 1 or 2 |
| explicit backend (claude/codex) | `mobile-code 改 <alias> --backend codex <task>` | per intent |
| 提交 / commit (after a change) | `mobile-code 提交 <alias> <message>` | — |
| 推送 / push | `mobile-code 推送 <alias>` | — |
| 日志 / log | `mobile-code 日志 [job]` | — |
| 项目 / list projects | `mobile-code 项目` | — |
| 注册 / register a project | `mobile-code 注册 <alias> <path>` | — |

English aliases also work: `read`/`ask`/`plan` (tier 1); `edit`/`work`/`do`/`fix` (tier 2);
`commit`/`save`, `push`/`ship`, `log`/`logs`, `projects`, `register`.

## How the run behaves (important for the calling agent)

- **Async "accepted, returns immediately":** a `看`/`改` run prints `已受理 job#<N>…` within
  seconds and returns. The **real result is pushed to the IM later by a detached worker** —
  do **not** wait on the terminal for the coding result, and do not treat the quick
  acceptance line as the final answer.
- **Branch per job:** each task runs on a fresh `mobile/<job>` branch (isolation/rollback),
  never the user's current branch.
- **commit / push are separate and explicit:** a `改` task only edits files. The user must
  send a separate `提交` (commit) and then `推送` (push). Never auto-commit/push inside a
  change task — the agent has no authority to do so during a task.
- **Backend choice is transparent to you:** with `--backend codex`, a task may internally
  create commits (codex's sandbox allows it), but the user-facing flow is unchanged — still
  a separate `提交` then `推送`. Don't issue extra git commands to "clean up"; `mobile-code
  提交` normalizes any in-task commits itself. The default `claude` backend cannot commit at all.

## Permission tiers (allowlist, deny-by-default)

- **Tier 1 (看):** read-only. Reads/greps/summarizes; cannot modify files.
- **Tier 2 (改, default):** can edit files and run a narrow set of test/build commands; **cannot**
  `git commit`/`push`, `rm`, `sudo`, `curl`, `ssh` — these are not on the allowlist.

Pick tier 1 when the user only wants understanding/analysis; tier 2 when they want changes.
When unsure: "change/fix/implement" → tier 2; "look/analyze/summarize" → tier 1.

## Project aliases

Tasks address a repo by **alias**, not a path. Aliases live in `~/.mobile-code/projects.json`.
- List: `mobile-code 项目`.
- Add: `mobile-code 注册 <alias> <absolute-path>` (no rebuild needed).
- If the user names a project you don't recognize, run `mobile-code 项目` first; if absent,
  ask for its absolute path and `注册` it.

## One-Shot Recipes

- "看下 test 项目的结构" → `mobile-code 看 test "总结项目结构与入口文件"`
- "帮我在 test 里修复 sum 的 bug 并跑测试" → `mobile-code 改 test "修复 sum 的 bug,跑 npm test"`
- "提交刚才的改动" → `mobile-code 提交 test "fix: 修复 sum 计算错误"`
- "推上去" → `mobile-code 推送 test`
- "看下日志" → `mobile-code 日志`

## Common Pitfalls

1. **Treating the acceptance line as the result.** `已受理 job#N` means the job started,
   not finished. The result arrives later via IM. Don't paraphrase the acceptance line as
   the coding outcome.
2. **Auto-committing inside a change task.** A `改` task never commits. Wait for the user's
   explicit `提交`, then a separate `推送`.
3. **Wrong tier.** Using tier 2 for a pure "look/summarize" request needlessly grants edit
   capability; using tier 1 for a "fix it" request will produce no changes. Map the intent word.
4. **PATH under a service manager.** If the calling agent runs under launchd/systemd that
   snapshots PATH, `~/.local/bin` (where `mobile-code` is symlinked) and the dirs of
   `claude`/`node` must be on it, or use absolute paths. "command not found" is usually this.
5. **Unknown alias.** Don't guess a repo path; check `mobile-code 项目` and `注册` if missing.
6. **Skill not visible after install.** A newly installed skill is only loaded in a **new**
   agent session (loaders initialize at session start).

## Verification Checklist

- [ ] Intent word correctly mapped to `看` (tier 1) vs `改` (tier 2) vs commit/push/log.
- [ ] Project addressed by a known alias (checked via `项目` if unsure).
- [ ] For changes: did **not** commit/push automatically; left that to explicit `提交`/`推送`.
- [ ] Did not wait on the terminal for the coding result; relayed the IM-pushed result instead.
- [ ] On "command not found", checked PATH before giving up.

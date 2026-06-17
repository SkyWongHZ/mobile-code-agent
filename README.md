# mobile-code

Turn your phone into a remote control for [Claude Code](https://claude.ai/code) running on your Mac.

Send a natural-language message from Telegram or Feishu; a coding task runs in the
target repo on your machine and the result is pushed back to your chat.

```
phone (Telegram / Feishu)
   → Hermes Gateway (on the Mac, parses & routes the message)
      → mobile-code <alias> "<task>"   (or shortcuts like: 改 <alias> <task>)
         → claude -p   (or codex)  in the target repo
            → result pushed back to your chat
```

Hermes is only the message entry + router. The actual coding is done by the local
`claude` CLI; `mobile-code` is the glue that resolves the project, enforces a
permission tier, runs the task on an isolated branch, and reports back.

## Why it's built this way

`mobile-code run` resolves the project and tier, acquires a per-repo lock, then
**detaches a background worker and returns within seconds** so the gateway call never
blocks. The detached worker runs the task and pushes the result to your chat itself —
so results arrive even though the foreground call already returned. See
[`CLAUDE.md`](CLAUDE.md) and [`mvp-spec.md`](mvp-spec.md) for the full design.

## Quick start

```bash
npm install
npm run build
mkdir -p ~/.local/bin
ln -sf "$PWD/dist/mobile-code.js" ~/.local/bin/mobile-code   # put it where `claude` lives
mobile-code --help
```

Then create `~/.mobile-code/config` with at least one push channel (Telegram and/or
Feishu) and set up the Hermes gateway. Full instructions — including bot/app creation,
permissions, and PATH notes for launchd — are in [`SETUP.md`](SETUP.md).

> `dist/` is generated and git-ignored. After editing `src/`, re-run `npm run build`
> (the `~/.local/bin` symlink points at the compiled file, not the TypeScript).

## Commands

```bash
mobile-code ping                       # health check
mobile-code <alias> "<task>"           # run a task (default tier 2)
mobile-code -t 1 <alias> "<task>"      # explicit tier (1 = read-only, 2 = can edit)
mobile-code --backend codex <alias> "<task>"   # pick execution backend (claude | codex)
mobile-code commit <alias> "<msg>"     # commit the task's changes (separate, explicit)
mobile-code push <alias>               # push the task branch (separate, explicit)
mobile-code log [job]                  # print a job's log (latest if omitted)
mobile-code projects                   # list project aliases
mobile-code register <alias> <path>    # add a project alias
```

### Intent shortcuts (for daily phone use)

Friendlier than numeric tiers — what you'd actually type from your phone:

| Shortcut | Aliases | Tier | Capability |
|----------|---------|------|------------|
| `看` | `查` `读` `分析` `总结` / `read` `ask` `plan` | 1 | read-only |
| `改` | `修` `做` `实现` `新增` / `edit` `work` `fix` | 2 | can edit, **cannot** commit/push |

```text
mobile-code 看 test 找出入口文件并总结
mobile-code 改 test 修复 sum 的 bug，跑 npm test
mobile-code 提交 test "fix: 修复 sum 计算错误"
mobile-code 推送 test
```

## Safety model

- **Permission tiers are an allowlist (deny-by-default), not a denylist.** Tier 2 passes
  an explicit `--allowedTools` list and does *not* allow bare `Bash`, so `git commit/push`,
  `rm`, `sudo`, `curl`, `ssh` are implicitly rejected. This is a guardrail, not a sandbox.
- **commit and push are separate, explicitly-confirmed steps.** A `run` task only edits
  files; the agent has no authority to commit or push. You confirm each from your phone.
- **Each task runs on its own `mobile/<job>` branch** for isolation and easy rollback.
- The worker never fails silently — every outcome (success, failure, timeout, exception)
  pushes exactly one message back to your chat.

## Project layout

| Path | What it is |
|------|------------|
| `src/cli.ts` | commander entry: run / commit / push / log / register / projects |
| `src/backends/` | execution backends (`claude.ts`, `codex.ts`) + tier→flags mapping |
| `src/worker.ts` | the detached background worker |
| `src/notify.ts` `src/telegram.ts` `src/feishu.ts` | multi-channel result push |
| `src/tiers.ts` `src/jobs.ts` `src/lock.ts` `src/config.ts` | tiers, job metadata, locking, config |
| `skills/.../mobile-code/SKILL.md` | portable Agent Skill contract for the orchestrating agent |
| `docs/specs/` | feature specs & acceptance checklists |

Runtime state lives outside the repo in `~/.mobile-code/` (`config`, `projects.json`,
`logs/`, `jobs/`, `locks/`).

## Documentation

- [`SETUP.md`](SETUP.md) — install, config, Hermes/Telegram/Feishu setup
- [`CLAUDE.md`](CLAUDE.md) — architecture, conventions & safety model in depth
- [`mvp-spec.md`](mvp-spec.md) — authoritative requirements & design
- [`architecture.md`](architecture.md) — diagrams
- [`acceptance.md`](acceptance.md) — verification checklists

## License

MIT

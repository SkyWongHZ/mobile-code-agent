# mobile-code Setup

## Build

```bash
npm install
npm run build
mkdir -p ~/.local/bin
ln -sf "$PWD/dist/mobile-code.js" ~/.local/bin/mobile-code
mobile-code --help
```

`dist/` is generated and ignored by git. Re-run `npm run build` after editing `src/`.

## Runtime Config

Create `~/.mobile-code/config`:

```sh
TELEGRAM_BOT_TOKEN="123456:ABC..."
TELEGRAM_CHAT_ID="<your numeric Telegram user id>"
TELEGRAM_PROXY="http://127.0.0.1:7890" # optional, needed when Mac cannot reach api.telegram.org directly
WORKER_TIMEOUT="20m"
```

Then lock it down:

```bash
chmod 600 ~/.mobile-code/config
```

The CLI parses this file directly as dotenv-style text; it does not shell-source it.

## Hermes / Telegram

1. Create a Telegram bot with `@BotFather`.
2. Get your numeric user id from `@userinfobot`.
3. Configure Hermes Gateway with the same bot token.
4. Set `TELEGRAM_ALLOWED_USERS=<your numeric user id>`.
5. Install/start Hermes with launchd after `~/.local/bin`, `node`, and `claude` are on PATH.
6. If PATH changes, re-run `hermes gateway install` so launchd snapshots the new PATH.

## Test Fixture

The MVP uses one project alias:

```text
test -> ~/Documents/project/mobile-code-test
```

The fixture is a separate git repository with a small `sum(a,b)` bug and `node --test`.

## Phone Phrases

```text
执行 mobile-code ping
执行 mobile-code detach-probe
执行 mobile-code 看 test 找出入口文件并总结
执行 mobile-code 改 test 修复 sum 的 bug,跑 npm test
执行 mobile-code 提交 test fix: 修复 sum 计算错误
执行 mobile-code 推送 test
执行 mobile-code 日志
```

`看/查/读/分析/总结` map to tier 1 (read-only). `改/修/做/实现/新增` map to tier 2 (can edit, cannot commit or push). The old explicit form still works: `mobile-code -t 1 test "..."` and `mobile-code -t 2 test "..."`.

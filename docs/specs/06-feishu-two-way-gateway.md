# Spec 06 — 飞书双向(自建应用网关,B2)

> 需求 + 验收合一。状态:**已实现并全部验收通过(P-FS2-0~9,2026-06-16)**。代码尚未提交。
> 承接并**取代 spec 02 的飞书出站机制**(webhook → 自建应用 API);Telegram 怎么双向,飞书就怎么双向。

## 1. 背景与问题

TODO 02 原意是「**从飞书消息触发** mobile-code,结果回推到飞书」——**本就要双向**。spec 02 当时把范围收窄为「只做结果回推(自定义机器人 webhook)」,入站留给 Hermes。结果:飞书只能**看结果**,不能**发指令**(webhook 是单向投递口,无人监听群内消息)。

对照 Telegram 的真实结构(双向 = 两段拼起来):
- **入站**(打字→跑任务):**Hermes Telegram 网关**(`hermes-telegram`)监听 → 解析 → 调 `mobile-code`。
- **出站**(结果回推):`mobile-code` 用 **同一个 bot token** 直接 `sendMessage`。
- 一个 bot 身份、两个方向、出站走 API(非 webhook),token 永不过期。

**本 spec 让飞书做到同构(B2):一个飞书自建应用,入站出站都走它。**

Hermes 原生支持飞书平台(`hermes_cli/platforms.py`:`("feishu", … default_toolset="hermes-feishu")`),所以入站可直接用 Hermes 飞书网关。

> **为什么 B2 不脆:** 自建应用出站用 `tenant_access_token`(2h 过期),但它**随时可凭永不过期的 `app_id`/`app_secret` 现取**(本项目每个 job 现取一次即用),无人值守也稳——与之前 lark-cli 的「用户 OAuth token(会真过期、需重登)」不同。

## 2. 方案

三段,职责对应 Telegram:

### 2.A 飞书自建应用(用户在开放平台建,凭据给我)
- 飞书开放平台 → 创建**企业自建应用** → 拿 `App ID` / `App Secret`(永久)。
- 开启**机器人**能力;把应用**加入目标群**;确保应用「可用范围」含该群成员。
- **拿群 `chat_id`**(出站需要,webhook 时不需要):应用入群后,用 `lark-cli im +chat-list`(本机已登录)或 app API `GET /open-apis/im/v1/chats` 查到该群 `oc_...` 形式的 chat_id;或建网关后从 Hermes 收到的消息事件里读到。
- 申请权限(确定清单):发消息 `im:message:send_as_bot`;接收消息 `im:message` 并**订阅事件 `im.message.receive_v1`**;按需 `im:chat`(读群信息)。
- **事件订阅模式 = `websocket`(长连接)**:已实测 `hermes gateway setup` 飞书默认 `FEISHU_CONNECTION_MODE=websocket`,**免公网回调 URL**,也**不需要** `FEISHU_ENCRYPT_KEY`/`FEISHU_VERIFICATION_TOKEN`(那是 webhook 模式才要的)。

### 2.B 入站 = Hermes 飞书网关(Hermes 侧配置,非本仓代码)
- `hermes gateway setup` 选飞书平台,填(存入 **Hermes 自己的 env**,`save_env_value`):
  - `FEISHU_APP_ID` / `FEISHU_APP_SECRET`(同一个自建应用)
  - `FEISHU_CONNECTION_MODE=websocket`(默认)
  - `FEISHU_HOME_CHANNEL`=目标群 chat_id(**与 2.D 的 `FEISHU_CHAT_ID` 同一个群**,只是 Hermes 侧叫 home channel)
- Hermes(`gateway/platforms/feishu.py`,toolset `hermes-feishu`)监听群消息 → 解析 NL → 调 `mobile-code`,**复用 spec 04 通用 skill**(路由对任何入站网关一致,无需改 skill)。
- 入站行为与 Telegram 一致:`看/改/提交/推送/日志` 正确路由;`改` 不自动 commit。

### 2.C 出站 = mobile-code 经自建应用 API 推送(取代 webhook)
- `src/feishu.ts` 重写:不再 POST 自定义机器人 webhook,改为(base host `https://open.feishu.cn`):
  1. 用 `app_id`/`app_secret` 取 `tenant_access_token`(`POST /open-apis/auth/v3/tenant_access_token/internal`,成功 `code==0`,返回 `tenant_access_token` + `expire`);
  2. `POST /open-apis/im/v1/messages?receive_id_type=chat_id`,`Authorization: Bearer <token>`,body `{ receive_id: <chat_id>, msg_type: "text", content: JSON.stringify({text}) }`(成功 `code==0`,否则按失败抛出走 notify 兜底)。
- 删除 webhook + HMAC 签名逻辑(自建应用不需要)。
- **token 取用:** `FeishuNotifier` 做进程内 `tenant_access_token` 缓存并提前刷新;worker 是**短命进程、每个 job 只推一次**,所以实际运行通常仍是一 job 取一次 token,但若将来出现长驻多次发送的进程,也能自动复用并续期。
- `Notifier` 接口、`notify()` 分发逻辑、截断、失败兜底写 log **不变**;**仅** `notify.ts` 里构造 `FeishuNotifier` 的入参从 `(webhook, secret)` 改为 `(appId, appSecret, chatId)`(一行)。
- **与 Hermes 发送相互独立(同 Telegram):** Hermes 网关转发前台「已受理 job#N」那行(它自己发),mobile-code worker 经 app API 发**最终 ✅ 结果**;两条不同消息、同一 app 身份,不重复、不互相依赖。

### 2.D 配置变更(`src/config.ts` + `SETUP.md`)
| 旧(spec 02,移除) | 新(B2) |
|---|---|
| `FEISHU_WEBHOOK` | `FEISHU_APP_ID` |
| `FEISHU_SECRET` | `FEISHU_APP_SECRET` |
| | `FEISHU_CHAT_ID`(出站目标群) |
- `configuredChannels()` 判定飞书已配 = `FEISHU_APP_ID && FEISHU_APP_SECRET && FEISHU_CHAT_ID` 三者齐全。
- `NOTIFY_CHANNELS`、≥1 通道校验、worker 接线均不变。

### 范围内 / 范围外
- **范围内:** 飞书自建应用出站(2.C/2.D 代码)+ Hermes 飞书网关入站联调(2.B 配置)+ 文档。
- **范围外:** 不改 Telegram;不改 mobile-code 的 job/锁/分支模型;不改通用 skill(已通用,自动适配)。
- **迁移(顺序很重要,避免出站空窗):**
  1. 先实现 app-API 出站(2.C)+ 配好 app 三项;
  2. 跑 P-FS2-3 验证飞书经 app 收到结果;
  3. **验证通过后**,在同一次改动里移除 webhook 代码 + 配置(`FEISHU_WEBHOOK`/`FEISHU_SECRET`),换成新三项;
  4. 群里旧的「自定义机器人(小黑仔)」移除,只留自建应用一个身份(对应 B2「单身份」)。
  > 不要先删 webhook 再写 app,否则中途飞书无出站。webhook 代码删后仍可由 git 历史 / spec 02 恢复。

### 配置双存储(重要,易漏)
同一个自建应用,凭据要配**两处**(与 Telegram 同理:bot token 也是 Hermes env + `~/.mobile-code/config` 各一份):
| | Hermes env(入站) | `~/.mobile-code/config`(出站) |
|---|---|---|
| 写入方式 | `hermes gateway setup` | 手动/我写入,mode 600 |
| 字段 | `FEISHU_APP_ID`/`FEISHU_APP_SECRET`/`FEISHU_CONNECTION_MODE=websocket`/`FEISHU_HOME_CHANNEL` | `FEISHU_APP_ID`/`FEISHU_APP_SECRET`/`FEISHU_CHAT_ID` |
> `FEISHU_HOME_CHANNEL` 与 `FEISHU_CHAT_ID` **是同一个群的 chat_id**。`app_secret` 落两处,**两处都需 600/妥善保管**(安全面比 webhook 大)。

### 联调结论
- 群消息触发:Hermes 侧使用 `FEISHU_REQUIRE_MENTION=true`,群内需真实 @ 自建应用机器人后触发;收到事件后 Hermes 会剥掉 @,传给 Agent 的正文是自然语言命令。
- 授权:需把发送者 Feishu `open_id` 加入 `FEISHU_ALLOWED_USERS`,否则 Hermes 会记录 `Unauthorized user` 并拒绝执行。
- 自建应用「可用范围」需含该群成员,否则收发受限。

## 3. 需求

| 编号 | 需求 |
|---|---|
| R-FS2-1 | 在飞书群里发自然语言(看/改/提交/推送/日志…),经 Hermes 飞书网关正确路由到对应 `mobile-code` 子命令,行为与 Telegram 一致。 |
| R-FS2-2 | job 结果经**自建应用 API**(非 webhook)推回飞书目标群。 |
| R-FS2-3 | 出站 `tenant_access_token` 内存缓存并自动续期;长时间运行/过期后仍能正常推送,无需人工干预。 |
| R-FS2-4 | 全链路闭环:飞书群发指令 → 跑任务 → 结果回到飞书群,**全程不依赖 Telegram**。 |
| R-FS2-5 | Telegram 双向(入站网关 + 出站推送)零回归。 |
| R-FS2-6 | 移除 webhook + 签名代码与配置;飞书改用 `FEISHU_APP_ID`/`FEISHU_APP_SECRET`/`FEISHU_CHAT_ID`;三者不全则视飞书未配。 |
| R-FS2-7 | 单一机器人身份:群内只需自建应用一个机器人即可完成入站+出站。 |
| R-FS2-8 | 失败兜底不变:出站任一步失败只写 job log、不抛、不影响别的通道与 job 收尾。 |

## 4. 验收清单(P-FS2)

> 前置:飞书自建应用已建好并入群;`hermes gateway setup` 已配飞书;`~/.mobile-code/config` 用新三项;`npm run build`。

| 编号 | 操作 | 预期 | 通过 |
|---|---|---|---|
| P-FS2-0(前置) | `hermes status` / `hermes gateway status` 看飞书 | Hermes 侧 `FEISHU_APP_ID`/`SECRET` 已配,websocket 连上(入站就绪) | [x] 2026-06-16 `gateway_state.json` 显示 feishu connected |
| P-FS2-1 | 飞书群发「看 test 项目结构」 | Hermes 路由到 `mobile-code 看 test …`(tier1);`invocations.log` 可见 | [x] 2026-06-16 发「看 test 用一句话说这个项目是做什么的」,`argv:["看","test",...]` 可见 |
| P-FS2-2 | 飞书群发「改 test 建个文件」 | 路由到 `改 test …`(tier2),建文件、未自动提交 | [x] 2026-06-16 job#18 `--worker-tier 2`,changed=[multiply.js,multiply.test.js],未自动提交 |
| P-FS2-3 | 任一 job 完成 | 结果经**自建应用**推回飞书群(发送方为该应用,非旧 webhook 机器人) | [x] job 16 `succeeded`,worker `notify()` 无 `[feishu] 推送失败` |
| P-FS2-4 | 飞书群发「提交/推送/日志 test」 | 分别路由到 `提交/推送/日志`,与 Telegram 一致 | [x] 2026-06-16 invocations.log:`日志 18`/`提交 test …`(成功 2a703bd)/`推送 test`(仅因无 remote 失败,路由对) |
| P-FS2-5 | 全程只用飞书走一遍闭环(发指令→结果回群) | 不碰 Telegram 也能完整收发(R-FS2-4) | [x] `@hermess协助 看 test ...` → job 16 → 飞书回群 |
| P-FS2-6 | 连续/隔较久跑多个 job | 每个 job 各自取新 token 并成功推送;log 无鉴权失败 | [x] 2026-06-16 job#16/#17/#18 跨时段经 app 出站均成功(每 job 新进程取新 token),无鉴权失败 |
| P-FS2-7 | 故意让出站失败(如错 chat_id) | job 仍完成,错误+正文落 job log,Telegram(若配)正常 | [x] 2026-06-16 坏 chat_id → `notify()` 不抛、`[feishu] 推送失败`+正文落 log,且快速失败(~0.7s,不空转重试) |
| P-FS2-8 | 检查配置与代码 | 无 `FEISHU_WEBHOOK`/签名残留;飞书走 app 三项;群内仅一个自建应用机器人 | [x] 2026-06-16 src/dist 无 webhook/HMAC;config 用 app 三项;旧「小黑仔」机器人已手动移除,群内仅自建应用 |
| P-FS2-9 | Telegram 回归 | 入站+出站均与现状一致 | [x] 2026-06-16 job#17 双推 Telegram+飞书无失败标记(出站);Telegram 代码 B2 未改、入站 P-SK-4 已验 |

## 5. 受影响文件
- 改:`src/feishu.ts`(webhook → 自建应用 token+消息 API)、`src/config.ts`(飞书三项 + `configuredChannels` 判定)、`src/notify.ts`(**仅** `buildNotifiers` 构造 `FeishuNotifier` 的入参一行)、`SETUP.md`(自建应用 + Hermes 飞书网关步骤;移除 webhook 段)
- 不变:`src/notify.ts` 的接口/分发/截断/兜底逻辑、`src/telegram.ts`、`src/worker.ts`、通用 `skills/.../SKILL.md`
- Hermes 侧(非本仓):`hermes gateway setup` 配飞书平台
- 实现后:`npm run build`

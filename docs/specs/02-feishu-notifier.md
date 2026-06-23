# Spec 02 — 接入飞书(Notifier 抽象 + Feishu 结果回推)

> 需求 + 验收合一。状态:**已实现并验收通过**(单向 webhook 结果回推)。
> ⚠️ **出站机制已被 [spec 06](06-feishu-two-way-gateway.md) 取代**:飞书升级为双向(自建应用网关),
> `FeishuNotifier` 从「自定义机器人 webhook」改为「自建应用消息 API」,配置从 `FEISHU_WEBHOOK`/`FEISHU_SECRET`
> 换成 `FEISHU_APP_ID`/`FEISHU_APP_SECRET`/`FEISHU_CHAT_ID`。本 spec 的 `Notifier` 抽象/分发/截断/兜底设计仍有效并复用。

## 1. 背景与问题

当前结果回推**只支持 Telegram**,且通道是**硬编码**的:

- `src/worker.ts` 的 `finally` 段直接调 `sendTelegramMessage(readConfig(), body, options.logPath)`。
- `src/telegram.ts` 硬编码 grammy `Bot` + `bot.api.sendMessage` + 4096 截断 + 3 次退避重试。
- `src/config.ts` 只解析 `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` / `TELEGRAM_PROXY` / `WORKER_TIMEOUT`。

TODO 要求「接入飞书:支持从飞书消息触发 mobile-code,结果回推到飞书」。

**职责边界(重要):** 「从飞书消息**触发**」是入站方向,属于 **Hermes**(消息入口 + 路由)的职责——Hermes 解析飞书消息后调 `mobile-code`,与现在解析 Telegram 消息同理。`mobile-code` 自身只负责**执行 + 结果回推**。因此**本 spec 的范围是「把飞书作为一个结果回推通道」**,不含飞书入站机器人。

## 2. 方案

### 2.1 抽出 `Notifier` 抽象
新增 `src/notify.ts`,定义统一接口与分发器:

```ts
export interface Notifier {
  name: string;                 // "telegram" | "feishu"
  limit: number;                // 该通道截断上限(TG 4096 / 飞书见 2.2)
  send(body: string): Promise<void>;   // 失败时抛异常,由 notify() 兜底
}
// 按 config 构造已启用的通道,分发到全部;持有 logPath 统一兜底写 log
export async function notify(config, body, logPath): Promise<void>;
```

- `notify()` 遍历**所有已配置**通道逐个发送,**logPath 由 `notify()` 持有**。
- **职责划分:** `Notifier.send(body)` 只管发,失败**抛异常**;**写 job log 的兜底统一由 `notify()` 分发器 catch 后完成**(这样 `send` 接口保持干净,不需各通道各自拿 logPath)。
- **任一通道失败只被 `notify()` catch + 写 job log,绝不向上抛出**——维持 `CLAUDE.md` 的「worker 永不静默 / 每个结局都推一条消息」铁律。一个通道挂不影响另一个,也不影响 job 收尾与锁释放。
- **公共截断:** 提取公共 `truncate(text, limit, suffix)`,各 Notifier 传自己的 `limit`,复用现有 suffix 文案(`\n\n[truncated; use mobile-code log for full output]`),避免两份近似复制的截断代码。
- 现有 `src/telegram.ts` 重构为实现 `Notifier` 的 `TelegramNotifier`(逻辑不变:limit=4096 + 退避重试 + 代理)。
- **HTTP 客户端:** 飞书 POST **复用仓库已有的 `node-fetch`**(`telegram.ts` 已引),不新增依赖。
  > ⚠️ **实现注记(gzip 坑,2026-06 迁移到 Node v24 后发现):** `node-fetch` v2 在较新 Node(实测 v24)下解压飞书的 **gzip** 响应体会偶发 `Premature close`;异常落在「读 body」阶段被 `readFeishuJson` 的 `.catch` 吞掉,`data.code` 退化成 HTTP 状态 → 报假的 `code=200 msg=OK`、误判推送失败(消息其实已投递成功,且因属「非鉴权永久错误」直接 break 不重试,不会重复发)。`src/feishu.ts` 的取 token / 发消息两个请求都加 `Accept-Encoding: identity` 禁用 gzip 来绕过。

### 2.2 新增 `FeishuNotifier`(`src/feishu.ts`)
用**飞书自定义机器人 incoming webhook**(单向 POST,正好匹配「结果回推」这种 fire-and-forget;无需飞书应用/长连接):

- POST `FEISHU_WEBHOOK`,body:`{ "msg_type": "text", "content": { "text": <body> } }`。
- **签名校验(可选):** 若配 `FEISHU_SECRET`,按飞书自定义机器人规则:**以 `timestamp + "\n" + secret` 作为 HMAC 的 key,对空字符串做 HMAC-SHA256,再 base64** 得到 `sign`,与 `timestamp` 一并 POST。
  > ⚠️ 该算法以飞书官方文档为准,实现需真机验证(P-FS-6);上面是 key/data 关系的正确描述(key=timestamp+secret,data=空),不要写反。
- **截断:** 飞书 text 真实上限是 `content.text` 约 **30000 字节(UTF-8,非字符数)**;`FeishuNotifier.limit` 取一个保守安全值(建议按字节,~30000),超限尾部加 `\n\n[truncated; use mobile-code log for full output]`。
- **重试:** 与 Telegram 同构的 3 次指数退避。**429 取舍(本轮定死):不专门读 `Retry-After`,仅指数退避**(单 job 一条消息,频控风险低);全失败由 `notify()` 写 job log。
- **代理:** 飞书 webhook **默认不走** Telegram 代理(`telegramProxy` 是 TG 专属,飞书一般直连可达)。如需另配,留 `FEISHU_PROXY`(本轮可不实现,标注为后续)。

### 2.3 配置(`src/config.ts`)
`MobileCodeConfig` 新增字段,`readConfig()` 解析:

| key | 必填 | 说明 |
|---|---|---|
| `FEISHU_WEBHOOK` | 否 | 配了才启用飞书通道 |
| `FEISHU_SECRET` | 否 | 配了则对飞书请求签名 |
| `NOTIFY_CHANNELS` | 否 | 逗号分隔,如 `telegram,feishu`;**缺省 = 所有已配置通道** |

**校验放宽(连带改动,易漏):** 目前 `readConfig()` 把 telegram 视为**必填**(缺则抛错)。引入多通道后放宽为「**至少一个通道已配置**,否则报错」。`readConfig()` 全仓有 3 个调用点:`worker.ts`(L169/L262)与 **`cli.ts:143`**(前台 `runTaskForeground` 的预检)。**两处校验必须同步为「≥1 通道」**——尤其 `cli.ts:143` 的前台预检要在**起 job 之前**拦截零通道(见 §风险:零通道悖论)。

**`NOTIFY_CHANNELS` 指定了但对应通道未配置**(如 `NOTIFY_CHANNELS=feishu` 却无 `FEISHU_WEBHOOK`):**跳过该通道 + 写 log 警告,不致命**;若因此一个可用通道都不剩,按零通道处理(前台报错)。

向后兼容:只配 Telegram 时行为与现状完全一致。

### 2.4 接线(`src/worker.ts`)
`finally` 段把 `sendTelegramMessage(...)` 换成 `notify(readConfig(), body, options.logPath)`;其余通知内容(`buildNotification`)不变。

### 范围外 / 非目标
- 飞书入站触发(消息 → mobile-code):归 Hermes,不在本 spec。
- 富文本卡片(interactive card):本轮先用纯 text msg,卡片留后续。
- 双向交互(在飞书里点按钮确认):属 Group B「开工前确认」,不在本 spec。

### 风险与待确认
- **零通道悖论(P-FS-5 的真正难点):** worker 阶段若发现零通道,这条「报错」本身**没有通道可推** → 用户端静默。因此零通道检查**必须落在前台 `cli.ts` 起 job 之前**(走 stderr + 非零退出,让 Hermes 把同步报错带回),而非等到 worker。已在 §2.3 定为「≥1 通道」校验。
- **签名实现正确性:** 见 §2.2,key=`timestamp+"\n"+secret`、data=空,base64;以官方文档为准,P-FS-6 真机验证。
- **飞书 webhook 限频:** 自定义机器人有频控;本轮取舍为「仅指数退避、不读 Retry-After」(已在 §2.2 定死)。

## 3. 需求

| 编号 | 需求 |
|---|---|
| R-FS-1 | 配置 `FEISHU_WEBHOOK` 后,job 结果(与 Telegram 同一 `buildNotification` 正文)推送到飞书群。 |
| R-FS-2 | 同时配置 Telegram 与飞书时,两个通道都收到结果。 |
| R-FS-3 | 任一通道失败,job 仍正常收尾,错误 + 完整正文写入 job log;其它通道不受影响。 |
| R-FS-4 | 飞书超长正文按通道上限截断,并附兜底提示。 |
| R-FS-5 | 仅配 Telegram(不配飞书)时,行为与现状完全一致(零回归)。 |
| R-FS-6 | `FEISHU_SECRET` 存在时对飞书请求签名;不存在时走无签名 webhook。 |
| R-FS-7 | `NOTIFY_CHANNELS` 可显式限定启用通道;缺省为所有已配置通道。 |

## 4. 验收清单(P-FS)

> 前置:`npm run build` + 软链;`~/.mobile-code/config`(mode 600)。需要一个真实飞书自定义机器人 webhook。

| 编号 | 操作 | 预期 | 通过 |
|---|---|---|---|
| P-FS-1 | 只配 `FEISHU_WEBHOOK`(不配 Telegram 或用 NOTIFY_CHANNELS=feishu)→ `mobile-code 改 test "<小改>"` | 飞书群收到与 Telegram 同格式的四段结果 | [ ] |
| P-FS-2 | Telegram + 飞书同配,跑一个 job | **两边都**收到同一条结果 | [ ] |
| P-FS-3 | 故意把 `FEISHU_WEBHOOK` 配错(无效 URL)→ 跑 job | job 仍 ✅ 收尾;`mobile-code log <job>` 末尾见「推送失败 + 完整正文」;Telegram(若配)正常收到 | [ ] |
| P-FS-4 | 制造超长 summary/diff,使正文超飞书上限 | 飞书侧正确截断(**判定口径:按字节**)且带 `[truncated; use mobile-code log …]` | [ ] |
| P-FS-5 | 不配任何通道跑 run | **前台**(run 命令本身)非零退出 + 清晰报错(如「请先配置至少一个推送通道」),**不是起了 job 后静默**;Hermes 能看到该同步报错 | [ ] |
| P-FS-6a | 配 `FEISHU_SECRET` 且机器人**开**签名校验,跑 job | 飞书接受签名请求,消息送达 | [ ] |
| P-FS-6b | 不配 `FEISHU_SECRET`、机器人**关**签名校验,跑 job | 走无签名分支,消息送达(覆盖 R-FS-6 两路) | [ ] |
| P-FS-7 | `NOTIFY_CHANNELS=telegram`(飞书也配了)跑 job | 只有 Telegram 收到,飞书不收到 | [ ] |
| P-FS-8 (回归 gate) | 只配 Telegram | 与现状一致,Telegram 正常收到;**合并前必过** | [ ] |
| P-FS-9 | `NOTIFY_CHANNELS=feishu` 但未配 `FEISHU_WEBHOOK` | 跳过飞书 + log 警告;若无其它可用通道则按零通道前台报错 | [ ] |

## 5. 受影响文件
- 新增:`src/notify.ts`(Notifier 接口 + `notify()` 分发)、`src/feishu.ts`(FeishuNotifier)
- 改:`src/telegram.ts`(重构为 `TelegramNotifier`)、`src/config.ts`(新增 feishu/channels 字段 + 放宽为「≥1 通道」校验)、`src/worker.ts`(`finally` 改用 `notify()`)、**`src/cli.ts`(L143 前台预检同步为「≥1 通道」,零通道前台报错)**
- 文档:`SETUP.md` 增飞书配置说明
- 实现后:`npm run build`

import { appendFileSync } from "node:fs";
import { configuredChannels, effectiveChannels, type MobileCodeConfig } from "./config.js";
import { FeishuNotifier } from "./feishu.js";
import { TelegramNotifier } from "./telegram.js";

// Common truncation suffix shared by every channel.
export const TRUNCATE_SUFFIX = "\n\n[truncated; use mobile-code log for full output]";

export interface Notifier {
  name: string;
  // Send the body; MUST throw on failure so notify() can log + continue.
  send(body: string): Promise<void>;
}

// Character-based truncation (Telegram counts toward a character-ish limit).
export function truncate(text: string, limit: number, suffix: string): string {
  if (text.length <= limit) {
    return text;
  }
  return `${text.slice(0, limit - suffix.length)}${suffix}`;
}

// Byte-based truncation, UTF-8 safe (Feishu's text limit is in bytes).
export function truncateBytes(text: string, limitBytes: number, suffix: string): string {
  if (Buffer.byteLength(text, "utf8") <= limitBytes) {
    return text;
  }
  const budget = limitBytes - Buffer.byteLength(suffix, "utf8");
  // subarray may cut mid-rune; toString inserts U+FFFD which we trim off the tail.
  const sliced = Buffer.from(text, "utf8").subarray(0, Math.max(0, budget)).toString("utf8");
  return `${sliced.replace(/�+$/, "")}${suffix}`;
}

function buildNotifiers(config: MobileCodeConfig): Notifier[] {
  const wanted = effectiveChannels(config);
  const notifiers: Notifier[] = [];
  if (wanted.includes("telegram")) {
    notifiers.push(
      new TelegramNotifier(config.telegramBotToken, config.telegramChatId, config.telegramProxy),
    );
  }
  if (wanted.includes("feishu")) {
    notifiers.push(
      new FeishuNotifier(config.feishuAppId, config.feishuAppSecret, config.feishuChatId),
    );
  }
  return notifiers;
}

// Dispatch to every effective channel. Owns logPath: any channel failure is
// caught and written to the job log here — never thrown — so the worker stays
// "never silent" and one channel failing can't take down another or the job.
export async function notify(
  config: MobileCodeConfig,
  body: string,
  logPath: string,
): Promise<void> {
  if (config.notifyChannels) {
    const configured = configuredChannels(config);
    for (const requested of config.notifyChannels) {
      if (!configured.includes(requested)) {
        appendFileSync(
          logPath,
          `\n[notify] 警告: NOTIFY_CHANNELS 指定了 ${requested} 但未配置,已跳过\n`,
        );
      }
    }
  }

  const notifiers = buildNotifiers(config);
  if (notifiers.length === 0) {
    appendFileSync(logPath, ["", "[notify] 没有可用推送通道,完整正文如下", body, ""].join("\n"));
    return;
  }

  for (const notifier of notifiers) {
    try {
      await notifier.send(body);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      appendFileSync(
        logPath,
        [
          "",
          `[${notifier.name}] 推送失败,完整正文如下`,
          `[${notifier.name}] error=${message}`,
          body,
          "",
        ].join("\n"),
      );
    }
  }
}

import { appendFileSync } from "node:fs";
import { HttpsProxyAgent } from "https-proxy-agent";
import nodeFetch from "node-fetch";
import { Bot } from "grammy";
import type { MobileCodeConfig } from "./config.js";

const telegramLimit = 4096;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function truncateTelegram(text: string): string {
  if (text.length <= telegramLimit) {
    return text;
  }
  const suffix = "\n\n[truncated; use mobile-code log for full output]";
  return `${text.slice(0, telegramLimit - suffix.length)}${suffix}`;
}

function proxyFetch(proxyUrl: string): typeof nodeFetch {
  const agent = new HttpsProxyAgent(proxyUrl);
  return ((url: unknown, init: unknown) =>
    nodeFetch(url as never, {
      ...(init as Record<string, unknown>),
      agent,
    } as never)) as unknown as typeof nodeFetch;
}

export async function sendTelegramMessage(
  config: MobileCodeConfig,
  body: string,
  logPath: string,
): Promise<void> {
  const bot = new Bot(config.telegramBotToken, {
    client: config.telegramProxy ? { fetch: proxyFetch(config.telegramProxy) } : undefined,
  });
  const text = truncateTelegram(body);
  let lastError: unknown;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await bot.api.sendMessage(config.telegramChatId, text);
      return;
    } catch (error) {
      lastError = error;
      await sleep(500 * 2 ** attempt);
    }
  }

  const message = lastError instanceof Error ? lastError.message : String(lastError);
  appendFileSync(
    logPath,
    [
      "",
      "[telegram] 推送失败,完整正文如下",
      `[telegram] error=${message}`,
      body,
      "",
    ].join("\n"),
  );
}

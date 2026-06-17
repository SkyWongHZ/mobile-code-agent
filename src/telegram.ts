import { Bot } from "grammy";
import { HttpsProxyAgent } from "https-proxy-agent";
import nodeFetch from "node-fetch";
import type { Notifier } from "./notify.js";
import { TRUNCATE_SUFFIX, truncate } from "./notify.js";

const telegramLimit = 4096;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function proxyFetch(proxyUrl: string): typeof nodeFetch {
  const agent = new HttpsProxyAgent(proxyUrl);
  return ((url: unknown, init: unknown) =>
    nodeFetch(url as never, {
      ...(init as Record<string, unknown>),
      agent,
    } as never)) as unknown as typeof nodeFetch;
}

export class TelegramNotifier implements Notifier {
  readonly name = "telegram";

  constructor(
    private readonly token: string,
    private readonly chatId: string,
    private readonly proxy: string | null,
  ) {}

  async send(body: string): Promise<void> {
    const bot = new Bot(this.token, {
      client: this.proxy ? { fetch: proxyFetch(this.proxy) } : undefined,
    });
    const text = truncate(body, telegramLimit, TRUNCATE_SUFFIX);
    let lastError: unknown;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await bot.api.sendMessage(this.chatId, text);
        return;
      } catch (error) {
        lastError = error;
        await sleep(500 * 2 ** attempt);
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}

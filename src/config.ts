import { existsSync, readFileSync, statSync } from "node:fs";
import { configPath } from "./paths.js";

export interface MobileCodeConfig {
  telegramBotToken: string;
  telegramChatId: string;
  workerTimeoutMs: number;
  telegramProxy: string | null;
}

const defaultWorkerTimeoutMs = 20 * 60 * 1000;

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseDotenv(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    const equalsIndex = line.indexOf("=");
    if (equalsIndex === -1) {
      continue;
    }

    const key = line.slice(0, equalsIndex).trim();
    const value = line.slice(equalsIndex + 1);
    values[key] = unquote(value);
  }
  return values;
}

export function parseDurationMs(value: string | undefined): number {
  if (!value) {
    return defaultWorkerTimeoutMs;
  }

  const trimmed = value.trim();
  const match = /^(\d+)(ms|s|m|h)?$/.exec(trimmed);
  if (!match) {
    throw new Error(`WORKER_TIMEOUT 格式不支持: ${value}`);
  }

  const amount = Number(match[1]);
  const unit = match[2] ?? "ms";
  switch (unit) {
    case "ms":
      return amount;
    case "s":
      return amount * 1000;
    case "m":
      return amount * 60 * 1000;
    case "h":
      return amount * 60 * 60 * 1000;
    default:
      return defaultWorkerTimeoutMs;
  }
}

export function readConfig(): MobileCodeConfig {
  if (!existsSync(configPath)) {
    throw new Error(`请先配置 Telegram 推送: ${configPath}`);
  }

  const mode = statSync(configPath).mode & 0o777;
  if ((mode & 0o077) !== 0) {
    throw new Error(`配置文件权限过宽,请执行: chmod 600 ${configPath}`);
  }

  const parsed = parseDotenv(readFileSync(configPath, "utf8"));
  const telegramBotToken = parsed.TELEGRAM_BOT_TOKEN;
  const telegramChatId = parsed.TELEGRAM_CHAT_ID;
  if (!telegramBotToken || !telegramChatId) {
    throw new Error(`配置缺少 TELEGRAM_BOT_TOKEN 或 TELEGRAM_CHAT_ID: ${configPath}`);
  }

  return {
    telegramBotToken,
    telegramChatId,
    workerTimeoutMs: parseDurationMs(parsed.WORKER_TIMEOUT),
    telegramProxy:
      parsed.TELEGRAM_PROXY ||
      parsed.HTTPS_PROXY ||
      parsed.HTTP_PROXY ||
      parsed.ALL_PROXY ||
      null,
  };
}

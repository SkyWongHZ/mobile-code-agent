import { existsSync, readFileSync, statSync } from "node:fs";
import { configPath } from "./paths.js";

export interface MobileCodeConfig {
  telegramBotToken: string;
  telegramChatId: string;
  telegramProxy: string | null;
  feishuAppId: string;
  feishuAppSecret: string;
  feishuChatId: string;
  // null = all configured channels; otherwise the explicit allowlist.
  notifyChannels: string[] | null;
  // Default execution backend when --backend is not passed. Validated in cli.
  defaultBackend: string;
  workerTimeoutMs: number;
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

// Channels that have their config present (regardless of NOTIFY_CHANNELS).
export function configuredChannels(config: MobileCodeConfig): string[] {
  const names: string[] = [];
  if (config.telegramBotToken && config.telegramChatId) {
    names.push("telegram");
  }
  if (config.feishuAppId && config.feishuAppSecret && config.feishuChatId) {
    names.push("feishu");
  }
  return names;
}

// Effective channels = configured ∩ (NOTIFY_CHANNELS or all).
export function effectiveChannels(config: MobileCodeConfig): string[] {
  const configured = configuredChannels(config);
  if (!config.notifyChannels) {
    return configured;
  }
  return configured.filter((name) => config.notifyChannels?.includes(name));
}

export function readConfig(): MobileCodeConfig {
  if (!existsSync(configPath)) {
    throw new Error(`请先配置 mobile-code 推送通道: ${configPath}`);
  }

  const mode = statSync(configPath).mode & 0o777;
  if ((mode & 0o077) !== 0) {
    throw new Error(`配置文件权限过宽,请执行: chmod 600 ${configPath}`);
  }

  const parsed = parseDotenv(readFileSync(configPath, "utf8"));
  const telegramBotToken = parsed.TELEGRAM_BOT_TOKEN ?? "";
  const telegramChatId = parsed.TELEGRAM_CHAT_ID ?? "";
  const feishuAppId = parsed.FEISHU_APP_ID ?? "";
  const feishuAppSecret = parsed.FEISHU_APP_SECRET ?? "";
  const feishuChatId = parsed.FEISHU_CHAT_ID ?? "";

  const notifyChannels = parsed.NOTIFY_CHANNELS
    ? parsed.NOTIFY_CHANNELS.split(",")
        .map((name) => name.trim().toLowerCase())
        .filter(Boolean)
    : null;

  const config: MobileCodeConfig = {
    telegramBotToken,
    telegramChatId,
    telegramProxy:
      parsed.TELEGRAM_PROXY ||
      parsed.HTTPS_PROXY ||
      parsed.HTTP_PROXY ||
      parsed.ALL_PROXY ||
      null,
    feishuAppId,
    feishuAppSecret,
    feishuChatId,
    notifyChannels,
    defaultBackend: (parsed.DEFAULT_BACKEND || "claude").trim().toLowerCase(),
    workerTimeoutMs: parseDurationMs(parsed.WORKER_TIMEOUT),
  };

  // Relaxed validation: at least one *effective* channel must be configured.
  // This runs in both the foreground (cli.ts pre-check) and the worker, so a
  // zero-channel config fails the run synchronously instead of silently.
  if (effectiveChannels(config).length === 0) {
    throw new Error(
      `请先配置至少一个推送通道(TELEGRAM_BOT_TOKEN+TELEGRAM_CHAT_ID 或 FEISHU_APP_ID+FEISHU_APP_SECRET+FEISHU_CHAT_ID): ${configPath}`,
    );
  }

  return config;
}

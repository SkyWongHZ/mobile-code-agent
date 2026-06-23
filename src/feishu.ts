import nodeFetch from "node-fetch";
import type { Notifier } from "./notify.js";
import { TRUNCATE_SUFFIX, truncateBytes } from "./notify.js";

const feishuBaseUrl = "https://open.feishu.cn";

// node-fetch v2 on newer Node (v24) intermittently fails to drain Feishu's gzip
// response body with "Premature close". Requesting an identity (uncompressed)
// response sidesteps the broken gunzip path. See feishu.ts send/token below.
const feishuFetchHeaders = { "Accept-Encoding": "identity" } as const;

// Feishu text message limit is ~30KB on content.text (UTF-8 bytes).
const feishuLimitBytes = 30000;
const tokenRefreshSkewMs = 5 * 60 * 1000;

interface CachedToken {
  token: string;
  expiresAtMs: number;
}

const tokenCache = new Map<string, CachedToken>();

interface FeishuApiResponse {
  code?: number;
  msg?: string;
  tenant_access_token?: string;
  expire?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readFeishuJson(
  response: Awaited<ReturnType<typeof nodeFetch>>,
): Promise<FeishuApiResponse> {
  return (await response.json().catch(() => ({}))) as FeishuApiResponse;
}

export class FeishuNotifier implements Notifier {
  readonly name = "feishu";

  constructor(
    private readonly appId: string,
    private readonly appSecret: string,
    private readonly chatId: string,
  ) {}

  private async getTenantAccessToken(): Promise<string> {
    const cached = tokenCache.get(this.appId);
    if (cached && Date.now() < cached.expiresAtMs) {
      return cached.token;
    }

    const response = await nodeFetch(
      `${feishuBaseUrl}/open-apis/auth/v3/tenant_access_token/internal`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", ...feishuFetchHeaders },
        body: JSON.stringify({
          app_id: this.appId,
          app_secret: this.appSecret,
        }),
      },
    );
    const data = await readFeishuJson(response);
    if (!response.ok || data.code !== 0 || !data.tenant_access_token) {
      throw new Error(
        `feishu token rejected: code=${data.code ?? response.status} msg=${data.msg ?? response.statusText}`,
      );
    }

    const expireMs = Math.max(0, (data.expire ?? 0) * 1000 - tokenRefreshSkewMs);
    tokenCache.set(this.appId, {
      token: data.tenant_access_token,
      expiresAtMs: Date.now() + expireMs,
    });
    return data.tenant_access_token;
  }

  async send(body: string): Promise<void> {
    const text = truncateBytes(body, feishuLimitBytes, TRUNCATE_SUFFIX);

    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let permanent = false;
      try {
        const token = await this.getTenantAccessToken();
        const response = await nodeFetch(
          `${feishuBaseUrl}/open-apis/im/v1/messages?receive_id_type=chat_id`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
              ...feishuFetchHeaders,
            },
            body: JSON.stringify({
              receive_id: this.chatId,
              msg_type: "text",
              content: JSON.stringify({ text }),
            }),
          },
        );
        const data = await readFeishuJson(response);
        if (response.ok && data.code === 0) {
          return;
        }
        lastError = new Error(
          `feishu rejected: code=${data.code ?? response.status} msg=${data.msg ?? response.statusText}`,
        );
        if (isAuthError(response.status, data.code)) {
          // Stale/invalid token: drop it so the next attempt refetches.
          tokenCache.delete(this.appId);
        } else {
          // Logical error (bad chat_id, no permission, …): retrying won't help,
          // and the token is still valid — keep it cached, stop retrying.
          permanent = true;
        }
      } catch (error) {
        // Transport/network error: token (if any) is still valid; just retry.
        lastError = error;
      }
      if (permanent) {
        break;
      }
      await sleep(500 * 2 ** attempt);
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}

// HTTP 401 or known Feishu tenant-access-token error codes → token needs refresh.
function isAuthError(status: number, code: number | undefined): boolean {
  return status === 401 || code === 99991663 || code === 99991661 || code === 99991664;
}

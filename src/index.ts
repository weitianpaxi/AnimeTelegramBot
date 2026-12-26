import { Env, TelegramUpdate } from "./types";
import { handleMessage } from "./handlers/message";
import { handleCallback } from "./handlers/callback";
import { getPlayDomain, handleStreamRequest, handlePlayRequest, handleTsSegmentRequest } from "./handlers/stream";
import { handleMcpRequest, isMcpConfigured } from "./mcp/protocol";
import { SubscriptionScheduler } from "./services/scheduler";
import { timingSafeEqual } from "./utils/security";

type WorkerEnv = Env & {
  TG_WEBHOOK_SECRET?: string;
  STREAM_SECRET?: string;
};

function extractAdminSecret(request: Request, url: URL): string {
  const headerSecret = request.headers.get("X-Admin-Secret");
  if (headerSecret) {
    return headerSecret;
  }
  const authHeader = request.headers.get("Authorization") || "";
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  if (bearerMatch) {
    return bearerMatch[1];
  }
  return url.searchParams.get("secret") || "";
}

async function isAuthorizedAdmin(request: Request, url: URL, env: WorkerEnv): Promise<boolean> {
  if (!env.TG_BOT_TOKEN) return false;
  const provided = extractAdminSecret(request, url);
  return timingSafeEqual(provided, env.TG_BOT_TOKEN);
}

async function runInBackground(ctx: ExecutionContext | undefined, task: Promise<void>): Promise<void> {
  const guarded = task.catch((err) => {
    console.error("Async webhook task error:", err);
  });
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(guarded);
    return;
  }
  await guarded;
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const detectedHost = url.host || request.headers.get("host") || "";

    // 1. Direct streaming proxy endpoint (with Range support for IINA / nPlayer)
    if (url.pathname === "/stream") {
      return handleStreamRequest(request, env);
    }

    // 2. Interactive player jump / web playback endpoint
    if (url.pathname === "/play") {
      return handlePlayRequest(request, env);
    }

    // 3. TS segment proxy endpoint (for HLS m3u8 chunks forwarding)
    if (url.pathname === "/ts") {
      return handleTsSegmentRequest(request, env);
    }

    // 4. Safe webhook setup helper (requires admin secret matching TG_BOT_TOKEN)
    if (url.pathname === "/setwebhook") {
      if (await isAuthorizedAdmin(request, url, env)) {
        const { TelegramService } = await import("./services/telegram");
        const tg = new TelegramService(env.TG_BOT_TOKEN);
        const webhookUrl = url.searchParams.get("url") || `https://${detectedHost}/webhook`;
        const res = await tg.setWebhook(webhookUrl, env.TG_WEBHOOK_SECRET);
        return new Response(JSON.stringify({ target: webhookUrl, result: res }, null, 2), {
          headers: { "Content-Type": "application/json; charset=utf-8" },
        });
      }
      return new Response("Unauthorized", { status: 401 });
    }

    // 5. Safe webhook inspection helper
    if (url.pathname === "/webhookinfo") {
      if (await isAuthorizedAdmin(request, url, env)) {
        const { TelegramService } = await import("./services/telegram");
        const tg = new TelegramService(env.TG_BOT_TOKEN);
        const info = await tg.getWebhookInfo();
        return new Response(JSON.stringify(info, null, 2), {
          headers: { "Content-Type": "application/json; charset=utf-8" },
        });
      }
      return new Response("Unauthorized", { status: 401 });
    }

    // 6. Remote MCP 2025-03-26 Streamable HTTP endpoint (strictly before Telegram POST fallback)
    if (url.pathname === "/mcp") {
      return handleMcpRequest(request, env, detectedHost);
    }

    // 7. Unified API Info & Health check endpoint (GET /, /status, /api)
    if (url.pathname === "/" || url.pathname === "/status" || url.pathname === "/api") {
      if (request.method !== "POST") {
        const playHost = getPlayDomain(env, null, detectedHost) || detectedHost;

        return new Response(
          JSON.stringify(
            {
              status: "online",
              service: "115 Anime Telegram Bot API",
              version: "2.0.0",
              mcpEnabled: isMcpConfigured(env),
              timestamp: new Date().toISOString(),
              host: detectedHost,
              endpoints: {
                api: `https://${detectedHost}/`,
                webhook: `https://${detectedHost}/webhook`,
                mcp: `https://${detectedHost}/mcp`,
                play: `https://${playHost}/play`,
                stream: `https://${playHost}/stream`,
                status: `https://${detectedHost}/status`,
              },
            },
            null,
            2
          ),
          {
            status: 200,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          }
        );
      }
    }

    // Telegram webhook handler (POST / or POST /webhook)
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    if (env.TG_WEBHOOK_SECRET) {
      const secretHeader = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
      const isSecretValid = await timingSafeEqual(secretHeader, env.TG_WEBHOOK_SECRET);
      if (!isSecretValid) {
        return new Response("Unauthorized", { status: 401 });
      }
    }

    try {
      const update = (await request.json()) as TelegramUpdate;
      if (!update || typeof update !== "object") {
        return new Response("OK", { status: 200 });
      }

      if (update.callback_query) {
        await runInBackground(ctx, handleCallback(update.callback_query, env, detectedHost, ctx));
        return new Response("OK", { status: 200 });
      }

      if (update.message) {
        await runInBackground(ctx, handleMessage(update.message, env, detectedHost, ctx));
        return new Response("OK", { status: 200 });
      }

      if (update.edited_message) {
        await runInBackground(ctx, handleMessage(update.edited_message, env, detectedHost, ctx));
        return new Response("OK", { status: 200 });
      }

      return new Response("OK", { status: 200 });
    } catch (err: any) {
      console.error("Error processing webhook update:", err);
      return new Response("OK", { status: 200 });
    }
  },

  /**
   * Cloudflare Workers Cron Trigger Handler (runs every 4 hours; sends daily/weekly digests at 20:00 Asia/Shanghai)
   */
  async scheduled(event: ScheduledEvent, env: WorkerEnv, ctx: ExecutionContext): Promise<void> {
    console.log(`[Cron] Scheduled trigger fired at ${new Date().toISOString()} (cron: ${event.cron})`);
    ctx.waitUntil(SubscriptionScheduler.runScheduled(env, event.cron));
  },
};

import { Env, TelegramUpdate } from "./types";
import { handleMessage } from "./handlers/message";
import { handleCallback } from "./handlers/callback";
import { handleStreamRequest, handlePlayRequest, handleTsSegmentRequest } from "./handlers/stream";
import { SubscriptionScheduler } from "./services/scheduler";
import { StorageService } from "./services/storage";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    const detectedHost = request.headers.get("x-forwarded-host") || request.headers.get("host") || url.host;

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

    // 4. Safe webhook setup helper (requires secret=TG_BOT_TOKEN)
    if (url.pathname === "/setwebhook") {
      const secret = url.searchParams.get("secret");
      if (secret === env.TG_BOT_TOKEN) {
        const { TelegramService } = await import("./services/telegram");
        const tg = new TelegramService(env.TG_BOT_TOKEN);
        const webhookUrl = url.searchParams.get("url") || `https://${detectedHost}/webhook`;
        const res = await tg.setWebhook(webhookUrl);
        return new Response(JSON.stringify({ target: webhookUrl, result: res }, null, 2), {
          headers: { "Content-Type": "application/json; charset=utf-8" },
        });
      }
      return new Response("Unauthorized", { status: 401 });
    }

    // 5. Safe webhook inspection helper
    if (url.pathname === "/webhookinfo") {
      const secret = url.searchParams.get("secret");
      if (secret === env.TG_BOT_TOKEN) {
        const { TelegramService } = await import("./services/telegram");
        const tg = new TelegramService(env.TG_BOT_TOKEN);
        const info = await tg.getWebhookInfo();
        return new Response(JSON.stringify(info, null, 2), {
          headers: { "Content-Type": "application/json; charset=utf-8" },
        });
      }
      return new Response("Unauthorized", { status: 401 });
    }

    // 6. Unified API Info & Health check endpoint (GET /, /status, /api)
    if (url.pathname === "/" || url.pathname === "/status" || url.pathname === "/api") {
      if (request.method !== "POST") {
        const isApiHost = detectedHost.includes("api.weitianshu.me");
        const playHost = isApiHost ? "play.weitianshu.me" : detectedHost;

        return new Response(
          JSON.stringify(
            {
              status: "online",
              service: "115 Anime Telegram Bot API",
              version: "1.5.0",
              timestamp: new Date().toISOString(),
              host: detectedHost,
              endpoints: {
                api: `https://${detectedHost}/`,
                webhook: `https://${detectedHost}/webhook`,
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

    try {
      const storage = new StorageService(env.CONFIG_KV);
      ctx.waitUntil(storage.updateWorkerDomainIfEmpty(detectedHost));

      const update = (await request.json()) as TelegramUpdate;

      if (update.callback_query) {
        ctx.waitUntil(handleCallback(update.callback_query, env, detectedHost, ctx));
        return new Response("OK", { status: 200 });
      }

      if (update.message) {
        ctx.waitUntil(handleMessage(update.message, env, detectedHost, ctx));
        return new Response("OK", { status: 200 });
      }

      if (update.edited_message) {
        ctx.waitUntil(handleMessage(update.edited_message, env, detectedHost, ctx));
        return new Response("OK", { status: 200 });
      }

      return new Response("OK", { status: 200 });
    } catch (err: any) {
      console.error("Error processing webhook update:", err);
      return new Response(`Error: ${err.message || String(err)}`, { status: 500 });
    }
  },

  /**
   * Cloudflare Workers Cron Trigger Handler (runs every 12 hours)
   */
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    console.log(`[Cron] Scheduled trigger fired at ${new Date().toISOString()} (cron: ${event.cron})`);
    ctx.waitUntil(SubscriptionScheduler.runCheck(env));
  },
};

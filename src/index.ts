import { Env, TelegramUpdate } from "./types";
import { handleMessage } from "./handlers/message";
import { handleCallback } from "./handlers/callback";
import { SubscriptionScheduler } from "./services/scheduler";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // Health check and root info
    if (request.method !== "POST") {
      return new Response(
        JSON.stringify({
          status: "online",
          service: "115 Anime Telegram Bot",
          version: "1.2.0",
          timestamp: new Date().toISOString(),
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      );
    }

    try {
      const update = (await request.json()) as TelegramUpdate;

      if (update.callback_query) {
        ctx.waitUntil(handleCallback(update.callback_query, env));
        return new Response("OK", { status: 200 });
      }

      if (update.message) {
        ctx.waitUntil(handleMessage(update.message, env));
        return new Response("OK", { status: 200 });
      }

      if (update.edited_message) {
        ctx.waitUntil(handleMessage(update.edited_message, env));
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


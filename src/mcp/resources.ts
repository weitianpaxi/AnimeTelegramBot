import { AgentProfileService } from "../services/agentProfile";
import { StorageService } from "../services/storage";
import { SubscriptionService } from "../services/subscription";
import {
  diagnoseSubscriptions,
  getShanghaiDateParts,
} from "../services/subscriptionDigest";
import type { McpResourceDefinition, McpToolContext } from "../types";

export const MCP_RESOURCES: McpResourceDefinition[] = [
  {
    uri: "anime://status",
    name: "System Status",
    description:
      "Safe live status of the 115 Anime worker, configured directories, source strategy, and subscription counts (never includes cookies or secrets).",
    mimeType: "application/json",
  },
  {
    uri: "anime://profile",
    name: "Agent Taste Profile",
    description:
      "Current Agent观影品味档案 (favorite/disliked genres, score threshold, preferred quality/language/subgroups, auto-subscribe policy).",
    mimeType: "application/json",
  },
  {
    uri: "anime://subscriptions",
    name: "Anime Subscriptions",
    description:
      "All anime tracking subscriptions annotated with live unhealthy status flags.",
    mimeType: "application/json",
  },
  {
    uri: "anime://digest/weekly",
    name: "Weekly Tracking Digest",
    description:
      "7-day rolling subscription activity events and cache-only subscription diagnostics (missing episodes, pending organize backlog, health).",
    mimeType: "application/json",
  },
];

export async function readMcpResource(
  uri: string,
  ctx: McpToolContext
): Promise<{ uri: string; mimeType: string; text: string } | null> {
  const kv = ctx.env.CONFIG_KV;

  if (uri === "anime://status") {
    const storage = new StorageService(kv);
    const subService = new SubscriptionService(kv);
    const [config, allSubs] = await Promise.all([
      storage.getUserConfig(),
      subService.getAllSubscriptions(),
    ]);
    const nowMs = Date.now();
    const active = allSubs.filter((s) => s.status === "active").length;
    const paused = allSubs.filter((s) => s.status === "paused").length;
    const finished = allSubs.filter((s) => s.status === "finished").length;
    const unhealthy = allSubs.filter((s) =>
      SubscriptionService.isSubscriptionUnhealthy(s, nowMs)
    ).length;

    const payload = {
      u115Configured: Boolean(config?.cookie && config.cookie.trim().length > 0),
      userName: config?.user_name || null,
      animeRootPath: config?.anime_root_path || null,
      animeRootCid: config?.anime_root_cid || null,
      magnetRootPath: config?.magnet_root_path || null,
      magnetRootCid: config?.magnet_root_cid || null,
      preferredSource: config?.preferred_source || "auto",
      workerDomain: config?.worker_domain || null,
      detectedHost: ctx.detectedHost || null,
      telegramConfigured: Boolean(
        ctx.env.TG_BOT_TOKEN && ctx.env.TG_BOT_TOKEN.trim().length > 0
      ),
      updatedAt: config?.updated_at || null,
      subscriptions: {
        total: allSubs.length,
        active,
        paused,
        finished,
        unhealthy,
      },
    };

    return {
      uri,
      mimeType: "application/json",
      text: JSON.stringify(payload, null, 2),
    };
  }

  if (uri === "anime://profile") {
    const profileService = new AgentProfileService(kv);
    const profile = await profileService.getProfile();
    return {
      uri,
      mimeType: "application/json",
      text: JSON.stringify(profile, null, 2),
    };
  }

  if (uri === "anime://subscriptions") {
    const subService = new SubscriptionService(kv);
    const allSubs = await subService.getAllSubscriptions();
    const nowMs = Date.now();
    const subscriptions = allSubs.map((sub) => ({
      ...sub,
      unhealthy: SubscriptionService.isSubscriptionUnhealthy(sub, nowMs),
    }));
    const payload = {
      count: subscriptions.length,
      subscriptions,
    };
    return {
      uri,
      mimeType: "application/json",
      text: JSON.stringify(payload, null, 2),
    };
  }

  if (uri === "anime://digest/weekly") {
    const now = new Date();
    const parts = getShanghaiDateParts(now);
    const subService = new SubscriptionService(kv);
    const [allSubs, events] = await Promise.all([
      subService.getAllSubscriptions(),
      subService.getActivityEvents(parts.weekStartIso),
    ]);
    const diagnostics = await diagnoseSubscriptions(allSubs, kv, now, {
      fetchBangumi: true,
      maxBangumiFetches: 0,
    });

    const payload = {
      weekKey: parts.weekKey,
      dateStr: parts.dateStr,
      weekStartIso: parts.weekStartIso,
      generatedAt: now.toISOString(),
      summary: {
        total: allSubs.length,
        active: allSubs.filter((s) => s.status === "active").length,
        paused: allSubs.filter((s) => s.status === "paused").length,
        finished: allSubs.filter((s) => s.status === "finished").length,
        unhealthy: diagnostics.filter((d) => d.unhealthy).length,
        missingShows: diagnostics.filter(
          (d) => d.subscription.status === "active" && d.missingEpisodes.length > 0
        ).length,
        pendingOrganize: diagnostics.reduce((acc, d) => acc + d.pendingCount, 0),
      },
      events,
      diagnostics,
    };

    return {
      uri,
      mimeType: "application/json",
      text: JSON.stringify(payload, null, 2),
    };
  }

  return null;
}

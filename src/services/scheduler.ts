import { CheckSubResult, Env } from "../types";
import { StorageService } from "./storage";
import { SubscriptionService } from "./subscription";
import { TelegramService } from "./telegram";
import { U115Client } from "./u115";
import { searchAnimeResources } from "./aggregator";
import { AnimeRelease } from "../types/anime";

export class SubscriptionScheduler {
  /**
   * Main entry for scheduled or manual subscription check.
   */
  static async runCheck(
    env: Env,
    manualNotifyChatId?: number | string
  ): Promise<CheckSubResult> {
    const tg = new TelegramService(env.TG_BOT_TOKEN);
    const storage = new StorageService(env.CONFIG_KV);
    const subService = new SubscriptionService(env.CONFIG_KV);
    const targetChatId = manualNotifyChatId || env.TG_ADMIN_ID;

    const result: CheckSubResult = {
      total: 0,
      checked: 0,
      updated: 0,
      newEpisodesCount: 0,
      details: [],
    };

    // 1. Check user config & 115 login status
    const config = await storage.getUserConfig();
    if (!config || !config.cookie) {
      console.warn("[Scheduler] No 115 user config found.");
      if (targetChatId) {
        await tg.sendMessage(
          targetChatId,
          "⚠️ *新番定时追更提示*：尚未登录 115 网盘，请先发送 `/login` 扫码绑定！"
        );
      }
      return result;
    }

    const client = new U115Client(config.cookie);
    const userInfo = await client.getUserInfo();
    if (!userInfo) {
      console.warn("[Scheduler] 115 cookie is expired or invalid.");
      if (targetChatId) {
        await tg.sendMessage(
          targetChatId,
          "⚠️ *新番定时追更告警*：115 登录凭证已失效，自动追更已暂停，请发送 `/login` 重新扫码登录！"
        );
      }
      return result;
    }

    // 2. Fetch all active subscriptions
    const allSubs = await subService.getAllSubscriptions();
    result.total = allSubs.length;

    const activeSubs = allSubs.filter((s) => s.status === "active");
    if (activeSubs.length === 0) {
      console.log("[Scheduler] No active subscriptions to check.");
      return result;
    }

    const rootCid = config.anime_root_cid || "0";
    const nowIso = new Date().toISOString();

    for (const sub of activeSubs) {
      result.checked += 1;
      try {
        console.log(`[Scheduler] Checking updates for 《${sub.officialTitle}》 (Season ${sub.season})...`);

        // Search anime resources across Mikan & DMHY
        const searchRes = await searchAnimeResources({
          name: sub.animeName,
          subgroup: sub.subgroup,
          source: sub.source || config.preferred_source || "auto",
        });

        // Filter for new single episodes not yet downloaded
        const newEpisodesMap = new Map<number, AnimeRelease>();

        for (const item of searchRes.releases) {
          if (item.isBatch || !item.episodes || item.episodes.length === 0) continue;
          const ep = item.episodes[0];
          // Check if already in downloaded list
          if (sub.downloadedEpisodes.includes(ep)) continue;

          // Pick the best match for this episode
          if (!newEpisodesMap.has(ep)) {
            newEpisodesMap.set(ep, item);
          }
        }

        const newEpisodes = Array.from(newEpisodesMap.values()).sort(
          (a, b) => (a.episodes[0] || 0) - (b.episodes[0] || 0)
        );

        if (newEpisodes.length > 0) {
          console.log(
            `[Scheduler] Found ${newEpisodes.length} new episodes for 《${sub.officialTitle}》: ${newEpisodes.map((e) => `E${e.episodes[0]}`).join(", ")}`
          );

          // 1. Ensure target directory
          const targetCid =
            sub.targetCid ||
            (await client.ensureAnimeDir(sub.officialTitle, sub.season, rootCid));

          // 2. Push offline tasks
          const magnets = newEpisodes.map((e) => e.magnet);
          const pushRes = await client.addOfflineTasks(magnets, targetCid);

          if (pushRes.state) {
            // Wait for 115 instant cache and organize
            try {
              await new Promise((resolve) => setTimeout(resolve, 2000));
              await client.organizeSeasonDir(
                sub.animeName,
                sub.season,
                targetCid,
                rootCid,
                sub.officialTitle
              );
            } catch (orgErr) {
              console.warn("[Scheduler] Auto-organize failed:", orgErr);
            }

            // Update subscription state
            const newlyDownloadedEps = newEpisodes
              .map((e) => e.episodes[0])
              .filter((ep): ep is number => typeof ep === "number");

            sub.downloadedEpisodes = Array.from(
              new Set([...sub.downloadedEpisodes, ...newlyDownloadedEps])
            ).sort((a, b) => a - b);

            sub.lastDownloadedAt = nowIso;
            sub.targetCid = targetCid;

            // Check if anime is fully finished
            if (sub.totalEps && sub.downloadedEpisodes.length >= sub.totalEps) {
              sub.status = "finished";
            }

            result.updated += 1;
            result.newEpisodesCount += newlyDownloadedEps.length;

            const epListStr = newlyDownloadedEps
              .map((e) => String(e).padStart(2, "0"))
              .join(", ");

            result.details.push(`《${sub.officialTitle}》: 第 ${epListStr} 集`);

            // Send notification to Telegram
            if (targetChatId) {
              const saveDir = sub.targetPath
                ? `${sub.targetPath}`
                : `/${sub.officialTitle}/Season ${sub.season}/`;

              const finishedTip =
                sub.status === "finished"
                  ? `\n🎊 *全剧已完结*：共 ${sub.totalEps} 集已全部下载归档完毕！`
                  : "";

              await tg.sendMessage(
                targetChatId,
                `🎉 *新番更新自动推送！*\n\n` +
                  `🎬 *作品*：《${sub.officialTitle}》 (Season ${sub.season})\n` +
                  `📺 *新集数*：第 *${epListStr}* 集\n` +
                  `🏷️ *字幕组*：${sub.subgroup || "多源适配"}\n` +
                  `📁 *保存目录*：\`${saveDir}\`\n` +
                  `✨ *状态*：已自动推送到 115 并完成 Emby/Infuse 规范重命名！${finishedTip}\n\n` +
                  `电视端海报墙刷新后即可直接开始播放！`
              );
            }
          }
        }

        sub.lastCheckedAt = nowIso;
        await subService.updateSubscription(sub);
      } catch (subErr) {
        console.error(`[Scheduler] Error checking 《${sub.officialTitle}》:`, subErr);
      }
    }

    return result;
  }
}

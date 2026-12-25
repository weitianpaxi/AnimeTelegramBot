import { Env, LangPreference, QualityPreference } from "../../types";
import { StorageService } from "../../services/storage";
import { computeWeekdayFromDate, SubscriptionService } from "../../services/subscription";
import { escapeHtml, TelegramService } from "../../services/telegram";
import { U115Client } from "../../services/u115";
import { SearchSessionService } from "../../services/searchSession";
import { detectSubtitleLangTag, normalizeQuality } from "../../utils/parser";
import { renderClusterSelectionCard, renderEpisodePicker } from "../card";
import { ensureCompactSubscriptionKeyboard, syncSubscriptionEpisodesOnAdd } from "./subscription";
import {
  analyzeOfflinePushResult,
  DeleteActionPayload,
  formatOfflinePushSummaryText,
  SubQuickActionPayload,
} from "../magnetShared";

export async function handleSelClsCallback(
  tg: TelegramService,
  storage: StorageService,
  env: Env,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const parts = data.replace("sel_cls:", "").split(":");
  const sessionId = parts[0];
  const clusterId = parts[1];
  const session = await SearchSessionService.getSession(env.CONFIG_KV, sessionId);

  if (!session) {
    await tg.answerCallbackQuery(callbackId, "❌ 该搜索会话已过期，请重新发起搜索", true);
    return;
  }

  const cluster = session.clusters.find((c) => c.clusterId === clusterId);
  if (!cluster) {
    await tg.answerCallbackQuery(callbackId, "❌ 未找到对应版本资源", true);
    return;
  }

  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
    return;
  }

  await tg.answerCallbackQuery(callbackId, `📦 正在推送【${cluster.groupName}】版本...`);

  const client = new U115Client(config.cookie);
  const rootCid = config.anime_root_cid || "0";
  const rootPath = config.anime_root_path || "";
  const targetCid = await client.ensureAnimeDir(session.officialTitle, session.season, rootCid);
  const magnets = cluster.releases.map((r) => r.magnet);
  const pushRes = await client.addOfflineTasks(magnets, targetCid);
  const analysis = analyzeOfflinePushResult(pushRes, magnets.length);

  const savePathDisplay = rootPath
    ? `${rootPath}/${session.officialTitle}/Season ${session.season}/`
    : `/${session.officialTitle}/Season ${session.season}/`;

  if (analysis.overallOk) {
    if (chatId && messageId) {
      const pushedEpisodes = Array.from(
        new Set(
          cluster.releases
            .flatMap((r) => r.episodes)
            .filter((n) => typeof n === "number" && Number.isFinite(n) && n > 0)
        )
      ).sort((a, b) => a - b);
      const normQuality = normalizeQuality(cluster.quality);
      const preferredQuality: QualityPreference = normQuality === "other" ? "any" : normQuality;
      const preferredLang: LangPreference =
        cluster.releases[0]?.langTag ??
        detectSubtitleLangTag(cluster.releases[0]?.rawTitle || "", cluster.lang);

      const subActionId = await storage.saveActionSession<SubQuickActionPayload>({
        cid: targetCid,
        animeName: session.animeName,
        officialTitle: session.officialTitle,
        japaneseName: session.originalTitle,
        subgroup: cluster.groupName,
        season: session.season,
        totalEps: session.totalEps,
        subjectId: session.subjectId,
        airDate: session.airDate,
        preferredQuality,
        preferredLang,
        pushedEpisodes,
      });

      const delActionId = await storage.saveActionSession<DeleteActionPayload>({
        cid: targetCid,
        name: session.officialTitle,
        officialTitle: session.officialTitle,
        season: session.season,
      });

      const heading = analysis.allAlreadyExists
        ? `✅ <b>【${escapeHtml(cluster.groupName)}】版本任务已存在于 115 离线队列！</b>`
        : `✅ <b>【${escapeHtml(cluster.groupName)}】版本已推送到 115 网盘！</b>`;
      const summaryNote = formatOfflinePushSummaryText(analysis, magnets.length);

      await tg.editMessageText(
        chatId,
        messageId,
        `${heading}\n\n` +
          `🎬 <b>作品</b>：《${escapeHtml(session.officialTitle)}》 (Season ${session.season})\n` +
          `🏷️ <b>字幕组</b>：${escapeHtml(cluster.groupName)}\n` +
          `📺 <b>画质语言</b>：${escapeHtml(cluster.quality)} • ${escapeHtml(cluster.lang)}\n` +
          `📁 <b>保存目录</b>：<code>${escapeHtml(savePathDisplay)}</code>\n` +
          `🔢 <b>推送数量</b>：${magnets.length} 个任务 (${escapeHtml(cluster.totalSizeFormatted)})` +
          `${summaryNote}\n\n` +
          `电视端挂载（Infuse / Emby / Kodi）刷新后即可直接播放！`,
        {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: "🔔 订阅此版本追更",
                  callback_data: `sub_q:${subActionId}`,
                },
                {
                  text: "🗑️ 撤销/删除",
                  callback_data: `ask_del:${delActionId}`,
                },
              ],
            ],
          },
        }
      );
    }

    // Auto organize in background only when push succeeded
    try {
      await new Promise((r) => setTimeout(r, 2500));
      await client.organizeSeasonDir(
        session.animeName,
        session.season,
        targetCid,
        rootCid,
        session.officialTitle
      );
    } catch {}
  } else if (chatId && messageId) {
    await tg.editMessageText(
      chatId,
      messageId,
      `❌ <b>推送离线任务失败</b>：${escapeHtml(analysis.firstError || pushRes.error_msg || "未知错误")}\n\n请检查 115 空间是否充足。`,
      { parse_mode: "HTML" }
    );
  }
}

export async function handleEpMenuCallback(
  tg: TelegramService,
  env: Env,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const parts = data.replace("ep_menu:", "").split(":");
  const sessionId = parts[0];
  const clusterId = parts[1];
  const session = await SearchSessionService.getSession(env.CONFIG_KV, sessionId);

  if (!session) {
    await tg.answerCallbackQuery(callbackId, "❌ 该搜索会话已过期，请重新发起搜索", true);
    return;
  }

  const { text, inline_keyboard } = renderEpisodePicker(session, clusterId);
  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard },
    });
  }
  await tg.answerCallbackQuery(callbackId);
}

export async function handlePickEpCallback(
  tg: TelegramService,
  storage: StorageService,
  env: Env,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const parts = data.replace("pick_ep:", "").split(":");
  const sessionId = parts[0];
  const clusterId = parts[1];
  const epNum = parseInt(parts[2], 10);
  const session = await SearchSessionService.getSession(env.CONFIG_KV, sessionId);

  if (!session) {
    await tg.answerCallbackQuery(callbackId, "❌ 该搜索会话已过期，请重新发起搜索", true);
    return;
  }

  const cluster = session.clusters.find((c) => c.clusterId === clusterId);
  const targetRel = cluster?.releases.find((r) => r.episodes.includes(epNum));
  if (!cluster || !targetRel) {
    await tg.answerCallbackQuery(callbackId, `❌ 未找到第 ${epNum} 集的资源`, true);
    return;
  }

  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
    return;
  }

  await tg.answerCallbackQuery(callbackId, `📦 正在推送第 ${epNum} 集...`);

  const client = new U115Client(config.cookie);
  const rootCid = config.anime_root_cid || "0";
  const rootPath = config.anime_root_path || "";
  const targetCid = await client.ensureAnimeDir(session.officialTitle, session.season, rootCid);
  const pushRes = await client.addOfflineTasks([targetRel.magnet], targetCid);
  const analysis = analyzeOfflinePushResult(pushRes, 1);

  const savePathDisplay = rootPath
    ? `${rootPath}/${session.officialTitle}/Season ${session.season}/`
    : `/${session.officialTitle}/Season ${session.season}/`;

  if (analysis.overallOk) {
    const heading = analysis.allAlreadyExists
      ? `✅ <b>第 ${String(epNum).padStart(2, "0")} 集已在 115 离线队列中！</b>`
      : `✅ <b>第 ${String(epNum).padStart(2, "0")} 集已推送到 115 网盘！</b>`;

    if (chatId && messageId) {
      await tg.editMessageText(
        chatId,
        messageId,
        `${heading}\n\n` +
          `🎬 <b>作品</b>：《${escapeHtml(session.officialTitle)}》 (Season ${session.season})\n` +
          `📺 <b>集数</b>：第 <b>${epNum}</b> 集\n` +
          `🏷️ <b>字幕组</b>：${escapeHtml(cluster.groupName)}\n` +
          `📁 <b>保存目录</b>：<code>${escapeHtml(savePathDisplay)}</code>\n\n` +
          `电视端挂载（Infuse / Emby）刷新后即可直接播放！`,
        {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: "🔢 继续挑选其它集数",
                  callback_data: `ep_menu:${sessionId}:${clusterId}`,
                },
                {
                  text: "🔙 返回版本列表",
                  callback_data: `back_cls:${sessionId}`,
                },
              ],
            ],
          },
        }
      );
    }

    try {
      await new Promise((r) => setTimeout(r, 2500));
      await client.organizeSeasonDir(
        session.animeName,
        session.season,
        targetCid,
        rootCid,
        session.officialTitle
      );
    } catch {}
  } else if (chatId && messageId) {
    await tg.editMessageText(
      chatId,
      messageId,
      `❌ <b>第 ${String(epNum).padStart(2, "0")} 集推送失败</b>：${escapeHtml(analysis.firstError || pushRes.error_msg || "未知错误")}\n\n请检查 115 空间或登录凭证后重试。`,
      {
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "🔢 返回选集",
                callback_data: `ep_menu:${sessionId}:${clusterId}`,
              },
              {
                text: "🔙 返回版本列表",
                callback_data: `back_cls:${sessionId}`,
              },
            ],
          ],
        },
      }
    );
  }
}

export async function handleSubClsCallback(
  tg: TelegramService,
  storage: StorageService,
  subService: SubscriptionService,
  env: Env,
  callbackId: string,
  chatId: number | string | undefined,
  data: string
): Promise<void> {
  const parts = data.replace("sub_cls:", "").split(":");
  const sessionId = parts[0];
  const clusterId = parts[1];
  const session = await SearchSessionService.getSession(env.CONFIG_KV, sessionId);

  if (!session) {
    await tg.answerCallbackQuery(callbackId, "❌ 该搜索会话已过期，请重新发起搜索", true);
    return;
  }

  const cluster = session.clusters.find((c) => c.clusterId === clusterId);
  if (!cluster) {
    await tg.answerCallbackQuery(callbackId, "❌ 未找到对应版本", true);
    return;
  }

  const config = await storage.getUserConfig();
  const client = config?.cookie ? new U115Client(config.cookie) : null;
  let targetCid = "";
  if (client) {
    try {
      const rootCid = config?.anime_root_cid || "0";
      targetCid = await client.ensureAnimeDir(session.officialTitle, session.season, rootCid);
    } catch (err) {
      console.warn("[sub_cls] Failed to resolve targetCid via ensureAnimeDir:", err);
      targetCid = "";
    }
  }

  const { downloadedEpisodes } = await syncSubscriptionEpisodesOnAdd(
    subService,
    client,
    session.officialTitle,
    session.season,
    targetCid,
    []
  );
  const airWeekday = computeWeekdayFromDate(session.airDate);
  const normQuality = normalizeQuality(cluster.quality);
  const preferredQuality: QualityPreference = normQuality === "other" ? "any" : normQuality;
  const preferredLang: LangPreference =
    cluster.releases[0]?.langTag ??
    detectSubtitleLangTag(cluster.releases[0]?.rawTitle || "", cluster.lang);

  const rootPath = config?.anime_root_path || "";
  const targetPath = rootPath
    ? `${rootPath}/${session.officialTitle}/Season ${session.season}/`
    : `/${session.officialTitle}/Season ${session.season}/`;

  const saved = await subService.addSubscription({
    animeName: session.animeName,
    officialTitle: session.officialTitle,
    japaneseName: session.originalTitle || undefined,
    subgroup: cluster.groupName,
    season: session.season,
    targetCid,
    targetPath,
    downloadedEpisodes,
    totalEps: session.totalEps,
    subjectId: session.subjectId,
    airDate: session.airDate,
    airWeekday,
    preferredQuality,
    preferredLang,
    source: config?.preferred_source || "auto",
    status: "active",
  });

  await tg.answerCallbackQuery(callbackId, `🎉 已成功订阅【${cluster.groupName}】！`);
  if (chatId) {
    const syncNote =
      downloadedEpisodes.length > 0
        ? `📦 <b>已同步进度</b>：检测到 ${downloadedEpisodes.length} 集\n`
        : "";
    const inline_keyboard = await ensureCompactSubscriptionKeyboard(
      [[{ text: "🔍 查看详情", callback_data: `sd:${saved.id}` }]],
      storage
    );
    await tg.sendMessage(
      chatId,
      `🔔 <b>《${escapeHtml(session.officialTitle)}》已开启追更！</b>\n\n` +
        `🏷️ <b>锁定字幕组</b>：${escapeHtml(cluster.groupName)}\n` +
        `📺 <b>画质</b>：${escapeHtml(cluster.quality)}\n` +
        `${syncNote}` +
        `📁 <b>保存目录</b>：<code>${escapeHtml(targetPath)}</code>\n\n` +
        `系统每 4 小时会自动在云端巡检并下载该字幕组发布的最新单集！`,
      {
        parse_mode: "HTML",
        reply_markup: { inline_keyboard },
      }
    );
  }
}

export async function handleBackClsCallback(
  tg: TelegramService,
  env: Env,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const sessionId = data.replace("back_cls:", "").trim();
  const session = await SearchSessionService.getSession(env.CONFIG_KV, sessionId);

  if (!session) {
    await tg.answerCallbackQuery(callbackId, "❌ 该搜索会话已过期，请重新发起搜索", true);
    return;
  }

  const { text, inline_keyboard } = renderClusterSelectionCard(session);
  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard },
    });
  }
  await tg.answerCallbackQuery(callbackId);
}

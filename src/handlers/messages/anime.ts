import { LangPreference, QualityPreference } from "../../types";
import { escapeHtml, TelegramService } from "../../services/telegram";
import { StorageService } from "../../services/storage";
import { U115Client } from "../../services/u115";
import { BangumiService } from "../../services/bangumi";
import { ReleaseClusterService } from "../../services/cluster";
import { SearchSessionService } from "../../services/searchSession";
import { searchAnimeResources } from "../../services/aggregator";
import { detectSubtitleLangTag, normalizeQuality } from "../../utils/parser";
import { renderClusterSelectionCard } from "../card";
import {
  analyzeOfflinePushResult,
  DeleteActionPayload,
  formatOfflinePushSummaryText,
  SubQuickActionPayload,
} from "../magnetShared";

export async function handleSearchCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string,
  name: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 <code>/login</code> 完成 115 扫码登录！", {
      parse_mode: "HTML",
    });
    return;
  }

  await tg.sendMessage(
    chatId,
    `🔍 正在通过 Bangumi 检索《<b>${escapeHtml(name)}</b>》的权威元数据与发布版本...`,
    { parse_mode: "HTML" }
  );

  let officialName = name;
  let originalTitle = "";
  let season = 1;
  let isMultiSeason = false;
  let subjectId: number | undefined;
  let airDate: string | undefined;
  let year: string | undefined;
  let totalEps: number | undefined;
  let score: number | undefined;

  try {
    const meta = await BangumiService.matchAnime(name, storage.getKv());
    if (meta) {
      officialName = meta.officialTitle;
      originalTitle = meta.name;
      season = meta.season;
      isMultiSeason = Boolean(meta.isMultiSeason);
      subjectId = meta.subjectId;
      airDate = meta.airDate || undefined;
      year = meta.year;
      totalEps = meta.totalEps;
      score = meta.score;
    }
  } catch (err) {
    console.warn("[Bangumi] Search meta match failed:", err);
  }

  const searchRes = await searchAnimeResources({
    name: officialName,
    japaneseName: originalTitle,
    rawQuery: name,
    source: config.preferred_source || "auto",
  });

  if (searchRes.releases.length === 0) {
    await tg.sendMessage(
      chatId,
      `❌ 未找到匹配《<b>${escapeHtml(name)}</b>》的有效资源，请尝试更换关键词。`,
      { parse_mode: "HTML" }
    );
    return;
  }

  const clusters = ReleaseClusterService.clusterReleases(searchRes.releases);
  if (clusters.length === 0) {
    await tg.sendMessage(chatId, `❌ 未能解析出有效版本，请稍后重试。`, {
      parse_mode: "HTML",
    });
    return;
  }

  const session = await SearchSessionService.saveSession(storage.getKv(), {
    animeName: name,
    officialTitle: officialName,
    originalTitle,
    season,
    isMultiSeason,
    subjectId,
    airDate,
    year,
    totalEps,
    score,
    clusters,
  });

  const { text, inline_keyboard } = renderClusterSelectionCard(session);
  await tg.sendMessage(chatId, text, {
    parse_mode: "HTML",
    reply_markup: { inline_keyboard },
  });
}

export async function handleDownloadCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string,
  name: string,
  group: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 <code>/login</code> 完成 115 扫码登录！", {
      parse_mode: "HTML",
    });
    return;
  }

  const groupTip = group ? ` (字幕组: <b>${escapeHtml(group)}</b>)` : "";
  await tg.sendMessage(chatId, `🔍 正在检索《<b>${escapeHtml(name)}</b>》${groupTip}...`, {
    parse_mode: "HTML",
  });

  let officialName = name;
  let originalTitle = "";
  let realSeason = 1;
  let isMultiSeason = false;
  let subjectId: number | undefined;
  let airDate: string | undefined;
  let year: string | undefined;
  let totalEps: number | undefined;
  let score: number | undefined;
  let bgmInfoText = "";

  try {
    const bgmMeta = await BangumiService.matchAnime(name, storage.getKv());
    if (bgmMeta) {
      officialName = bgmMeta.officialTitle;
      originalTitle = bgmMeta.name;
      realSeason = bgmMeta.season;
      isMultiSeason = Boolean(bgmMeta.isMultiSeason);
      subjectId = bgmMeta.subjectId;
      airDate = bgmMeta.airDate || undefined;
      year = bgmMeta.year;
      totalEps = bgmMeta.totalEps;
      score = bgmMeta.score;

      const yearText = year ? ` (${escapeHtml(year)})` : "";
      const epsText = totalEps ? `，全 ${totalEps} 集` : "";
      const seasonDisplay =
        realSeason > 1 ? ` Season ${realSeason}` : isMultiSeason ? ` Season 1` : "";
      bgmInfoText = `\n🏷️ <b>Bangumi 识别</b>：《${escapeHtml(officialName)}》${seasonDisplay}${yearText}${epsText}`;
    }
  } catch (err) {
    console.warn("[Bangumi] Match failed in handleDownloadCommand:", err);
  }

  const searchResult = await searchAnimeResources({
    name: officialName,
    japaneseName: originalTitle,
    rawQuery: name,
    subgroup: group,
    source: config.preferred_source || "auto",
  });

  const { releases: results, sourceUsed, totalSizeFormatted } = searchResult;

  if (results.length === 0) {
    await tg.sendMessage(
      chatId,
      `❌ 未找到匹配《<b>${escapeHtml(name)}</b>》${group ? ` (字幕组: ${escapeHtml(group)})` : ""} 的有效资源，请尝试缩短或更换关键词。`,
      { parse_mode: "HTML" }
    );
    return;
  }

  if (!group) {
    const clusters = ReleaseClusterService.clusterReleases(results);
    if (clusters.length > 1) {
      const session = await SearchSessionService.saveSession(storage.getKv(), {
        animeName: name,
        officialTitle: officialName,
        originalTitle,
        season: realSeason,
        isMultiSeason,
        subjectId,
        airDate,
        year,
        totalEps,
        score,
        clusters,
      });

      const { text, inline_keyboard } = renderClusterSelectionCard(session);
      await tg.sendMessage(chatId, text, {
        parse_mode: "HTML",
        reply_markup: { inline_keyboard },
      });
      return;
    }
  }

  const sizeText = totalSizeFormatted ? ` (约 <b>${escapeHtml(totalSizeFormatted)}</b>)` : "";
  await tg.sendMessage(
    chatId,
    `📦 找到 <b>${results.length}</b> 个有效资源${sizeText}，来自【<b>${escapeHtml(sourceUsed)}</b>】\n正在 115 网盘中创建目录并提交离线任务...`,
    { parse_mode: "HTML" }
  );

  const client = new U115Client(config.cookie);
  const rootCid = config.anime_root_cid || "0";
  const rootPath = config.anime_root_path || "";

  let targetCid: string;
  try {
    targetCid = await client.ensureAnimeDir(officialName, realSeason, rootCid);
  } catch (err: any) {
    await tg.sendMessage(
      chatId,
      `❌ <b>创建 115 目标目录失败</b>：${escapeHtml(err?.message || String(err))}`,
      { parse_mode: "HTML" }
    );
    return;
  }

  const magnets = results.map((r) => r.magnet);
  const pushRes = await client.addOfflineTasks(magnets, targetCid);
  const analysis = analyzeOfflinePushResult(pushRes, magnets.length);

  if (analysis.overallOk) {
    const isBatch = results.some((r) => r.isBatch);
    const summaryType = isBatch ? "合集打包" : "单集列表";
    const detailedResultText = formatOfflinePushSummaryText(analysis, magnets.length);

    const sampleTitle = results[0].rawTitle;
    const shortTitle = sampleTitle.length > 50 ? sampleTitle.slice(0, 48) + "..." : sampleTitle;
    const savePathDisplay = rootPath
      ? `${rootPath}/${officialName}/Season ${realSeason}/`
      : `/${officialName}/Season ${realSeason}/`;

    const pushedEpisodes = Array.from(
      new Set(
        results
          .flatMap((r) => r.episodes)
          .filter((n) => typeof n === "number" && Number.isFinite(n) && n > 0)
      )
    ).sort((a, b) => a - b);
    const qualities = new Set(results.map((r) => normalizeQuality(r.quality)));
    const singleQuality = qualities.size === 1 ? Array.from(qualities)[0] : "other";
    const preferredQuality: QualityPreference = singleQuality === "other" ? "any" : singleQuality;
    const langTags = new Set(
      results.map((r) => r.langTag ?? detectSubtitleLangTag(r.rawTitle, r.lang))
    );
    const preferredLang: LangPreference = langTags.size === 1 ? Array.from(langTags)[0] : "any";

    const subActionId = await storage.saveActionSession<SubQuickActionPayload>({
      cid: targetCid,
      animeName: name,
      officialTitle: officialName,
      japaneseName: originalTitle || undefined,
      subgroup: group || undefined,
      season: realSeason,
      totalEps,
      subjectId,
      airDate,
      preferredQuality,
      preferredLang,
      pushedEpisodes,
    });

    const delActionId = await storage.saveActionSession<DeleteActionPayload>({
      cid: targetCid,
      name: officialName,
      officialTitle: officialName,
      season: realSeason,
    });

    const heading = analysis.allAlreadyExists
      ? `✅ <b>离线任务已存在于 115 队列！</b>`
      : `✅ <b>全部任务已推送到 115 网盘！</b>`;

    await tg.sendMessage(
      chatId,
      `${heading}\n\n` +
        `🎬 <b>作品</b>：《${escapeHtml(officialName)}》\n` +
        `🌐 <b>数据来源</b>：${escapeHtml(sourceUsed)}${bgmInfoText}\n` +
        `📁 <b>保存目录</b>：<code>${escapeHtml(savePathDisplay)}</code>\n` +
        `📥 <b>资源模式</b>：${summaryType}\n` +
        `🔢 <b>推送数量</b>：${magnets.length} 个任务${sizeText}${detailedResultText}\n` +
        `📌 <b>示例发布</b>：<code>${escapeHtml(shortTitle)}</code>\n\n` +
        `💡 <b>提示</b>：下载完成后若需提取子文件夹并批量重命名为刮削格式，可随时发送：\n<code>/organize ${escapeHtml(officialName)}</code>\n\n` +
        `📺 电视端挂载（Infuse / Emby / Kodi）刷新后即可直接播放！`,
      {
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "🔔 订阅此作品自动追更",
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

    try {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      await client.organizeSeasonDir(name, realSeason, targetCid, rootCid, officialName);
    } catch {
      // non-blocking
    }
  } else {
    const errorDetail = analysis.firstError || pushRes.error_msg || JSON.stringify(pushRes);
    const sampleMagnet = magnets[0] || "无";
    await tg.sendMessage(
      chatId,
      `❌ <b>推送离线任务失败</b>\n\n` +
        `⚠️ <b>错误原因</b>：${escapeHtml(errorDetail)}\n` +
        `📁 <b>目标目录 CID</b>：<code>${escapeHtml(targetCid)}</code>\n` +
        `🔗 <b>示例磁链</b>：<code>${escapeHtml(sampleMagnet)}</code>\n\n` +
        `💡 提示：如果提示链接错误，请检查 115 账号空间是否充足或 Cookie 是否已过期。`,
      { parse_mode: "HTML" }
    );
  }
}

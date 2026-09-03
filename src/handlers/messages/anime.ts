import { TelegramService } from "../../services/telegram";
import { StorageService } from "../../services/storage";
import { U115Client } from "../../services/u115";
import { BangumiService } from "../../services/bangumi";
import { ReleaseClusterService } from "../../services/cluster";
import { SearchSessionService } from "../../services/searchSession";
import { searchAnimeResources } from "../../services/aggregator";
import { renderClusterSelectionCard } from "../card";

export async function handleSearchCommand(
  tg: TelegramService,
  storage: StorageService,
  chatId: number | string,
  name: string
): Promise<void> {
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    await tg.sendMessage(chatId, "❌ 请先发送 `/login` 完成 115 扫码登录！");
    return;
  }

  await tg.sendMessage(chatId, `🔍 正在通过 Bangumi 检索《*${name}*》的权威元数据与发布版本...`);

  let officialName = name;
  let originalTitle = "";
  let season = 1;
  let isMultiSeason = false;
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
    await tg.sendMessage(chatId, `❌ 未找到匹配《*${name}*》的有效资源，请尝试更换关键词。`);
    return;
  }

  const clusters = ReleaseClusterService.clusterReleases(searchRes.releases);
  if (clusters.length === 0) {
    await tg.sendMessage(chatId, `❌ 未能解析出有效版本，请稍后重试。`);
    return;
  }

  const session = await SearchSessionService.saveSession(storage.getKv(), {
    animeName: name,
    officialTitle: officialName,
    originalTitle,
    season,
    isMultiSeason,
    year,
    totalEps,
    score,
    clusters,
  });

  const { text, inline_keyboard } = renderClusterSelectionCard(session);
  await tg.sendMessage(chatId, text, {
    parse_mode: "Markdown",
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
    await tg.sendMessage(chatId, "❌ 请先发送 `/login` 完成 115 扫码登录！");
    return;
  }

  const groupTip = group ? ` (字幕组: *${group}*)` : "";
  await tg.sendMessage(chatId, `🔍 正在检索《*${name}*》${groupTip}...`);

  let officialName = name;
  let originalTitle = "";
  let realSeason = 1;
  let isMultiSeason = false;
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
      year = bgmMeta.year;
      totalEps = bgmMeta.totalEps;
      score = bgmMeta.score;

      const yearText = year ? ` (${year})` : "";
      const epsText = totalEps ? `，全 ${totalEps} 集` : "";
      const seasonDisplay = realSeason > 1 ? ` Season ${realSeason}` : isMultiSeason ? ` Season 1` : "";
      bgmInfoText = `\n🏷️ *Bangumi 识别*：《${officialName}》${seasonDisplay}${yearText}${epsText}`;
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
      `❌ 未找到匹配《*${name}*》${group ? ` (字幕组: ${group})` : ""} 的有效资源，请尝试缩短或更换关键词。`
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
        year,
        totalEps,
        score,
        clusters,
      });

      const { text, inline_keyboard } = renderClusterSelectionCard(session);
      await tg.sendMessage(chatId, text, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard },
      });
      return;
    }
  }

  const sizeText = totalSizeFormatted ? ` (约 *${totalSizeFormatted}*)` : "";
  await tg.sendMessage(
    chatId,
    `📦 找到 *${results.length}* 个有效资源${sizeText}，来自【*${sourceUsed}*】\n正在 115 网盘中创建目录并提交离线任务...`
  );

  const client = new U115Client(config.cookie);
  const rootCid = config.anime_root_cid || "0";
  const rootPath = config.anime_root_path || "";
  const targetCid = await client.ensureAnimeDir(officialName, realSeason, rootCid);

  const magnets = results.map((r) => r.magnet);
  const pushRes = await client.addOfflineTasks(magnets, targetCid);

  if (pushRes.state) {
    const isBatch = results.some((r) => r.isBatch);
    const summaryType = isBatch ? "合集打包" : "单集列表";

    let detailedResultText = "";
    if (Array.isArray(pushRes.result)) {
      const successCount = pushRes.result.filter((r: any) => r.state).length;
      const failCount = pushRes.result.length - successCount;
      if (failCount > 0) {
        detailedResultText = `\n⚠️ *注意*：成功 ${successCount} 个，失败 ${failCount} 个`;
      }
    }

    const sampleTitle = results[0].rawTitle;
    const shortTitle = sampleTitle.length > 50 ? sampleTitle.slice(0, 48) + "..." : sampleTitle;
    const savePathDisplay = rootPath
      ? `${rootPath}/${officialName}/Season ${realSeason}/`
      : `/${officialName}/Season ${realSeason}/`;

    await tg.sendMessage(
      chatId,
      `✅ *全部任务已推送到 115 网盘！*\n\n` +
        `🎬 *作品*：《${officialName}》\n` +
        `🌐 *数据来源*：${sourceUsed}${bgmInfoText}\n` +
        `📁 *保存目录*：\`${savePathDisplay}\`\n` +
        `📥 *资源模式*：${summaryType}\n` +
        `🔢 *推送数量*：${magnets.length} 个任务${sizeText}${detailedResultText}\n` +
        `📌 *示例发布*：\`${shortTitle}\`\n\n` +
        `💡 *提示*：下载完成后若需提取子文件夹并批量重命名为刮削格式，可随时发送：\n\`/organize ${officialName}\`\n\n` +
        `📺 电视端挂载（Infuse / Emby / Kodi）刷新后即可直接播放！`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "🔔 订阅此作品自动追更",
                callback_data: `sub_quick:${targetCid}:${officialName}:${group}`,
              },
              {
                text: "🗑️ 撤销/删除",
                callback_data: `ask_delete:${targetCid}:${officialName}`,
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
    const errorDetail = pushRes.error_msg || JSON.stringify(pushRes);
    const sampleMagnet = magnets[0] || "无";
    await tg.sendMessage(
      chatId,
      `❌ *推送离线任务失败*\n\n` +
        `⚠️ *错误原因*：${errorDetail}\n` +
        `📁 *目标目录 CID*：\`${targetCid}\`\n` +
        `🔗 *示例磁链*：\`${sampleMagnet}\`\n\n` +
        `💡 提示：如果提示链接错误，请检查 115 账号空间是否充足或 Cookie 是否已过期。`
    );
  }
}

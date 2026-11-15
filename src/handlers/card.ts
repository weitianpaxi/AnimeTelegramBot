import { InlineKeyboardButton, SearchSessionData } from "../types";
import { escapeHtml } from "../services/telegram";

/**
 * Renders the multi-version cluster selection card and action buttons in Telegram HTML format.
 */
export function renderClusterSelectionCard(session: SearchSessionData): {
  text: string;
  inline_keyboard: InlineKeyboardButton[][];
} {
  const {
    officialTitle,
    originalTitle,
    season,
    isMultiSeason,
    year,
    totalEps,
    score,
    clusters,
    sessionId,
  } = session;

  // Season Display Logic
  let seasonStr = "";
  if (season > 1) {
    seasonStr = ` (Season ${season})`;
  } else if (isMultiSeason) {
    seasonStr = ` (Season 1)`;
  }

  // Meta attributes tag
  const metaTags: string[] = [];
  if (year) metaTags.push(escapeHtml(year));
  if (totalEps) metaTags.push(`全 ${totalEps} 集`);
  if (score) metaTags.push(`⭐️ ${score}`);
  const metaStr = metaTags.length > 0 ? ` (${metaTags.join(" • ")})` : "";

  let text = `🔍 为您找到《<b>${escapeHtml(officialTitle)}</b>》${escapeHtml(seasonStr)}${metaStr} 以下 <b>${clusters.length}</b> 个发布版本：\n`;

  if (originalTitle && originalTitle.toLowerCase() !== officialTitle.toLowerCase()) {
    text += `🇯🇵 日文原名：<code>${escapeHtml(originalTitle)}</code>\n`;
  }
  text += "\n";

  const keyboard: InlineKeyboardButton[][] = [];

  clusters.slice(0, 6).forEach((c, idx) => {
    const formatTag = c.isBatch ? "📦 [合集打包]" : "单集列表";
    text +=
      `${idx + 1}. 🏷️ 【<b>${escapeHtml(c.groupName)}</b>】\n` +
      `   • 画质：<code>${escapeHtml(c.quality)}</code> • 语言：<code>${escapeHtml(c.lang)}</code>\n` +
      `   • 格式：${formatTag} (${c.episodeCount} 集, 约 ${escapeHtml(c.totalSizeFormatted)})\n\n`;

    const shortGroupName = c.groupName.length > 8 ? c.groupName.slice(0, 7) + ".." : c.groupName;

    // Row 1: Direct Download
    // Row 2: Episode Picker & Subscribe
    keyboard.push([
      {
        text: `📥 下载 ${idx + 1}. ${shortGroupName} (${c.quality})`,
        callback_data: `sel_cls:${sessionId}:${c.clusterId}`,
      },
    ]);

    keyboard.push([
      {
        text: `🔢 选集下载`,
        callback_data: `ep_menu:${sessionId}:${c.clusterId}`,
      },
      {
        text: `🔔 订阅追更此组`,
        callback_data: `sub_cls:${sessionId}:${c.clusterId}`,
      },
    ]);
  });

  text += `👇 请在下方点击对应按钮直接下载或订阅：`;

  return { text, inline_keyboard: keyboard };
}

/**
 * Renders episode selection menu for a specific cluster in Telegram HTML format.
 */
export function renderEpisodePicker(
  session: SearchSessionData,
  clusterId: string
): { text: string; inline_keyboard: InlineKeyboardButton[][] } {
  const cluster = session.clusters.find((c) => c.clusterId === clusterId);
  if (!cluster) {
    return {
      text: "❌ 未找到该版本信息",
      inline_keyboard: [
        [{ text: "🔙 返回", callback_data: `back_cls:${session.sessionId}` }],
      ],
    };
  }

  const text =
    `🔢 <b>自定义选集下载</b> — 《<b>${escapeHtml(session.officialTitle)}</b>》\n\n` +
    `🏷️ <b>字幕组</b>：${escapeHtml(cluster.groupName)}\n` +
    `📺 <b>画质语言</b>：${escapeHtml(cluster.quality)} • ${escapeHtml(cluster.lang)}\n\n` +
    `请在下方点击要单独下载的集数：`;

  const keyboard: InlineKeyboardButton[][] = [];
  let currentRow: InlineKeyboardButton[] = [];

  cluster.releases.forEach((rel) => {
    const epNum = rel.episodes.length > 0 ? rel.episodes[0] : undefined;
    if (epNum !== undefined) {
      const epStr = String(epNum).padStart(2, "0");
      currentRow.push({
        text: `第 ${epStr} 集`,
        callback_data: `pick_ep:${session.sessionId}:${clusterId}:${epNum}`,
      });

      if (currentRow.length === 3) {
        keyboard.push(currentRow);
        currentRow = [];
      }
    }
  });

  if (currentRow.length > 0) {
    keyboard.push(currentRow);
  }

  // Action buttons
  keyboard.push([
    {
      text: `📥 一键下载该组全部 (${cluster.episodeCount} 集)`,
      callback_data: `sel_cls:${session.sessionId}:${clusterId}`,
    },
  ]);

  keyboard.push([
    {
      text: `🔙 返回版本列表`,
      callback_data: `back_cls:${session.sessionId}`,
    },
  ]);

  return { text, inline_keyboard: keyboard };
}

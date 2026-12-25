import {
  Env,
  InlineKeyboardButton,
  LangPreference,
  QualityPreference,
  U115OfflineTaskResponse,
  UserConfig,
} from "../types";
import { StorageService } from "../services/storage";
import { escapeHtml } from "../services/telegram";
import { U115Client } from "../services/u115";
import { formatBytes } from "../utils/parser";
import { generateStreamToken } from "../utils/security";
import { getPlayDomain } from "./stream";

export const TELEGRAM_MAX_CALLBACK_BYTES = 64;

/**
 * Enforces fail-closed TG_ADMIN_ID access control.
 */
export function isAuthorizedAdminUser(env: Env, userId: string): boolean {
  const rawAdminId = env.TG_ADMIN_ID;
  if (typeof rawAdminId !== "string") return false;
  const trimmed = rawAdminId.trim();
  if (!trimmed || trimmed === "YOUR_TELEGRAM_USER_ID") return false;
  return Boolean(userId) && userId === rawAdminId;
}

export interface SubQuickActionPayload {
  cid: string;
  animeName: string;
  officialTitle: string;
  japaneseName?: string;
  subgroup?: string;
  season: number;
  totalEps?: number;
  subjectId?: number;
  airDate?: string;
  preferredQuality?: QualityPreference;
  preferredLang?: LangPreference;
  pushedEpisodes?: number[];
}

export interface DeleteActionPayload {
  cid: string;
  name: string;
  officialTitle?: string;
  season?: number;
}

export interface DeleteTaskActionPayload {
  hashes: string[];
}

export interface CleanStats {
  deletedJunkCount: number;
  deletedEmptyDirsCount: number;
  preservedVideosCount: number;
  preservedSubsCount: number;
}

export interface OfflinePushAnalysis {
  overallOk: boolean;
  allAlreadyExists: boolean;
  succeededCount: number;
  alreadyExistsCount: number;
  failedCount: number;
  firstError?: string;
}

export interface TaskVideoLookupResult {
  status: "completed" | "downloading" | "failed" | "not_found";
  percentDone?: number;
  video?: {
    fid: string;
    name: string;
    pickcode: string;
    size: number;
  };
  taskFolderCid?: string;
  error_msg?: string;
}

/**
 * Computes UTF-8 byte length of a string (for Telegram 64-byte callback_data validation).
 */
export function getUtf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * Extracts normalized 40-char lowercase info_hash from a cleaned magnet URI.
 */
export function extractInfoHashFromCleanMagnet(cleanUri: string): string {
  const match = cleanUri.match(/xt=urn:btih:([a-f0-9]{40})/i);
  return match ? match[1].toLowerCase() : "";
}

/**
 * Checks whether a 115 offline API error indicates the task already exists.
 */
export function isOfflineAlreadyExistsError(errorMsg?: unknown, errcode?: unknown): boolean {
  const msg = String(errorMsg || "");
  const code = String(errcode ?? "");
  return (
    msg.includes("存在") ||
    msg.includes("已经") ||
    msg.includes("重复") ||
    code === "10008"
  );
}

/**
 * Analyzes a 115 offline task push response, inspecting per-item results when available.
 */
export function analyzeOfflinePushResult(
  pushRes: U115OfflineTaskResponse,
  totalSubmitted: number
): OfflinePushAnalysis {
  if (Array.isArray(pushRes.result)) {
    let succeededCount = 0;
    let alreadyExistsCount = 0;
    let failedCount = 0;
    let firstError: string | undefined;

    for (const item of pushRes.result) {
      if (item?.state) {
        succeededCount += 1;
      } else {
        const itemMsg = item?.error_msg || item?.error || pushRes.error_msg;
        const itemCode = item?.errcode ?? item?.errno ?? pushRes.errcode;
        if (isOfflineAlreadyExistsError(itemMsg, itemCode)) {
          alreadyExistsCount += 1;
        } else {
          failedCount += 1;
          if (!firstError && itemMsg) {
            firstError = String(itemMsg);
          }
        }
      }
    }

    const okCount = succeededCount + alreadyExistsCount;
    const overallOk = okCount > 0 || (Boolean(pushRes.state) && pushRes.result.length === 0);
    return {
      overallOk,
      allAlreadyExists: okCount > 0 && succeededCount === 0 && alreadyExistsCount === okCount,
      succeededCount,
      alreadyExistsCount,
      failedCount,
      firstError: overallOk ? undefined : firstError || pushRes.error_msg || "未知错误",
    };
  }

  const topAlreadyExists =
    !pushRes.state && isOfflineAlreadyExistsError(pushRes.error_msg, pushRes.errcode);
  const overallOk = Boolean(pushRes.state) || topAlreadyExists;

  return {
    overallOk,
    allAlreadyExists: topAlreadyExists,
    succeededCount: pushRes.state ? totalSubmitted : 0,
    alreadyExistsCount: topAlreadyExists ? totalSubmitted : 0,
    failedCount: overallOk ? 0 : totalSubmitted,
    firstError: overallOk ? undefined : pushRes.error_msg || "未知错误",
  };
}

/**
 * Formats an optional HTML status summary when partial failures or duplicate tasks occurred.
 */
export function formatOfflinePushSummaryText(
  analysis: OfflinePushAnalysis,
  _totalSubmitted: number
): string {
  const parts: string[] = [];
  if (analysis.succeededCount > 0 && (analysis.failedCount > 0 || analysis.alreadyExistsCount > 0)) {
    parts.push(`新增成功 ${analysis.succeededCount} 个`);
  }
  if (analysis.alreadyExistsCount > 0 && analysis.succeededCount > 0) {
    parts.push(`已存在 ${analysis.alreadyExistsCount} 个`);
  }
  if (analysis.failedCount > 0) {
    parts.push(`失败 ${analysis.failedCount} 个`);
  }
  if (parts.length === 0) return "";
  return `\n⚠️ <b>推送明细</b>：${escapeHtml(parts.join("，"))}`;
}

/**
 * Formats clean stats summary in Telegram HTML mode.
 */
export function formatCleanStatsText(cleanStats: CleanStats): string {
  if (cleanStats.deletedJunkCount > 0 || cleanStats.deletedEmptyDirsCount > 0) {
    return (
      `\n🧹 <b>智能清洗统计</b>：\n` +
      `• 🗑️ 已移除广告杂鱼：<b>${cleanStats.deletedJunkCount}</b> 个文件\n` +
      (cleanStats.deletedEmptyDirsCount > 0
        ? `• 📂 已清理空文件夹：<b>${cleanStats.deletedEmptyDirsCount}</b> 个\n`
        : "") +
      `• 🎬 纯净保留媒体：<b>${cleanStats.preservedVideosCount}</b> 个视频，<b>${cleanStats.preservedSubsCount}</b> 个字幕\n`
    );
  }
  if (cleanStats.preservedVideosCount > 0 || cleanStats.preservedSubsCount > 0) {
    return `\n🧹 <b>智能清洗统计</b>：未发现杂鱼广告，纯净保留 <b>${cleanStats.preservedVideosCount}</b> 个视频，<b>${cleanStats.preservedSubsCount}</b> 个字幕\n`;
  }
  return "";
}

/**
 * Generates compact `del_t:<id>` callback_data backed by KV ActionSession.
 */
export async function createDeleteTaskCallbackData(
  storage: StorageService | undefined,
  hashes: string[]
): Promise<string> {
  const validHashes = hashes.map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (storage) {
    const id = await storage.saveActionSession<DeleteTaskActionPayload>({
      hashes: validHashes,
    });
    return `del_t:${id}`;
  }
  const single = validHashes[0] || "";
  const fallback = `del_task:${single}`;
  return getUtf8ByteLength(fallback) <= TELEGRAM_MAX_CALLBACK_BYTES ? fallback : "del_t:expired";
}

/**
 * Generates compact `check_mag:<hash>` (or KV-backed `chk_m:<id>` if hash exceeds 54 bytes).
 */
export async function createCheckMagnetCallbackData(
  storage: StorageService | undefined,
  taskHash: string
): Promise<string> {
  const clean = taskHash.trim().toLowerCase();
  const direct = `check_mag:${clean}`;
  if (getUtf8ByteLength(direct) <= TELEGRAM_MAX_CALLBACK_BYTES || !storage) {
    return direct;
  }
  const id = await storage.saveActionSession<{ hash: string }>({ hash: clean });
  return `chk_m:${id}`;
}

/**
 * Builds signed player launch buttons using `env.STREAM_SECRET || env.TG_BOT_TOKEN`
 * and real `config` domain preferences.
 */
export async function buildPlayerButtonsForVideo(
  video: { pickcode: string; name: string },
  env: Env,
  config: UserConfig | null | undefined,
  detectedHost?: string
): Promise<{ playBase: string | null; buttons: InlineKeyboardButton[][] }> {
  const workerDomain = getPlayDomain(env, config, detectedHost);
  if (!workerDomain) {
    return { playBase: null, buttons: [] };
  }

  const streamSecret = env.STREAM_SECRET || env.TG_BOT_TOKEN;
  const token = await generateStreamToken(video.pickcode, streamSecret);
  const playBase = `https://${workerDomain}/play?p=${encodeURIComponent(video.pickcode)}&sign=${encodeURIComponent(token)}&n=${encodeURIComponent(video.name)}`;

  return {
    playBase,
    buttons: [
      [
        {
          text: "🍿 调起本地播放器 (自适应识别)",
          url: playBase,
        },
      ],
      [
        {
          text: "🍎 IINA (Mac)",
          url: `${playBase}&player=iina`,
        },
        {
          text: "📱 nPlayer (iOS/安卓)",
          url: `${playBase}&player=nplayer`,
        },
      ],
    ],
  };
}

/**
 * Builds the HTML message and inline keyboard for a completed single-video magnet task.
 */
export async function buildMagnetCompletedCard(params: {
  heading: string;
  targetPath: string;
  targetCid: string;
  video: { fid: string; name: string; pickcode: string; size: number };
  cleanStats: CleanStats;
  env: Env;
  config: UserConfig | null | undefined;
  detectedHost?: string;
  storage?: StorageService;
  hashes: string[];
  extraLinesHtml?: string;
}): Promise<{ text: string; inline_keyboard: InlineKeyboardButton[][] }> {
  const {
    heading,
    targetPath,
    targetCid,
    video,
    cleanStats,
    env,
    config,
    detectedHost,
    storage,
    hashes,
    extraLinesHtml = "",
  } = params;

  const { playBase, buttons } = await buildPlayerButtonsForVideo(video, env, config, detectedHost);
  const delCallbackData = await createDeleteTaskCallbackData(storage, hashes);
  const cleanText = formatCleanStatsText(cleanStats);
  const sizeLabel = formatBytes(video.size) || "未知大小";

  const inline_keyboard: InlineKeyboardButton[][] = [
    ...buttons,
    [
      {
        text: "🗑️ 撤销/删除此任务",
        callback_data: delCallbackData,
      },
      {
        text: "⚙️ 修改磁力保存目录",
        callback_data: `browse_mag_dir:${targetCid || "0"}`,
      },
    ],
  ];

  const playFooter = playBase
    ? `🍿 <b>点击下方按钮可直接调起本地高清播放器！</b>`
    : `💡 请发送 <code>/setdomain 你的域名</code> 配置播放域名以生成播放器直链按钮。`;

  const text =
    `${heading}\n\n` +
    `📁 <b>保存目录</b>：<code>${escapeHtml(targetPath)}</code>\n` +
    `🎬 <b>主视频</b>：<code>${escapeHtml(video.name)}</code> (${escapeHtml(sizeLabel)})\n` +
    `⚡ <b>状态</b>：<b>云端已就绪</b>，已智能清洗完毕\n` +
    `${extraLinesHtml}` +
    `${cleanText}\n` +
    `${playFooter}`;

  return { text, inline_keyboard };
}

/**
 * Builds the HTML message and inline keyboard for a downloading/queued magnet task.
 */
export async function buildMagnetProgressCard(params: {
  heading: string;
  targetPath: string;
  targetCid: string;
  taskHash: string;
  status: "downloading" | "not_found";
  percentDone?: number;
  storage?: StorageService;
  extraLinesHtml?: string;
}): Promise<{ text: string; inline_keyboard: InlineKeyboardButton[][] }> {
  const {
    heading,
    targetPath,
    targetCid,
    taskHash,
    status,
    percentDone = 0,
    storage,
    extraLinesHtml = "",
  } = params;

  const checkCallback = await createCheckMagnetCallbackData(storage, taskHash);
  const delCallback = await createDeleteTaskCallbackData(storage, [taskHash]);

  const statusHtml =
    status === "downloading"
      ? `⏳ <b>任务状态</b>：<b>115 后台离线下载中</b> (${percentDone}%)\n💡 提示：该资源非云端秒传，115 正在拉取数据，下载完成后即可直接播放。\n`
      : `⏳ <b>任务状态</b>：<b>已加入 115 离线队列</b>，等待云端处理落地。\n`;

  const text =
    `${heading}\n\n` +
    `📁 <b>保存目录</b>：<code>${escapeHtml(targetPath)}</code>\n\n` +
    `${statusHtml}` +
    `${extraLinesHtml}\n` +
    `💡 可随时点击下方「🔄 刷新下载进度 / 播放」按钮检查最新进度。`;

  const inline_keyboard: InlineKeyboardButton[][] = [
    [
      {
        text: "🔄 刷新下载进度 / 播放",
        callback_data: checkCallback,
      },
    ],
    [
      {
        text: "🗑️ 撤销/删除此任务",
        callback_data: delCallback,
      },
      {
        text: "⚙️ 修改磁力保存目录",
        callback_data: `browse_mag_dir:${targetCid || "0"}`,
      },
    ],
  ];

  return { text, inline_keyboard };
}

export interface ExecuteMagnetPushResult {
  ok: boolean;
  text: string;
  inline_keyboard?: InlineKeyboardButton[][];
  hashes: string[];
  singleTaskInfo?: TaskVideoLookupResult | null;
}

/**
 * Submits normalized magnets to 115 offline queue, inspects single/multi task completion,
 * runs a single clean pass when ready, and returns formatted HTML text and buttons.
 */
export async function executeMagnetOfflinePush(params: {
  client: U115Client;
  storage: StorageService;
  env: Env;
  config: UserConfig;
  cleanMagnets: string[];
  magnetNames?: (string | undefined)[];
  targetCid: string;
  targetPath: string;
  detectedHost?: string;
  successTitlePrefix?: string;
  existsTitlePrefix?: string;
  invalidCount?: number;
  initialDelayMs?: number;
}): Promise<ExecuteMagnetPushResult> {
  const {
    client,
    storage,
    env,
    config,
    cleanMagnets,
    magnetNames = [],
    targetCid,
    targetPath,
    detectedHost,
    successTitlePrefix = "✅ <b>已成功提交 115 磁力离线下载！</b>",
    existsTitlePrefix = "✅ <b>115 离线任务已同步！</b>",
    invalidCount = 0,
    initialDelayMs = 2000,
  } = params;

  const pushRes = await client.addOfflineTasks(cleanMagnets, targetCid);
  const hashes = cleanMagnets.map((m) => extractInfoHashFromCleanMagnet(m)).filter(Boolean);
  const analysis = analyzeOfflinePushResult(pushRes, cleanMagnets.length);

  if (!analysis.overallOk) {
    const errText =
      `❌ <b>推送离线任务失败</b>\n\n` +
      `⚠️ <b>错误原因</b>：${escapeHtml(analysis.firstError || "未知错误")}\n` +
      `📁 <b>目标目录</b>：<code>${escapeHtml(targetPath)}</code>`;
    return {
      ok: false,
      text: errText,
      hashes,
    };
  }

  if (initialDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, initialDelayMs));
  }

  const invalidNote =
    invalidCount > 0 ? `\n⚠️ <b>提示</b>：已自动忽略 ${invalidCount} 条无效哈希磁力链接` : "";
  const pushSummaryNote = formatOfflinePushSummaryText(analysis, cleanMagnets.length);
  const extraLinesHtml = `${pushSummaryNote}${invalidNote}`;

  const heading = analysis.allAlreadyExists ? existsTitlePrefix : successTitlePrefix;

  if (cleanMagnets.length === 1 && hashes[0]) {
    const taskHash = hashes[0];
    const magnetDn = magnetNames[0];
    const taskInfo = await client.findTaskVideoFile(taskHash, targetCid, magnetDn);

    if (taskInfo.status === "completed" && taskInfo.video && taskInfo.video.pickcode) {
      const cleanStats = await client.cleanJunkAndEmptyFolders(taskInfo.taskFolderCid || targetCid);
      const card = await buildMagnetCompletedCard({
        heading,
        targetPath,
        targetCid,
        video: taskInfo.video,
        cleanStats,
        env,
        config,
        detectedHost,
        storage,
        hashes,
        extraLinesHtml,
      });
      return {
        ok: true,
        text: card.text,
        inline_keyboard: card.inline_keyboard,
        hashes,
        singleTaskInfo: taskInfo,
      };
    }

    if (taskInfo.status === "completed") {
      const cleanStats = await client.cleanJunkAndEmptyFolders(taskInfo.taskFolderCid || targetCid);
      const cleanText = formatCleanStatsText(cleanStats);
      const checkCallback = await createCheckMagnetCallbackData(storage, taskHash);
      const delCallback = await createDeleteTaskCallbackData(storage, hashes);
      const completedNoVideoText =
        `${heading}\n\n` +
        `📁 <b>保存目录</b>：<code>${escapeHtml(targetPath)}</code>\n` +
        `✅ <b>任务状态</b>：<b>115 离线任务已完成</b>（暂未检测到可直接串流的主视频文件）` +
        `${extraLinesHtml}` +
        `${cleanText}`;

      return {
        ok: true,
        text: completedNoVideoText,
        inline_keyboard: [
          [
            {
              text: "🔄 刷新下载进度 / 播放",
              callback_data: checkCallback,
            },
          ],
          [
            {
              text: "🗑️ 撤销/删除此任务",
              callback_data: delCallback,
            },
            {
              text: "⚙️ 修改磁力保存目录",
              callback_data: `browse_mag_dir:${targetCid || "0"}`,
            },
          ],
        ],
        hashes,
        singleTaskInfo: taskInfo,
      };
    }

    if (taskInfo.status === "downloading" || taskInfo.status === "not_found") {
      const card = await buildMagnetProgressCard({
        heading,
        targetPath,
        targetCid,
        taskHash,
        status: taskInfo.status,
        percentDone: taskInfo.percentDone,
        storage,
        extraLinesHtml,
      });
      return {
        ok: true,
        text: card.text,
        inline_keyboard: card.inline_keyboard,
        hashes,
        singleTaskInfo: taskInfo,
      };
    }

    // Failed task status
    const delCallback = await createDeleteTaskCallbackData(storage, hashes);
    const failedText =
      `${heading}\n\n` +
      `📁 <b>保存目录</b>：<code>${escapeHtml(targetPath)}</code>\n` +
      `⚠️ <b>任务状态</b>：<b>离线下载失败</b> (${escapeHtml(taskInfo.error_msg || "未知错误")})` +
      `${extraLinesHtml}`;

    return {
      ok: true,
      text: failedText,
      inline_keyboard: [
        [
          {
            text: "🗑️ 撤销/删除此任务",
            callback_data: delCallback,
          },
          {
            text: "⚙️ 修改磁力保存目录",
            callback_data: `browse_mag_dir:${targetCid || "0"}`,
          },
        ],
      ],
      hashes,
      singleTaskInfo: taskInfo,
    };
  }

  // Multiple magnets: clean target directory once
  const cleanStats = await client.cleanJunkAndEmptyFolders(targetCid);
  const cleanText = formatCleanStatsText(cleanStats);
  const delCallback = await createDeleteTaskCallbackData(storage, hashes);

  const previewLines = cleanMagnets
    .slice(0, 3)
    .map((m) => `• <code>${escapeHtml(m.slice(0, 55))}...</code>`)
    .join("\n");
  const moreLines =
    cleanMagnets.length > 3 ? `\n• ...等共 ${cleanMagnets.length} 个任务` : "";

  const multiText =
    `${heading}\n\n` +
    `📁 <b>保存目录</b>：<code>${escapeHtml(targetPath)}</code>\n` +
    `🔢 <b>任务数量</b>：${cleanMagnets.length} 个离线任务` +
    `${extraLinesHtml}` +
    `${cleanText}\n` +
    `🔗 <b>任务列表</b>：\n` +
    `${previewLines}${moreLines}`;

  return {
    ok: true,
    text: multiText,
    inline_keyboard: [
      [
        {
          text: "🗑️ 撤销/删除此任务",
          callback_data: delCallback,
        },
        {
          text: "⚙️ 修改磁力保存目录",
          callback_data: `browse_mag_dir:${targetCid || "0"}`,
        },
      ],
    ],
    hashes,
    singleTaskInfo: null,
  };
}

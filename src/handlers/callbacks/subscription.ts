import {
  AnimeReleaseGroupCluster,
  AnimeSubscription,
  BangumiCandidate,
  CheckSubResult,
  Env,
  InlineKeyboardButton,
  LangPreference,
  QualityPreference,
} from "../../types";
import { StorageService } from "../../services/storage";
import { computeWeekdayFromDate, SubscriptionService } from "../../services/subscription";
import { escapeHtml, TelegramService } from "../../services/telegram";
import { BangumiService } from "../../services/bangumi";
import { SubscriptionScheduler } from "../../services/scheduler";
import { U115Client } from "../../services/u115";
import { searchAnimeResources } from "../../services/aggregator";
import { ReleaseClusterService } from "../../services/cluster";
import {
  diagnoseSubscriptions,
  formatWeekdayLabel,
  getShanghaiDateParts,
  renderCheckRunSummary,
  renderManualSummary,
  SubscriptionDiagnostic,
} from "../../services/subscriptionDigest";
import { detectSubtitleLangTag, formatLangLabel, normalizeQuality } from "../../utils/parser";
import {
  getUtf8ByteLength,
  SubQuickActionPayload,
  TELEGRAM_MAX_CALLBACK_BYTES,
} from "../magnetShared";

export type SubListFilter = "a" | "r" | "p" | "f" | "e";

export interface SubPatchActionPayload {
  subId: string;
  patch: Partial<AnimeSubscription>;
}

export interface SubWizardSession {
  query: string;
  subgroup?: string;
  candidates: BangumiCandidate[];
  selectedCandidateIdx: number;
  clusters: AnimeReleaseGroupCluster[];
  createdAt: number;
}

const COMPACT_SUB_PREFIXES: Array<[string, string]> = [
  ["sd:", "sd_a:"],
  ["se:", "se_a:"],
  ["sc:", "sc_a:"],
  ["so:", "so_a:"],
  ["sy:", "sy_a:"],
  ["st:", "st_a:"],
  ["su:", "su_a:"],
  ["toggle_sub:", "tgl_s:"],
  ["unsub_btn:", "uns_s:"],
];

/**
 * Merges episodes already present in the 115 season folder with freshly pushed episodes.
 * Degrades cleanly to `pushedEpisodes` on any API/mock error.
 */
export async function syncInitialEpisodes(
  client: U115Client | null,
  targetCid: string,
  pushedEpisodes: number[] = [],
  episodeOffset: number = 0
): Promise<number[]> {
  let scanned: number[] = [];
  if (client && targetCid && targetCid !== "0") {
    try {
      scanned = await client.scanSeasonEpisodes(targetCid, episodeOffset);
    } catch {
      scanned = [];
    }
  }
  const merged = new Set<number>();
  for (const ep of [...scanned, ...pushedEpisodes]) {
    if (typeof ep === "number" && Number.isFinite(ep) && ep > 0) {
      merged.add(ep);
    }
  }
  return Array.from(merged).sort((a, b) => a - b);
}

/**
 * Preserves existing tracked episodes (and applies any existing `episodeOffset`) while merging
 * episodes scanned from 115 and freshly pushed episodes on subscribe / re-subscribe.
 */
export async function syncSubscriptionEpisodesOnAdd(
  subService: SubscriptionService,
  client: U115Client | null,
  officialTitle: string,
  season: number,
  targetCid: string,
  pushedEpisodes: number[] = []
): Promise<{ existing: AnimeSubscription | null; downloadedEpisodes: number[] }> {
  const existing = await subService.getSubscription(officialTitle, season);
  const episodeOffset = existing?.episodeOffset || 0;
  const resolvedCid =
    (!targetCid || targetCid === "0") && existing?.targetCid && existing.targetCid !== "0"
      ? existing.targetCid
      : targetCid;
  const scanned = await syncInitialEpisodes(client, resolvedCid, pushedEpisodes, episodeOffset);
  const merged = new Set<number>();
  for (const ep of [...(existing?.downloadedEpisodes || []), ...scanned]) {
    if (typeof ep === "number" && Number.isFinite(ep) && ep > 0) {
      merged.add(ep);
    }
  }
  return {
    existing,
    downloadedEpisodes: Array.from(merged).sort((a, b) => a - b),
  };
}

/**
 * Formats a consolidated check-run result into a single Telegram HTML message.
 */
export function formatCheckResultMessage(res: CheckSubResult): string {
  const deferredPart = res.deferred && res.deferred > 0 ? `，顺延 ${res.deferred} 部` : "";
  const extraLines: string[] = [];
  if (res.organizedCount && res.organizedCount > 0) {
    extraLines.push(`🧹 <b>补整理完成</b>：${res.organizedCount} 项`);
  }
  if (res.finishedCount && res.finishedCount > 0) {
    extraLines.push(`🎊 <b>自动完结</b>：${res.finishedCount} 部`);
  }
  if (res.alertsCount && res.alertsCount > 0) {
    extraLines.push(`⚠️ <b>异常告警</b>：${res.alertsCount} 条`);
  }
  const extraBlock = extraLines.length > 0 ? `\n${extraLines.join("\n")}` : "";

  const summary = renderCheckRunSummary(res);
  let detailBlock = "";
  if (summary) {
    const stripped = summary.replace(/^🔄 <b>追更巡检完成<\/b>\s*/, "");
    if (stripped) {
      detailBlock = `\n\n${stripped}`;
    }
  }

  return (
    `✨ <b>追更巡检完成！</b>\n\n` +
    `📋 <b>订阅总数</b>：${res.total} 部 (本次巡检 ${res.checked} 部${deferredPart})\n` +
    `🆕 <b>发现更新</b>：${res.updated} 部 (共新增推送 ${res.newEpisodesCount} 集)` +
    `${extraBlock}` +
    `${detailBlock}\n\n` +
    `下次定时巡检将在 4 小时后自动运行（每日 20:00 发送日报/周报）。`
  );
}

function isIssueSubscription(sub: AnimeSubscription): boolean {
  return SubscriptionService.isSubscriptionUnhealthy(sub) || (sub.pendingOrganize?.length || 0) > 0;
}

function normalizeFilter(raw?: string): SubListFilter {
  if (raw === "r" || raw === "p" || raw === "f" || raw === "e") return raw;
  return "a";
}

function formatQualityDisplay(quality?: QualityPreference): string {
  if (!quality || quality === "any") return "不限";
  return quality;
}

function formatLangDisplay(lang?: LangPreference): string {
  if (!lang || lang === "any") return "不限";
  return formatLangLabel(lang) || "不限";
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return text.slice(0, Math.max(1, maxLen - 1)) + "…";
}

/**
 * Renders paginated, filterable subscription management list.
 * Backward compatible with 1-argument `renderSubscriptionList(subs)`.
 */
export function renderSubscriptionList(
  subs: AnimeSubscription[],
  options?: { filter?: SubListFilter; page?: number; pageSize?: number }
): {
  text: string;
  inline_keyboard: InlineKeyboardButton[][];
} {
  if (subs.length === 0) {
    return {
      text: "📋 <b>当前暂无追更订阅</b>\n\n发送 <code>/sub 作品名 [字幕组]</code> 即可开启新番自动追更！",
      inline_keyboard: [],
    };
  }

  const filter = normalizeFilter(options?.filter);
  const pageSize = options?.pageSize && options.pageSize > 0 ? options.pageSize : 5;

  const activeCount = subs.filter((s) => s.status === "active").length;
  const pausedCount = subs.filter((s) => s.status === "paused").length;
  const finishedCount = subs.filter((s) => s.status === "finished").length;
  const issueCount = subs.filter((s) => isIssueSubscription(s)).length;

  const filtered = subs.filter((s) => {
    if (filter === "r") return s.status === "active";
    if (filter === "p") return s.status === "paused";
    if (filter === "f") return s.status === "finished";
    if (filter === "e") return isIssueSubscription(s);
    return true;
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.min(Math.max(0, options?.page ?? 0), totalPages - 1);
  const visible = filtered.slice(page * pageSize, (page + 1) * pageSize);

  let text =
    `📋 <b>追更订阅列表</b>（共 ${subs.length} 部）\n` +
    `追更中 ${activeCount} | 暂停 ${pausedCount} | 完结 ${finishedCount} | 异常/待整理 ${issueCount}\n\n`;

  const keyboard: InlineKeyboardButton[][] = [];

  // Filter tabs row
  const tabDefs: Array<[SubListFilter, string]> = [
    ["a", "全部"],
    ["r", "追更"],
    ["p", "暂停"],
    ["f", "完结"],
    ["e", "异常"],
  ];
  keyboard.push(
    tabDefs.map(([key, label]) => ({
      text: filter === key ? `• ${label}` : label,
      callback_data: `sl:${key}:0`,
    }))
  );

  if (visible.length === 0) {
    text += `当前筛选分类下暂无订阅条目。\n\n`;
  } else {
    visible.forEach((sub, idx) => {
      const globalIdx = page * pageSize + idx + 1;
      const dlCount = Array.isArray(sub.downloadedEpisodes) ? sub.downloadedEpisodes.length : 0;
      const pendingCount = Array.isArray(sub.pendingOrganize) ? sub.pendingOrganize.length : 0;
      const unhealthy = SubscriptionService.isSubscriptionUnhealthy(sub);

      const badges: string[] = [];
      if (sub.status === "finished") badges.push("🎊完结");
      else if (sub.status === "paused") badges.push("⏸️暂停");
      else badges.push("🟢追更中");
      if (pendingCount > 0) badges.push(`⏳待整理${pendingCount}`);
      if (unhealthy) badges.push("⚠️异常");

      const prefTags: string[] = [];
      if (sub.preferredQuality && sub.preferredQuality !== "any") {
        prefTags.push(escapeHtml(sub.preferredQuality));
      }
      if (sub.preferredLang && sub.preferredLang !== "any") {
        prefTags.push(escapeHtml(formatLangLabel(sub.preferredLang)));
      }
      const prefSuffix = prefTags.length > 0 ? ` [${prefTags.join("/")}]` : "";

      const groupLabel = sub.subgroup ? escapeHtml(sub.subgroup) : "多源适配";
      const epsStr = sub.totalEps
        ? `已下 ${dlCount} / 全 ${sub.totalEps} 集`
        : `已下 ${dlCount} 集`;
      const lastCheckStr = sub.lastCheckedAt
        ? new Date(sub.lastCheckedAt).toLocaleString("zh-CN", {
            timeZone: "Asia/Shanghai",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          })
        : "未检查";

      text +=
        `${globalIdx}. 🎬 <b>《${escapeHtml(sub.officialTitle)}》</b> (Season ${sub.season})\n` +
        `   • ${groupLabel}${prefSuffix} | ${epsStr} | ${badges.join(" ")}\n` +
        `   • 上次巡检：${escapeHtml(lastCheckStr)}\n\n`;

      const shortName = truncateText(sub.officialTitle, 10);
      keyboard.push([
        {
          text: `🔍 ${globalIdx}. ${shortName} (S${sub.season})`,
          callback_data: `sd:${sub.id}`,
        },
      ]);
    });
  }

  // Pagination row
  if (totalPages > 1) {
    const navRow: InlineKeyboardButton[] = [];
    if (page > 0) {
      navRow.push({
        text: "⬅️ 上一页",
        callback_data: `sl:${filter}:${page - 1}`,
      });
    }
    navRow.push({
      text: `${page + 1} / ${totalPages}`,
      callback_data: `sl:${filter}:${page}`,
    });
    if (page < totalPages - 1) {
      navRow.push({
        text: "下一页 ➡️",
        callback_data: `sl:${filter}:${page + 1}`,
      });
    }
    keyboard.push(navRow);
  }

  // Bottom action row
  keyboard.push([
    {
      text: "📊 总结报告",
      callback_data: "sub_sum",
    },
    {
      text: "🔄 立即全量巡检",
      callback_data: "check_subs_now",
    },
  ]);

  text += `💡 每 4 小时自动巡检，20:00 发送日报/周报。点击条目可查看详情、编辑偏好或手动整理。`;

  return { text, inline_keyboard: keyboard };
}

/**
 * Ensures any oversized subscription IDs stay strictly <= 64 UTF-8 bytes using ActionSession.
 */
export async function ensureCompactSubscriptionKeyboard(
  keyboard: InlineKeyboardButton[][],
  storage?: StorageService
): Promise<InlineKeyboardButton[][]> {
  if (!storage) return keyboard;
  return Promise.all(
    keyboard.map((row) =>
      Promise.all(
        row.map(async (btn) => {
          if (
            !btn.callback_data ||
            getUtf8ByteLength(btn.callback_data) <= TELEGRAM_MAX_CALLBACK_BYTES
          ) {
            return btn;
          }
          for (const [directPrefix, actionPrefix] of COMPACT_SUB_PREFIXES) {
            if (btn.callback_data.startsWith(directPrefix)) {
              const subId = btn.callback_data.slice(directPrefix.length);
              const actionId = await storage.saveActionSession<{ subId: string }>({ subId });
              return { ...btn, callback_data: `${actionPrefix}${actionId}` };
            }
          }
          return btn;
        })
      )
    )
  );
}

async function resolveSubId(
  data: string,
  directPrefix: string,
  actionPrefix: string,
  storage?: StorageService
): Promise<string> {
  if (data.startsWith(actionPrefix)) {
    if (!storage) return "";
    const actionId = data.slice(actionPrefix.length).trim();
    const session = await storage.getActionSession<{ subId: string }>(actionId);
    return session?.subId || "";
  }
  if (data.startsWith(directPrefix)) {
    return data.slice(directPrefix.length).trim();
  }
  return "";
}

/**
 * Renders detailed subscription view with diagnostic info and action buttons.
 */
export function renderSubscriptionDetail(
  sub: AnimeSubscription,
  diagnostic?: SubscriptionDiagnostic
): {
  text: string;
  inline_keyboard: InlineKeyboardButton[][];
} {
  const statusLabel =
    sub.status === "finished"
      ? "🎊 已完结"
      : sub.status === "paused"
        ? "⏸️ 已暂停"
        : "🟢 追更中";
  const dlList = Array.isArray(sub.downloadedEpisodes) ? sub.downloadedEpisodes : [];
  const dlRanges = SubscriptionService.formatEpisodeRanges(dlList);
  const progressStr = sub.totalEps
    ? `已下 ${dlList.length} / 全 ${sub.totalEps} 集`
    : `已下 ${dlList.length} 集`;
  const weekdayStr = formatWeekdayLabel(diagnostic?.airWeekday ?? sub.airWeekday);

  const lines: string[] = [
    `🎬 <b>《${escapeHtml(sub.officialTitle)}》</b> (Season ${sub.season}) · ${statusLabel}`,
  ];
  if (
    sub.japaneseName &&
    sub.japaneseName.trim().toLowerCase() !== sub.officialTitle.trim().toLowerCase()
  ) {
    lines.push(`🇯🇵 日文原名：<code>${escapeHtml(sub.japaneseName)}</code>`);
  }
  lines.push(`🗓️ <b>更新日</b>：${weekdayStr}${sub.airDate ? `（首播 ${escapeHtml(sub.airDate)}）` : ""}`);
  lines.push(`📊 <b>下载进度</b>：${progressStr}（${escapeHtml(dlRanges)}）`);

  if (diagnostic && diagnostic.airedEpisodes.length > 0) {
    lines.push(
      `📺 <b>Bangumi 已播</b>：${diagnostic.airedEpisodes.length} 集（${escapeHtml(
        SubscriptionService.formatEpisodeRanges(diagnostic.airedEpisodes)
      )}）`
    );
  }
  if (diagnostic && diagnostic.missingEpisodes.length > 0) {
    lines.push(
      `⚠️ <b>疑似缺集</b>：${escapeHtml(
        SubscriptionService.formatEpisodeRanges(diagnostic.missingEpisodes)
      )}`
    );
  }

  lines.push(
    `🔢 <b>集数规则</b>：起始第 ${sub.startEpisode || 1} 集 · 偏移 ${sub.episodeOffset || 0}`
  );

  const groupLine = sub.subgroup
    ? `锁定 <b>${escapeHtml(sub.subgroup)}</b>`
    : sub.lastSubgroup
      ? `多源自动（上次沿用：<b>${escapeHtml(sub.lastSubgroup)}</b>）`
      : "多源自动";
  lines.push(`🏷️ <b>字幕组</b>：${groupLine}`);
  lines.push(
    `⚙️ <b>画质/语言偏好</b>：${escapeHtml(formatQualityDisplay(sub.preferredQuality))} · ${escapeHtml(
      formatLangDisplay(sub.preferredLang)
    )}`
  );

  const targetPath = sub.targetPath || `/${sub.officialTitle}/Season ${sub.season}/`;
  const cidNote = !sub.targetCid || sub.targetCid === "0" ? "（未绑定目录）" : "";
  lines.push(`📁 <b>保存目录</b>：<code>${escapeHtml(targetPath)}</code>${cidNote}`);

  const pending = Array.isArray(sub.pendingOrganize) ? sub.pendingOrganize : [];
  if (pending.length > 0) {
    const nowMs = Date.now();
    lines.push(`\n⏳ <b>待整理队列 (${pending.length} 项)</b>：`);
    for (const item of pending.slice(0, 8)) {
      const pushedMs = Date.parse(item.pushedAt);
      const ageHours = Number.isFinite(pushedMs)
        ? Math.max(0, Math.floor((nowMs - pushedMs) / 3600000))
        : 0;
      const epLabel = String(item.episode).padStart(2, "0");
      const badge = item.failed ? "❌ 失败" : "⏳ 等待";
      const errSuffix = item.lastError ? ` · ${escapeHtml(item.lastError)}` : "";
      lines.push(
        `• E${epLabel} · ${badge} · 已等待 ${ageHours}h · 重试 ${item.attempts || 0} 次${errSuffix}`
      );
    }
    if (pending.length > 8) {
      lines.push(`• ...共 ${pending.length} 项`);
    }
  }

  if ((sub.consecutiveFailures || 0) > 0 || sub.lastError) {
    const errText = sub.lastError ? `（${escapeHtml(sub.lastError)}）` : "";
    lines.push(
      `\n⚠️ <b>异常状态</b>：连续失败 ${sub.consecutiveFailures || 0} 次${errText}`
    );
  }

  const toggleText = sub.status === "active" ? "⏸️ 暂停" : "▶️ 恢复";
  const inline_keyboard: InlineKeyboardButton[][] = [
    [
      { text: "🔄 单番巡检", callback_data: `sc:${sub.id}` },
      { text: "🧹 立即整理", callback_data: `so:${sub.id}` },
      { text: "📂 同步115", callback_data: `sy:${sub.id}` },
    ],
    [
      { text: "⚙️ 编辑偏好", callback_data: `se:${sub.id}` },
      { text: toggleText, callback_data: `st:${sub.id}` },
    ],
    [
      { text: "🗑️ 取消订阅", callback_data: `su:${sub.id}` },
      { text: "🔙 返回列表", callback_data: "sl:a:0" },
    ],
  ];

  return { text: lines.join("\n"), inline_keyboard };
}

/**
 * Renders interactive preference editor using compact `sp:<actionId>` ActionSession buttons.
 */
export async function renderSubscriptionEditor(
  sub: AnimeSubscription,
  storage: StorageService
): Promise<{
  text: string;
  inline_keyboard: InlineKeyboardButton[][];
}> {
  const curQuality: QualityPreference = sub.preferredQuality || "any";
  const curLang: LangPreference = sub.preferredLang || "any";
  const curOffset = sub.episodeOffset || 0;
  const curStart = sub.startEpisode || 1;

  const mkBtn = async (
    label: string,
    patch: Partial<AnimeSubscription>
  ): Promise<InlineKeyboardButton> => {
    const actionId = await storage.saveActionSession<SubPatchActionPayload>(
      { subId: sub.id, patch },
      86400
    );
    return { text: label, callback_data: `sp:${actionId}` };
  };

  const qualityOptions: Array<[QualityPreference, string]> = [
    ["any", "不限"],
    ["1080p", "1080p"],
    ["4K", "4K"],
    ["720p", "720p"],
  ];
  const qualityRow = await Promise.all(
    qualityOptions.map(([val, label]) =>
      mkBtn(curQuality === val ? `✅ ${label}` : label, { preferredQuality: val })
    )
  );

  const langRow1Options: Array<[LangPreference, string]> = [
    ["any", "不限"],
    ["CHS_JP", "简日双语"],
    ["CHS_CHT", "简繁内封"],
  ];
  const langRow2Options: Array<[LangPreference, string]> = [
    ["CHS", "简体"],
    ["CHT", "繁体"],
  ];
  const langRow1 = await Promise.all(
    langRow1Options.map(([val, label]) =>
      mkBtn(curLang === val ? `✅ ${label}` : label, { preferredLang: val })
    )
  );
  const langRow2 = await Promise.all(
    langRow2Options.map(([val, label]) =>
      mkBtn(curLang === val ? `✅ ${label}` : label, { preferredLang: val })
    )
  );

  const groupRow: InlineKeyboardButton[] = [
    await mkBtn(!sub.subgroup ? "✅ 🌐 多源自动" : "🌐 多源自动", { subgroup: "" }),
  ];
  if (sub.lastSubgroup && sub.lastSubgroup !== sub.subgroup) {
    const shortLast = truncateText(sub.lastSubgroup, 10);
    groupRow.push(
      await mkBtn(`📌 锁定 ${shortLast}`, { subgroup: sub.lastSubgroup })
    );
  }

  const offsetRow = await Promise.all([
    mkBtn("偏移 -12", { episodeOffset: Math.max(0, curOffset - 12) }),
    mkBtn("偏移 0", { episodeOffset: 0 }),
    mkBtn("偏移 +12", { episodeOffset: curOffset + 12 }),
  ]);

  const startRow = await Promise.all([
    mkBtn("起始 -1", { startEpisode: Math.max(1, curStart - 1) }),
    mkBtn("起始 +1", { startEpisode: curStart + 1 }),
  ]);

  const rawKeyboard: InlineKeyboardButton[][] = [
    qualityRow,
    langRow1,
    langRow2,
    groupRow,
    offsetRow,
    startRow,
    [{ text: "🔙 返回详情", callback_data: `sd:${sub.id}` }],
  ];
  const inline_keyboard = await ensureCompactSubscriptionKeyboard(rawKeyboard, storage);

  const text =
    `⚙️ <b>编辑订阅偏好</b> — 《<b>${escapeHtml(sub.officialTitle)}</b>》 (Season ${sub.season})\n\n` +
    `• <b>画质</b>：${escapeHtml(formatQualityDisplay(curQuality))}\n` +
    `• <b>语言</b>：${escapeHtml(formatLangDisplay(curLang))}\n` +
    `• <b>字幕组</b>：${escapeHtml(sub.subgroup || "多源自动")}` +
    (!sub.subgroup && sub.lastSubgroup ? `（上次沿用：${escapeHtml(sub.lastSubgroup)}）` : "") +
    `\n• <b>集数规则</b>：偏移 <b>${curOffset}</b> · 起始第 <b>${curStart}</b> 集\n\n` +
    `💡 如需自定义字幕组名称或精确数字，可发送：\n` +
    `<code>/subedit ${escapeHtml(sub.officialTitle)} group=字幕组 offset=12 start=1</code>\n` +
    `（解锁字幕组用 <code>group=auto</code>）`;

  return { text, inline_keyboard };
}

/**
 * Renders the Smart Subscribe Wizard card (candidate switcher + release cluster picker).
 */
export function renderSubWizardCard(
  wizId: string,
  wizard: SubWizardSession
): {
  text: string;
  inline_keyboard: InlineKeyboardButton[][];
} {
  const candidates = wizard.candidates || [];
  const selectedIdx = Math.min(
    Math.max(0, wizard.selectedCandidateIdx || 0),
    Math.max(0, candidates.length - 1)
  );
  const cand = candidates[selectedIdx] || {
    subjectId: 0,
    name: "",
    nameCn: "",
    officialTitle: wizard.query,
    season: 1,
  };

  const weekdayStr = formatWeekdayLabel(computeWeekdayFromDate(cand.airDate));
  const metaParts: string[] = [];
  if (cand.year) metaParts.push(escapeHtml(cand.year));
  if (cand.totalEps) metaParts.push(`全 ${cand.totalEps} 集`);
  if (cand.score) metaParts.push(`⭐️ ${cand.score}`);
  if (cand.airDate) metaParts.push(`${weekdayStr}`);
  const metaLine = metaParts.length > 0 ? `（${metaParts.join(" · ")}）` : "";

  const lines: string[] = [
    `🧙 <b>智能订阅向导</b>`,
    ``,
    `🎬 <b>当前候选</b>：《<b>${escapeHtml(cand.officialTitle)}</b>》 (Season ${cand.season})${metaLine}`,
  ];
  if (cand.name && cand.name.trim().toLowerCase() !== cand.officialTitle.trim().toLowerCase()) {
    lines.push(`🇯🇵 日文原名：<code>${escapeHtml(cand.name)}</code>`);
  }
  if (wizard.subgroup) {
    lines.push(`🏷️ <b>筛选字幕组</b>：${escapeHtml(wizard.subgroup)}`);
  }

  const keyboard: InlineKeyboardButton[][] = [];

  if (candidates.length > 1) {
    lines.push(`\n📚 <b>发现 ${candidates.length} 个匹配条目，可点击切换：</b>`);
    let row: InlineKeyboardButton[] = [];
    candidates.slice(0, 5).forEach((c, idx) => {
      const shortTitle = truncateText(c.officialTitle, 8);
      const prefix = idx === selectedIdx ? "✅ " : "";
      row.push({
        text: `${prefix}${shortTitle} (S${c.season})`,
        callback_data: `sw_s:${wizId}:${idx}`,
      });
      if (row.length === 2) {
        keyboard.push(row);
        row = [];
      }
    });
    if (row.length > 0) keyboard.push(row);
  }

  const clusters = (wizard.clusters || []).slice(0, 5);
  if (clusters.length > 0) {
    lines.push(`\n📡 <b>可选发布版本（点击锁定订阅）：</b>`);
    clusters.forEach((c, idx) => {
      const langStr = formatLangLabel(c.lang) || c.lang || "简体";
      lines.push(
        `${idx + 1}. 【<b>${escapeHtml(c.groupName)}</b>】 · ${escapeHtml(c.quality)} · ${escapeHtml(langStr)} · ${c.episodeCount} 集`
      );
      const shortGroup = truncateText(c.groupName, 9);
      const shortLang = truncateText(langStr, 4);
      keyboard.push([
        {
          text: `🔔 ${idx + 1}. ${shortGroup} (${c.quality}/${shortLang})`,
          callback_data: `sw_c:${wizId}:${idx}`,
        },
      ]);
    });
  } else {
    lines.push(`\nℹ️ 暂未检索到当前版本资源，您仍可点击「🌐 多源自动追更」先建立订阅。`);
  }

  keyboard.push([
    { text: "🌐 多源自动追更", callback_data: `sw_a:${wizId}` },
    { text: "❌ 取消", callback_data: `sw_x:${wizId}` },
  ]);

  return { text: lines.join("\n"), inline_keyboard: keyboard };
}

export async function handleListSubsCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  callbackId: string,
  chatId: number | string | undefined,
  storage?: StorageService
): Promise<void> {
  const subs = await subService.getAllSubscriptions();
  const rendered = renderSubscriptionList(subs);
  const inline_keyboard = await ensureCompactSubscriptionKeyboard(
    rendered.inline_keyboard,
    storage
  );

  await tg.answerCallbackQuery(callbackId);
  if (chatId) {
    await tg.sendMessage(chatId, rendered.text, {
      parse_mode: "HTML",
      reply_markup: inline_keyboard.length > 0 ? { inline_keyboard } : undefined,
    });
  }
}

export async function handleSubListPageCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string,
  storage?: StorageService
): Promise<void> {
  const parts = data.slice("sl:".length).split(":");
  const filter = normalizeFilter(parts[0]);
  const parsedPage = parseInt(parts[1] || "0", 10);
  const page = Number.isFinite(parsedPage) && parsedPage >= 0 ? parsedPage : 0;

  const subs = await subService.getAllSubscriptions();
  const rendered = renderSubscriptionList(subs, { filter, page });
  const inline_keyboard = await ensureCompactSubscriptionKeyboard(
    rendered.inline_keyboard,
    storage
  );

  await tg.answerCallbackQuery(callbackId);
  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, rendered.text, {
      parse_mode: "HTML",
      reply_markup: inline_keyboard.length > 0 ? { inline_keyboard } : undefined,
    });
  } else if (chatId) {
    await tg.sendMessage(chatId, rendered.text, {
      parse_mode: "HTML",
      reply_markup: inline_keyboard.length > 0 ? { inline_keyboard } : undefined,
    });
  }
}

export async function handleSubSummaryCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined
): Promise<void> {
  await tg.answerCallbackQuery(callbackId, "📊 正在生成追番总结...");
  if (!chatId) return;

  const subs = await subService.getAllSubscriptions();
  const now = new Date();
  const diagnostics = await diagnoseSubscriptions(subs, storage.getKv(), now, {
    fetchBangumi: true,
    maxBangumiFetches: 6,
  });
  const recentEvents = await subService.getActivityEvents(getShanghaiDateParts(now).weekStartIso);
  const text = renderManualSummary({ now, subs, diagnostics, recentEvents });

  await tg.sendMessage(chatId, text, {
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [
          { text: "📋 追更列表", callback_data: "list_subs" },
          { text: "🔄 立即全量巡检", callback_data: "check_subs_now" },
        ],
      ],
    },
  });
}

async function renderAndSendDetail(
  tg: TelegramService,
  storage: StorageService,
  sub: AnimeSubscription,
  chatId: number | string | undefined,
  messageId: number | undefined
): Promise<void> {
  const [diagnostic] = await diagnoseSubscriptions([sub], storage.getKv(), new Date(), {
    fetchBangumi: true,
    maxBangumiFetches: 1,
  });
  const rendered = renderSubscriptionDetail(sub, diagnostic);
  const inline_keyboard = await ensureCompactSubscriptionKeyboard(
    rendered.inline_keyboard,
    storage
  );
  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, rendered.text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard },
    });
  } else if (chatId) {
    await tg.sendMessage(chatId, rendered.text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard },
    });
  }
}

export async function handleSubDetailCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const subId = await resolveSubId(data, "sd:", "sd_a:", storage);
  if (!subId) {
    await tg.answerCallbackQuery(callbackId, "❌ 该操作会话已过期，请重新发送 /subs", true);
    return;
  }
  const sub = await subService.getSubscription(subId);
  if (!sub) {
    await tg.answerCallbackQuery(callbackId, "❌ 未找到该订阅条目", true);
    return;
  }

  await tg.answerCallbackQuery(callbackId);
  await renderAndSendDetail(tg, storage, sub, chatId, messageId);
}

export async function handleSubEditMenuCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const subId = await resolveSubId(data, "se:", "se_a:", storage);
  if (!subId) {
    await tg.answerCallbackQuery(callbackId, "❌ 该操作会话已过期，请重新发送 /subs", true);
    return;
  }
  const sub = await subService.getSubscription(subId);
  if (!sub) {
    await tg.answerCallbackQuery(callbackId, "❌ 未找到该订阅条目", true);
    return;
  }

  const rendered = await renderSubscriptionEditor(sub, storage);
  await tg.answerCallbackQuery(callbackId);
  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, rendered.text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: rendered.inline_keyboard },
    });
  } else if (chatId) {
    await tg.sendMessage(chatId, rendered.text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: rendered.inline_keyboard },
    });
  }
}

export async function handleSubPatchCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const actionId = data.slice("sp:".length).trim();
  const payload = await storage.getActionSession<SubPatchActionPayload>(actionId);
  if (!payload || !payload.subId) {
    await tg.answerCallbackQuery(callbackId, "❌ 该编辑会话已过期，请重新打开编辑偏好", true);
    return;
  }
  const sub = await subService.getSubscription(payload.subId);
  if (!sub) {
    await tg.answerCallbackQuery(callbackId, "❌ 未找到该订阅条目", true);
    return;
  }

  const rawPatch = payload.patch || {};
  const cleanPatch: Partial<AnimeSubscription> = {};

  if ("subgroup" in rawPatch) {
    cleanPatch.subgroup = rawPatch.subgroup ? rawPatch.subgroup.trim() : undefined;
  }
  if (rawPatch.preferredQuality !== undefined) {
    cleanPatch.preferredQuality = rawPatch.preferredQuality;
  }
  if (rawPatch.preferredLang !== undefined) {
    cleanPatch.preferredLang = rawPatch.preferredLang;
  }
  if (typeof rawPatch.episodeOffset === "number" && Number.isFinite(rawPatch.episodeOffset)) {
    cleanPatch.episodeOffset = Math.max(0, Math.floor(rawPatch.episodeOffset));
  }
  if (typeof rawPatch.startEpisode === "number" && Number.isFinite(rawPatch.startEpisode)) {
    cleanPatch.startEpisode = Math.max(1, Math.floor(rawPatch.startEpisode));
  }

  await subService.updateSubscriptionProgress(sub.id, cleanPatch);
  const updated = (await subService.getSubscription(sub.id)) || { ...sub, ...cleanPatch };
  const rendered = await renderSubscriptionEditor(updated, storage);

  await tg.answerCallbackQuery(callbackId, "✅ 偏好已更新");
  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, rendered.text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: rendered.inline_keyboard },
    });
  }
}

export async function handleSubCheckOneCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  storage: StorageService,
  env: Env,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const subId = await resolveSubId(data, "sc:", "sc_a:", storage);
  if (!subId) {
    await tg.answerCallbackQuery(callbackId, "❌ 该操作会话已过期，请重新发送 /subs", true);
    return;
  }
  const sub = await subService.getSubscription(subId);
  if (!sub) {
    await tg.answerCallbackQuery(callbackId, "❌ 未找到该订阅条目", true);
    return;
  }

  const config = await storage.getUserConfig();
  if (!config?.cookie) {
    await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
    return;
  }

  await tg.answerCallbackQuery(callbackId, "🔄 正在巡检该番剧...");
  const res = await SubscriptionScheduler.runCheck(env, chatId, {
    subscriptionId: subId,
    suppressSummaryMessage: true,
  });

  if (res.total === 0) {
    return; // runCheck aborted due to expired/missing 115 cookie and already alerted
  }

  if (chatId) {
    const summary = renderCheckRunSummary(res);
    const msgText =
      summary || `✨ 《<b>${escapeHtml(sub.officialTitle)}</b>》巡检完成，暂无新剧集。`;
    await tg.sendMessage(chatId, msgText, { parse_mode: "HTML" });
  }

  const refreshed = (await subService.getSubscription(subId)) || sub;
  await renderAndSendDetail(tg, storage, refreshed, chatId, messageId);
}

export async function handleSubOrganizeOneCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const subId = await resolveSubId(data, "so:", "so_a:", storage);
  if (!subId) {
    await tg.answerCallbackQuery(callbackId, "❌ 该操作会话已过期，请重新发送 /subs", true);
    return;
  }
  const sub = await subService.getSubscription(subId);
  if (!sub) {
    await tg.answerCallbackQuery(callbackId, "❌ 未找到该订阅条目", true);
    return;
  }

  const config = await storage.getUserConfig();
  if (!config?.cookie) {
    await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
    return;
  }
  if (!sub.targetCid || sub.targetCid === "0") {
    await tg.answerCallbackQuery(callbackId, "❌ 尚未绑定有效的 115 保存目录，请先巡检", true);
    return;
  }

  const client = new U115Client(config.cookie);
  try {
    const orgRes = await client.organizeSeasonDir(
      sub.animeName,
      sub.season,
      sub.targetCid,
      config.anime_root_cid || "0",
      sub.officialTitle,
      sub.episodeOffset || 0
    );

    const patch: Partial<AnimeSubscription> = { pendingOrganize: [] };
    if (
      sub.totalEps &&
      (sub.downloadedEpisodes?.length || 0) >= sub.totalEps &&
      sub.status === "active"
    ) {
      patch.status = "finished";
      patch.finishedAt = new Date().toISOString();
    }
    await subService.updateSubscriptionProgress(sub.id, patch);

    await tg.answerCallbackQuery(
      callbackId,
      `🧹 整理完成：移动 ${orgRes.moved} / 重命名 ${orgRes.renamed}`
    );
    const refreshed = (await subService.getSubscription(sub.id)) || { ...sub, ...patch };
    await renderAndSendDetail(tg, storage, refreshed, chatId, messageId);
  } catch (err: any) {
    const errMsg = String(err?.message || err || "未知错误").slice(0, 80);
    await tg.answerCallbackQuery(callbackId, `❌ 整理失败：${errMsg}`, true);
  }
}

export async function handleSubSyncOneCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const subId = await resolveSubId(data, "sy:", "sy_a:", storage);
  if (!subId) {
    await tg.answerCallbackQuery(callbackId, "❌ 该操作会话已过期，请重新发送 /subs", true);
    return;
  }
  const sub = await subService.getSubscription(subId);
  if (!sub) {
    await tg.answerCallbackQuery(callbackId, "❌ 未找到该订阅条目", true);
    return;
  }

  const config = await storage.getUserConfig();
  if (!config?.cookie) {
    await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
    return;
  }
  if (!sub.targetCid || sub.targetCid === "0") {
    await tg.answerCallbackQuery(callbackId, "❌ 尚未绑定有效的 115 保存目录，请先巡检", true);
    return;
  }

  const client = new U115Client(config.cookie);
  let scanned: number[] = [];
  try {
    scanned = await client.scanSeasonEpisodes(sub.targetCid, sub.episodeOffset || 0);
  } catch {
    scanned = [];
  }

  const existing = Array.isArray(sub.downloadedEpisodes) ? sub.downloadedEpisodes : [];
  const existingSet = new Set(existing);
  const newlyFound = scanned.filter((ep) => Number.isFinite(ep) && ep > 0 && !existingSet.has(ep));
  const merged = Array.from(
    new Set([...existing, ...scanned].filter((ep) => Number.isFinite(ep) && ep > 0))
  ).sort((a, b) => a - b);

  await subService.updateSubscriptionProgress(sub.id, { downloadedEpisodes: merged });
  await tg.answerCallbackQuery(
    callbackId,
    `📂 同步完成：新增 ${newlyFound.length} 集，共 ${merged.length} 集`
  );

  const refreshed = (await subService.getSubscription(sub.id)) || {
    ...sub,
    downloadedEpisodes: merged,
  };
  await renderAndSendDetail(tg, storage, refreshed, chatId, messageId);
}

export async function handleSubToggleDetailCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const subId = await resolveSubId(data, "st:", "st_a:", storage);
  if (!subId) {
    await tg.answerCallbackQuery(callbackId, "❌ 该操作会话已过期，请重新发送 /subs", true);
    return;
  }
  const newStatus = await subService.toggleSubscriptionStatus(subId);
  if (!newStatus) {
    await tg.answerCallbackQuery(callbackId, "❌ 未找到该订阅条目", true);
    return;
  }

  await tg.answerCallbackQuery(
    callbackId,
    newStatus === "active" ? "▶️ 已恢复追更！" : "⏸️ 已暂停追更！"
  );
  const refreshed = await subService.getSubscription(subId);
  if (refreshed) {
    await renderAndSendDetail(tg, storage, refreshed, chatId, messageId);
  }
}

export async function handleSubDeleteDetailCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const subId = await resolveSubId(data, "su:", "su_a:", storage);
  if (!subId) {
    await tg.answerCallbackQuery(callbackId, "❌ 该操作会话已过期，请重新发送 /subs", true);
    return;
  }

  await subService.removeSubscription(subId);
  await tg.answerCallbackQuery(callbackId, "🗑️ 已取消订阅！");

  const subs = await subService.getAllSubscriptions();
  const rendered = renderSubscriptionList(subs);
  const inline_keyboard = await ensureCompactSubscriptionKeyboard(
    rendered.inline_keyboard,
    storage
  );
  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, rendered.text, {
      parse_mode: "HTML",
      reply_markup: inline_keyboard.length > 0 ? { inline_keyboard } : undefined,
    });
  }
}

export async function handleSubWizardSwitchCallback(
  tg: TelegramService,
  storage: StorageService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  const parts = data.slice("sw_s:".length).split(":");
  const wizId = parts[0] || "";
  const idx = parseInt(parts[1] || "0", 10);
  const wizard = await storage.getActionSession<SubWizardSession>(wizId);
  if (!wizard) {
    await tg.answerCallbackQuery(callbackId, "❌ 该向导会话已过期，请重新发送 /sub", true);
    return;
  }
  if (!Number.isFinite(idx) || idx < 0 || idx >= wizard.candidates.length) {
    await tg.answerCallbackQuery(callbackId, "❌ 候选索引无效", true);
    return;
  }

  const cand = wizard.candidates[idx];
  const config = await storage.getUserConfig();
  let clusters: AnimeReleaseGroupCluster[] = [];
  try {
    const searchRes = await searchAnimeResources({
      name: cand.officialTitle,
      japaneseName: cand.name || undefined,
      rawQuery: wizard.query,
      subgroup: wizard.subgroup,
      source: config?.preferred_source || "auto",
    });
    clusters = ReleaseClusterService.clusterReleases(searchRes.releases);
  } catch {
    clusters = [];
  }

  const updatedWizard: SubWizardSession = {
    ...wizard,
    selectedCandidateIdx: idx,
    clusters,
  };
  const newWizId = await storage.saveActionSession<SubWizardSession>(updatedWizard, 900);
  const card = renderSubWizardCard(newWizId, updatedWizard);

  await tg.answerCallbackQuery(callbackId, `已切换：${truncateText(cand.officialTitle, 14)}`);
  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, card.text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: card.inline_keyboard },
    });
  }
}

export async function handleSubWizardConfirmCallback(
  tg: TelegramService,
  storage: StorageService,
  subService: SubscriptionService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string
): Promise<void> {
  let wizId = "";
  let clusterIdx: number | undefined;
  if (data.startsWith("sw_c:")) {
    const parts = data.slice("sw_c:".length).split(":");
    wizId = parts[0] || "";
    const parsedIdx = parseInt(parts[1] || "", 10);
    if (Number.isFinite(parsedIdx) && parsedIdx >= 0) {
      clusterIdx = parsedIdx;
    }
  } else {
    wizId = data.slice("sw_a:".length).trim();
  }

  const wizard = await storage.getActionSession<SubWizardSession>(wizId);
  if (!wizard) {
    await tg.answerCallbackQuery(callbackId, "❌ 该向导会话已过期，请重新发送 /sub", true);
    return;
  }

  const cand = wizard.candidates[wizard.selectedCandidateIdx] || wizard.candidates[0];
  if (!cand) {
    await tg.answerCallbackQuery(callbackId, "❌ 候选信息无效，请重新发起 /sub", true);
    return;
  }

  const cluster = clusterIdx !== undefined ? wizard.clusters[clusterIdx] : undefined;
  if (clusterIdx !== undefined && !cluster) {
    await tg.answerCallbackQuery(callbackId, "❌ 未找到对应发布版本", true);
    return;
  }

  const config = await storage.getUserConfig();
  const client = config?.cookie ? new U115Client(config.cookie) : null;
  let targetCid = "";
  if (client) {
    try {
      targetCid = await client.ensureAnimeDir(
        cand.officialTitle,
        cand.season,
        config?.anime_root_cid || "0"
      );
    } catch {
      targetCid = "";
    }
  }

  const { downloadedEpisodes } = await syncSubscriptionEpisodesOnAdd(
    subService,
    client,
    cand.officialTitle,
    cand.season,
    targetCid,
    []
  );
  const rootPath = config?.anime_root_path || "";
  const targetPath = rootPath
    ? `${rootPath}/${cand.officialTitle}/Season ${cand.season}/`
    : `/${cand.officialTitle}/Season ${cand.season}/`;

  const subgroup = cluster ? cluster.groupName : undefined;
  const normQuality = cluster ? normalizeQuality(cluster.quality) : "other";
  const preferredQuality: QualityPreference = normQuality === "other" ? "any" : normQuality;
  const preferredLang: LangPreference = cluster
    ? (cluster.releases[0]?.langTag ??
      detectSubtitleLangTag(cluster.releases[0]?.rawTitle || "", cluster.lang))
    : "any";
  const airWeekday = computeWeekdayFromDate(cand.airDate);

  const saved = await subService.addSubscription({
    animeName: wizard.query,
    officialTitle: cand.officialTitle,
    japaneseName: cand.name || undefined,
    subgroup,
    season: cand.season,
    targetCid,
    targetPath,
    downloadedEpisodes,
    totalEps: cand.totalEps,
    subjectId: cand.subjectId || undefined,
    airDate: cand.airDate,
    airWeekday,
    preferredQuality,
    preferredLang,
    source: config?.preferred_source || "auto",
    status: "active",
  });

  const groupLine = subgroup ? escapeHtml(subgroup) : "多源适配 (任意字幕组)";
  const prefLine = cluster
    ? `• <b>偏好</b>：${escapeHtml(formatQualityDisplay(preferredQuality))} · ${escapeHtml(
        formatLangDisplay(preferredLang)
      )}\n`
    : "";
  const syncLine =
    downloadedEpisodes.length > 0
      ? `• <b>已同步进度</b>：检测到 ${downloadedEpisodes.length} 集\n`
      : "";
  const epsLine = cand.totalEps ? `• <b>总集数</b>：全 ${cand.totalEps} 集\n` : "";

  const text =
    `🎉 <b>《${escapeHtml(cand.officialTitle)}》追更订阅成功！</b>\n\n` +
    `📺 <b>目标季度</b>：Season ${cand.season}\n` +
    `• <b>字幕组</b>：${groupLine}\n` +
    `${prefLine}` +
    `${epsLine}` +
    `${syncLine}` +
    `📁 <b>保存目录</b>：<code>${escapeHtml(targetPath)}</code>\n\n` +
    `⏰ 系统每 4 小时自动巡检并下载最新发布的单集！`;

  const inline_keyboard = await ensureCompactSubscriptionKeyboard(
    [
      [
        { text: "🔍 查看详情", callback_data: `sd:${saved.id}` },
        { text: "🔄 立即巡检", callback_data: `sc:${saved.id}` },
      ],
    ],
    storage
  );

  await tg.answerCallbackQuery(callbackId, `🎉 已订阅《${truncateText(cand.officialTitle, 14)}》`);
  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard },
    });
  } else if (chatId) {
    await tg.sendMessage(chatId, text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard },
    });
  }
}

export async function handleSubWizardCancelCallback(
  tg: TelegramService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined
): Promise<void> {
  await tg.answerCallbackQuery(callbackId, "已取消");
  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, "❌ 已取消本次追更订阅。", {
      parse_mode: "HTML",
    });
  }
}

export async function handleSubQuickCallback(
  tg: TelegramService,
  storage: StorageService,
  subService: SubscriptionService,
  callbackId: string,
  chatId: number | string | undefined,
  data: string
): Promise<void> {
  let cid = "";
  let animeName = "";
  let officialName = "";
  let japaneseName: string | undefined;
  let subgroup: string | undefined;
  let season = 1;
  let totalEps: number | undefined;
  let subjectId: number | undefined;
  let airDate: string | undefined;
  let preferredQuality: QualityPreference | undefined;
  let preferredLang: LangPreference | undefined;
  let pushedEpisodes: number[] = [];

  if (data.startsWith("sub_q:")) {
    const actionId = data.replace("sub_q:", "").trim();
    const payload = await storage.getActionSession<SubQuickActionPayload>(actionId);
    if (!payload) {
      await tg.answerCallbackQuery(
        callbackId,
        "❌ 该操作会话已过期，请重新搜索或使用 /sub 指令",
        true
      );
      return;
    }
    cid = payload.cid || "";
    animeName = payload.animeName;
    officialName = payload.officialTitle || payload.animeName;
    japaneseName = payload.japaneseName;
    subgroup = payload.subgroup || undefined;
    season = payload.season || 1;
    totalEps = payload.totalEps;
    subjectId = payload.subjectId;
    airDate = payload.airDate;
    preferredQuality = payload.preferredQuality;
    preferredLang = payload.preferredLang;
    pushedEpisodes = Array.isArray(payload.pushedEpisodes) ? payload.pushedEpisodes : [];
  } else {
    // Legacy fallback for pre-migration buttons
    const parts = data.replace("sub_quick:", "").split(":");
    cid = parts[0] || "";
    animeName = parts[1] || "";
    officialName = animeName;
    subgroup = parts.slice(2).join(":") || undefined;

    if (animeName) {
      try {
        const meta = await BangumiService.matchAnime(animeName, storage.getKv());
        if (meta) {
          officialName = meta.officialTitle;
          japaneseName = meta.name || undefined;
          season = meta.season;
          totalEps = meta.totalEps;
          subjectId = meta.subjectId;
          airDate = meta.airDate || undefined;
        }
      } catch {}
    }
  }

  if (!officialName) {
    await tg.answerCallbackQuery(callbackId, "❌ 参数无效，无法创建订阅", true);
    return;
  }

  const config = await storage.getUserConfig();
  const client = config?.cookie ? new U115Client(config.cookie) : null;
  let resolvedCid = cid && cid !== "0" ? cid : "";
  if (!resolvedCid && client) {
    try {
      resolvedCid = await client.ensureAnimeDir(officialName, season, config?.anime_root_cid || "0");
    } catch {
      resolvedCid = "";
    }
  }

  const { downloadedEpisodes } = await syncSubscriptionEpisodesOnAdd(
    subService,
    client,
    officialName,
    season,
    resolvedCid,
    pushedEpisodes
  );
  const airWeekday = computeWeekdayFromDate(airDate);

  const rootPath = config?.anime_root_path || "";
  const targetPath = rootPath
    ? `${rootPath}/${officialName}/Season ${season}/`
    : `/${officialName}/Season ${season}/`;

  const saved = await subService.addSubscription({
    animeName: animeName || officialName,
    officialTitle: officialName,
    japaneseName,
    subgroup,
    season,
    targetCid: resolvedCid,
    targetPath,
    downloadedEpisodes,
    totalEps,
    subjectId,
    airDate,
    airWeekday,
    preferredQuality,
    preferredLang,
    source: config?.preferred_source || "auto",
    status: "active",
  });

  await tg.answerCallbackQuery(callbackId, `🎉 已成功订阅《${officialName}》！`);
  if (chatId) {
    const syncNote =
      downloadedEpisodes.length > 0
        ? `📦 <b>已同步进度</b>：${escapeHtml(SubscriptionService.formatEpisodeRanges(downloadedEpisodes))}\n`
        : "";
    const inline_keyboard = await ensureCompactSubscriptionKeyboard(
      [[{ text: "🔍 查看详情", callback_data: `sd:${saved.id}` }]],
      storage
    );
    await tg.sendMessage(
      chatId,
      `🔔 <b>《${escapeHtml(officialName)}》已加入自动追更！</b>\n\n` +
        `📺 <b>目标季度</b>：Season ${season}\n` +
        `🏷️ <b>字幕组</b>：${escapeHtml(subgroup || "多源适配")}\n` +
        `${syncNote}` +
        `📁 <b>保存目录</b>：<code>${escapeHtml(targetPath)}</code>\n\n` +
        `系统每 4 小时自动巡检最新单集，下载后将主动通知您！`,
      {
        parse_mode: "HTML",
        reply_markup: { inline_keyboard },
      }
    );
  }
}

export async function handleToggleSubCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string,
  storage?: StorageService
): Promise<void> {
  const subId = await resolveSubId(data, "toggle_sub:", "tgl_s:", storage);
  if (!subId) {
    await tg.answerCallbackQuery(callbackId, "❌ 该操作会话已过期，请重新发送 /subs", true);
    return;
  }

  const newStatus = await subService.toggleSubscriptionStatus(subId);

  if (!newStatus) {
    await tg.answerCallbackQuery(callbackId, "❌ 未找到该订阅条目", true);
    return;
  }

  const tip = newStatus === "active" ? "▶️ 已恢复追更！" : "⏸️ 已暂停追更！";
  await tg.answerCallbackQuery(callbackId, tip);

  const subs = await subService.getAllSubscriptions();
  const rendered = renderSubscriptionList(subs);
  const inline_keyboard = await ensureCompactSubscriptionKeyboard(
    rendered.inline_keyboard,
    storage
  );

  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, rendered.text, {
      parse_mode: "HTML",
      reply_markup: inline_keyboard.length > 0 ? { inline_keyboard } : undefined,
    });
  }
}

export async function handleUnsubBtnCallback(
  tg: TelegramService,
  subService: SubscriptionService,
  callbackId: string,
  chatId: number | string | undefined,
  messageId: number | undefined,
  data: string,
  storage?: StorageService
): Promise<void> {
  const subId = await resolveSubId(data, "unsub_btn:", "uns_s:", storage);
  if (!subId) {
    await tg.answerCallbackQuery(callbackId, "❌ 该操作会话已过期，请重新发送 /subs", true);
    return;
  }

  await subService.removeSubscription(subId);
  await tg.answerCallbackQuery(callbackId, "🗑️ 已取消订阅！");

  const subs = await subService.getAllSubscriptions();
  const rendered = renderSubscriptionList(subs);
  const inline_keyboard = await ensureCompactSubscriptionKeyboard(
    rendered.inline_keyboard,
    storage
  );

  if (chatId && messageId) {
    await tg.editMessageText(chatId, messageId, rendered.text, {
      parse_mode: "HTML",
      reply_markup: inline_keyboard.length > 0 ? { inline_keyboard } : undefined,
    });
  }
}

export async function handleCheckSubsNowCallback(
  tg: TelegramService,
  env: Env,
  callbackId: string,
  chatId: number | string | undefined
): Promise<void> {
  const storage = new StorageService(env.CONFIG_KV);
  const config = await storage.getUserConfig();
  if (!config?.cookie) {
    await tg.answerCallbackQuery(callbackId, "❌ 请先发送 /login 登录 115", true);
    return;
  }

  await tg.answerCallbackQuery(callbackId, "🔄 正在立即执行全量追更巡检...");
  if (chatId) {
    await tg.sendMessage(chatId, "🔄 正在巡检所有已订阅番剧的最新发布状态...", {
      parse_mode: "HTML",
    });
    const res = await SubscriptionScheduler.runCheck(env, chatId, {
      suppressSummaryMessage: true,
    });
    if (res.total === 0) {
      const subService = new SubscriptionService(env.CONFIG_KV);
      if ((await subService.getAllSubscriptions()).length > 0) {
        return; // runCheck aborted due to expired 115 cookie and already alerted
      }
    }
    await tg.sendMessage(chatId, formatCheckResultMessage(res), { parse_mode: "HTML" });
  }
}

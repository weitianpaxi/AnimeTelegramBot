import { KV_KEYS } from "../config/constants";
import {
  AnimeSubscription,
  BangumiEpisodeInfo,
  CheckSubResult,
  SubscriptionActivityEvent,
} from "../types";
import { BangumiService } from "./bangumi";
import { SubscriptionService, computeWeekdayFromDate } from "./subscription";
import { escapeHtml } from "./telegram";

const SHANGHAI_OFFSET_MS = 8 * 3600 * 1000;
const STALE_PENDING_MS = 48 * 3600 * 1000;

const WEEKDAY_LABELS: Record<number, string> = {
  1: "周一",
  2: "周二",
  3: "周三",
  4: "周四",
  5: "周五",
  6: "周六",
  7: "周日",
};

export interface ShanghaiDateParts {
  dateStr: string;
  year: number;
  month: number;
  day: number;
  hour: number;
  weekday: number;
  weekKey: string;
  dayStartIso: string;
  weekStartIso: string;
}

export interface SubscriptionDiagnostic {
  subscription: AnimeSubscription;
  airedEpisodes: number[];
  missingEpisodes: number[];
  pendingCount: number;
  stalePendingCount: number;
  failedPendingCount: number;
  unhealthy: boolean;
  nextEpisode?: BangumiEpisodeInfo;
  airWeekday?: number;
}

/**
 * Adds a signed day delta to a YYYY-MM-DD calendar date string.
 */
export function addDaysToDateStr(dateStr: string, days: number): string {
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return dateStr;
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);
  const dt = new Date(Date.UTC(year, month - 1, day + days));
  return `${String(dt.getUTCFullYear()).padStart(4, "0")}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Returns localized Chinese weekday label (1=周一..7=周日, otherwise 待定).
 */
export function formatWeekdayLabel(weekday?: number): string {
  if (!weekday || !(weekday in WEEKDAY_LABELS)) return "待定";
  return WEEKDAY_LABELS[weekday];
}

/**
 * Computes Asia/Shanghai (UTC+8) calendar fields, ISO week key, and rolling UTC ISO window boundaries.
 * `weekStartIso` points to 00:00:00+08:00 six calendar days prior so a 7-day rolling window
 * covers Monday 00:00 through Sunday night cleanly when triggered on Sunday evening.
 */
export function getShanghaiDateParts(now: Date = new Date()): ShanghaiDateParts {
  const shanghaiMs = now.getTime() + SHANGHAI_OFFSET_MS;
  const sDate = new Date(shanghaiMs);
  const year = sDate.getUTCFullYear();
  const month = sDate.getUTCMonth() + 1;
  const day = sDate.getUTCDate();
  const hour = sDate.getUTCHours();
  const utcDay = sDate.getUTCDay();
  const weekday = utcDay === 0 ? 7 : utcDay;
  const dateStr = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

  // ISO 8601 week computed in Shanghai local calendar
  const thursday = new Date(Date.UTC(year, month - 1, day + (4 - weekday)));
  const isoYear = thursday.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const weekNum = Math.ceil(((thursday.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  const weekKey = `${isoYear}-W${String(weekNum).padStart(2, "0")}`;

  const dayStartMs = Date.UTC(year, month - 1, day) - SHANGHAI_OFFSET_MS;
  const dayStartIso = new Date(dayStartMs).toISOString();

  const weekStartDateStr = addDaysToDateStr(dateStr, -6);
  const [wy, wm, wd] = weekStartDateStr.split("-").map((v) => parseInt(v, 10));
  const weekStartMs = Date.UTC(wy, wm - 1, wd) - SHANGHAI_OFFSET_MS;
  const weekStartIso = new Date(weekStartMs).toISOString();

  return {
    dateStr,
    year,
    month,
    day,
    hour,
    weekday,
    weekKey,
    dayStartIso,
    weekStartIso,
  };
}

function formatEpisodeNumbers(eps: number[]): string {
  return Array.from(new Set(eps.filter((n) => Number.isFinite(n))))
    .sort((a, b) => a - b)
    .map((ep) => (Number.isInteger(ep) ? String(ep).padStart(2, "0") : String(ep)))
    .join(", ");
}

/**
 * Evaluates subscription health, missing episodes (via Bangumi air schedule or internal gaps),
 * pending organize backlog, and next airing episode metadata.
 */
export async function diagnoseSubscriptions(
  subs: AnimeSubscription[],
  kv?: KVNamespace,
  now: Date = new Date(),
  options?: { fetchBangumi?: boolean; maxBangumiFetches?: number }
): Promise<SubscriptionDiagnostic[]> {
  const fetchBangumi = options?.fetchBangumi ?? true;
  const maxBangumiFetches = options?.maxBangumiFetches ?? 10;
  let fetchCount = 0;
  const nowMs = now.getTime();

  const results: SubscriptionDiagnostic[] = [];

  for (const sub of subs) {
    let episodes: BangumiEpisodeInfo[] = [];

    if (sub.subjectId && fetchBangumi) {
      let cacheHit = false;
      if (kv) {
        try {
          const cachedRaw = await kv.get(`${KV_KEYS.BGM_EPISODES_PREFIX}${sub.subjectId}`);
          if (cachedRaw) {
            const parsed = JSON.parse(cachedRaw);
            if (Array.isArray(parsed)) {
              episodes = parsed as BangumiEpisodeInfo[];
              cacheHit = true;
            }
          }
        } catch {
          cacheHit = false;
        }
      }

      if (!cacheHit && fetchCount < maxBangumiFetches) {
        fetchCount++;
        try {
          episodes = await BangumiService.getEpisodes(sub.subjectId, kv);
        } catch (err) {
          console.warn(
            `[SubscriptionDigest] Failed to load episodes for subject ${sub.subjectId}:`,
            err
          );
          episodes = [];
        }
      }
    }

    let airedNumbers: number[] = [];
    let nextEpisode: BangumiEpisodeInfo | undefined;
    if (episodes.length > 0) {
      try {
        const airedInfo = BangumiService.computeAiredEpisodes(episodes, now);
        airedNumbers = airedInfo.airedNumbers || [];
        nextEpisode = airedInfo.nextEpisode;
      } catch (err) {
        console.warn(
          `[SubscriptionDigest] Failed to compute aired episodes for ${sub.officialTitle}:`,
          err
        );
      }
    }

    const startEp = sub.startEpisode || 1;
    const airedEpisodes = airedNumbers.filter((ep) => ep >= startEp);

    const pendingItems = sub.pendingOrganize || [];
    const activePendingEps = pendingItems
      .filter((item) => !item.failed)
      .map((item) => item.episode);

    const downloadedSet = new Set(sub.downloadedEpisodes || []);
    const pendingSet = new Set(activePendingEps);

    let missingEpisodes: number[] = [];
    if (airedEpisodes.length > 0) {
      missingEpisodes = airedEpisodes.filter(
        (ep) => !downloadedSet.has(ep) && !pendingSet.has(ep)
      );
    } else if ((sub.downloadedEpisodes || []).length > 0) {
      const finiteDl = sub.downloadedEpisodes.filter((n) => Number.isFinite(n));
      if (finiteDl.length > 0) {
        const maxDl = Math.max(...finiteDl);
        for (let ep = startEp; ep < maxDl; ep++) {
          if (!downloadedSet.has(ep) && !pendingSet.has(ep)) {
            missingEpisodes.push(ep);
          }
        }
      }
    }

    const pendingCount = pendingItems.length;
    const failedPendingCount = pendingItems.filter((item) => item.failed === true).length;
    const stalePendingCount = pendingItems.filter((item) => {
      const pushedMs = Date.parse(item.pushedAt);
      return Number.isFinite(pushedMs) && nowMs - pushedMs >= STALE_PENDING_MS;
    }).length;

    const unhealthy = SubscriptionService.isSubscriptionUnhealthy(sub, nowMs);
    const airWeekday =
      sub.airWeekday ??
      (nextEpisode ? computeWeekdayFromDate(nextEpisode.airdate) : undefined) ??
      computeWeekdayFromDate(sub.airDate);

    results.push({
      subscription: sub,
      airedEpisodes,
      missingEpisodes,
      pendingCount,
      stalePendingCount,
      failedPendingCount,
      unhealthy,
      nextEpisode,
      airWeekday,
    });
  }

  return results;
}

interface MergedShowEntry {
  officialTitle: string;
  season: number;
  episodes: Set<number>;
  subgroups: Set<string>;
}

interface MergedActivity {
  newShows: MergedShowEntry[];
  organizedShows: MergedShowEntry[];
  finishedTitles: string[];
  alerts: Array<{ officialTitle: string; season: number; reason: string }>;
  newEpisodesCount: number;
  organizedEpisodesCount: number;
  finishedCount: number;
  alertsCount: number;
}

function mergeActivitySummary(
  events: SubscriptionActivityEvent[],
  checkResult?: CheckSubResult
): MergedActivity {
  const newEpSeen = new Set<string>();
  const newShowMap = new Map<string, MergedShowEntry>();

  const orgEpSeen = new Set<string>();
  const orgShowMap = new Map<string, MergedShowEntry>();

  const finishedSeen = new Set<string>();
  const finishedTitles: string[] = [];

  const alertSeen = new Set<string>();
  const alerts: Array<{ officialTitle: string; season: number; reason: string }> = [];

  const recordNew = (
    subId: string,
    officialTitle: string,
    season: number,
    episodes: number[],
    subgroup?: string
  ) => {
    const showKey = subId || `${officialTitle.toLowerCase()}|${season}`;
    let entry = newShowMap.get(showKey);
    if (!entry) {
      entry = { officialTitle, season, episodes: new Set(), subgroups: new Set() };
      newShowMap.set(showKey, entry);
    }
    if (subgroup) entry.subgroups.add(subgroup);
    for (const ep of episodes) {
      if (!Number.isFinite(ep)) continue;
      const dedupeKey = `${showKey}:${ep}`;
      if (!newEpSeen.has(dedupeKey)) {
        newEpSeen.add(dedupeKey);
        entry.episodes.add(ep);
      }
    }
  };

  const recordOrganized = (
    subId: string,
    officialTitle: string,
    season: number,
    episodes: number[]
  ) => {
    const showKey = subId || `${officialTitle.toLowerCase()}|${season}`;
    let entry = orgShowMap.get(showKey);
    if (!entry) {
      entry = { officialTitle, season, episodes: new Set(), subgroups: new Set() };
      orgShowMap.set(showKey, entry);
    }
    for (const ep of episodes) {
      if (!Number.isFinite(ep)) continue;
      const dedupeKey = `${showKey}:${ep}`;
      if (!orgEpSeen.has(dedupeKey)) {
        orgEpSeen.add(dedupeKey);
        entry.episodes.add(ep);
      }
    }
  };

  const recordFinished = (officialTitle: string) => {
    const normalized = officialTitle.trim().toLowerCase();
    if (!normalized || finishedSeen.has(normalized)) return;
    finishedSeen.add(normalized);
    finishedTitles.push(officialTitle.trim());
  };

  const recordAlert = (
    subId: string,
    officialTitle: string,
    season: number,
    reason: string
  ) => {
    const cleanReason = reason.trim();
    if (!cleanReason) return;
    const key = `${subId || officialTitle.toLowerCase()}:${cleanReason}`;
    if (alertSeen.has(key)) return;
    alertSeen.add(key);
    alerts.push({ officialTitle, season, reason: cleanReason });
  };

  for (const ev of events) {
    if (ev.type === "new_episodes") {
      recordNew(ev.subscriptionId, ev.officialTitle, ev.season, ev.episodes || [], ev.subgroup);
    } else if (ev.type === "organized") {
      recordOrganized(ev.subscriptionId, ev.officialTitle, ev.season, ev.episodes || []);
    } else if (ev.type === "finished") {
      recordFinished(ev.officialTitle);
    } else if (ev.type === "alert") {
      recordAlert(ev.subscriptionId, ev.officialTitle, ev.season, ev.detail || "巡检异常");
    }
  }

  if (checkResult) {
    for (const u of checkResult.updates || []) {
      recordNew(u.subscriptionId, u.officialTitle, u.season, u.episodes || [], u.subgroup);
      if (u.finishedNow) {
        recordFinished(u.officialTitle);
      }
    }
    for (const o of checkResult.organizedDetails || []) {
      recordOrganized(o.subscriptionId, o.officialTitle, o.season, o.episodes || []);
    }
    for (const title of checkResult.finishedTitles || []) {
      recordFinished(title);
    }
    for (const a of checkResult.alertDetails || []) {
      recordAlert(a.subscriptionId, a.officialTitle, a.season, a.reason);
    }
  }

  return {
    newShows: Array.from(newShowMap.values()).filter((e) => e.episodes.size > 0),
    organizedShows: Array.from(orgShowMap.values()).filter((e) => e.episodes.size > 0),
    finishedTitles,
    alerts,
    newEpisodesCount: newEpSeen.size,
    organizedEpisodesCount: orgEpSeen.size,
    finishedCount: finishedTitles.length,
    alertsCount: alerts.length,
  };
}

function buildScheduleLines(diagnostics: SubscriptionDiagnostic[]): string[] {
  const byWeekday = new Map<number, SubscriptionDiagnostic[]>();
  const unknown: SubscriptionDiagnostic[] = [];

  for (const d of diagnostics) {
    if (d.subscription.status !== "active") continue;
    if (d.airWeekday && d.airWeekday >= 1 && d.airWeekday <= 7) {
      const list = byWeekday.get(d.airWeekday) || [];
      list.push(d);
      byWeekday.set(d.airWeekday, list);
    } else {
      unknown.push(d);
    }
  }

  const lines: string[] = [];
  for (let wd = 1; wd <= 7; wd++) {
    const shows = byWeekday.get(wd);
    if (!shows || shows.length === 0) continue;
    const names = shows
      .map((d) => `《${escapeHtml(d.subscription.officialTitle)}》`)
      .join("、");
    lines.push(`• <b>${formatWeekdayLabel(wd)}</b>：${names}`);
  }
  if (unknown.length > 0) {
    const names = unknown
      .map((d) => `《${escapeHtml(d.subscription.officialTitle)}》`)
      .join("、");
    lines.push(`• <b>待定</b>：${names}`);
  }
  return lines;
}

function buildDiagnosticLines(diagnostics: SubscriptionDiagnostic[]): string[] {
  const active = diagnostics.filter((d) => d.subscription.status === "active");
  return active.map((d) => {
    const sub = d.subscription;
    const dlRange = SubscriptionService.formatEpisodeRanges(sub.downloadedEpisodes || []);
    const totalPart = sub.totalEps
      ? `（${(sub.downloadedEpisodes || []).length}/${sub.totalEps}）`
      : "";
    const flags: string[] = [];
    if (d.missingEpisodes.length > 0) {
      flags.push(`缺集 ${SubscriptionService.formatEpisodeRanges(d.missingEpisodes)}`);
    }
    if (d.pendingCount > 0) {
      flags.push(`待整理 ${d.pendingCount}`);
    }
    if (d.unhealthy && d.missingEpisodes.length === 0 && d.pendingCount === 0) {
      flags.push(`连续失败 ${sub.consecutiveFailures || 0}`);
    }
    const flagSuffix = flags.length > 0 ? ` · ⚠️ ${flags.join("，")}` : "";
    return `• 《<b>${escapeHtml(sub.officialTitle)}</b>》 (S${sub.season})：已收 ${dlRange}${totalPart}${flagSuffix}`;
  });
}

function buildUnhealthyLines(diagnostics: SubscriptionDiagnostic[]): string[] {
  const items = diagnostics.filter((d) => d.unhealthy || d.pendingCount > 0);
  return items.map((d) => {
    const sub = d.subscription;
    const reasons: string[] = [];
    if ((sub.consecutiveFailures || 0) >= 3) {
      reasons.push(`连续失败 ${sub.consecutiveFailures} 次`);
    }
    if (d.failedPendingCount > 0) {
      reasons.push(`整理失败 ${d.failedPendingCount} 项`);
    }
    if (d.stalePendingCount > 0) {
      reasons.push(`滞留超 48h ${d.stalePendingCount} 项`);
    } else if (d.pendingCount > 0) {
      reasons.push(`待整理 ${d.pendingCount} 项`);
    }
    if (sub.lastError && reasons.length > 0) {
      reasons.push(escapeHtml(sub.lastError));
    }
    return `• 《<b>${escapeHtml(sub.officialTitle)}</b>》 (S${sub.season})：${reasons.join(" · ") || "状态异常"}`;
  });
}

/**
 * Renders an immediate check-run summary in Telegram HTML.
 * Returns null on a quiet run with no updates, completions, finishes, alerts, or legacy details.
 */
export function renderCheckRunSummary(res: CheckSubResult): string | null {
  const updates = res.updates || [];
  const organizedDetails = res.organizedDetails || [];
  const finishedTitles = res.finishedTitles || [];
  const alertDetails = res.alertDetails || [];

  const hasStructured =
    updates.length > 0 ||
    organizedDetails.length > 0 ||
    finishedTitles.length > 0 ||
    alertDetails.length > 0;
  const hasLegacyDetails = !hasStructured && res.details.length > 0;

  if (!hasStructured && !hasLegacyDetails) {
    return null;
  }

  const sections: string[] = ["🔄 <b>追更巡检完成</b>"];

  if (updates.length > 0) {
    const totalNew =
      res.newEpisodesCount ||
      updates.reduce((acc, u) => acc + (u.episodes?.length || 0), 0);
    const lines = updates.map((u) => {
      const epStr = formatEpisodeNumbers(u.episodes || []);
      const groupPart = u.subgroup ? ` · ${escapeHtml(u.subgroup)}` : "";
      const statusText = u.organizedNow
        ? "✅ 已自动整理重命名"
        : "⏳ 离线中，完成后将自动整理";
      const finishText = u.finishedNow ? " · 🎊 已自动完结" : "";
      return `• 《<b>${escapeHtml(u.officialTitle)}</b>》 (S${u.season})：第 <b>${epStr}</b> 集${groupPart}\n  ${statusText}${finishText}`;
    });
    sections.push(`🆕 <b>新集推送 (${totalNew} 集)</b>\n${lines.join("\n")}`);
  }

  if (organizedDetails.length > 0) {
    const lines = organizedDetails.map((o) => {
      const epStr = formatEpisodeNumbers(o.episodes || []);
      return `• 《<b>${escapeHtml(o.officialTitle)}</b>》 (S${o.season})：第 <b>${epStr}</b> 集（重命名 ${o.renamedCount} 个文件）`;
    });
    sections.push(`🧹 <b>补整理完成</b>\n${lines.join("\n")}`);
  }

  if (finishedTitles.length > 0) {
    const lines = finishedTitles.map((t) => `• 《<b>${escapeHtml(t)}</b>》`);
    sections.push(`🎊 <b>已自动完结</b>\n${lines.join("\n")}`);
  }

  if (alertDetails.length > 0) {
    const lines = alertDetails.map((a) => {
      const meta: string[] = [];
      if (a.consecutiveFailures && a.consecutiveFailures > 0) {
        meta.push(`连续失败 ${a.consecutiveFailures} 次`);
      }
      if (a.staleHours && a.staleHours > 0) {
        meta.push(`滞留 ${a.staleHours} 小时`);
      }
      const metaPart = meta.length > 0 ? `（${meta.join("，")}）` : "";
      return `• 《<b>${escapeHtml(a.officialTitle)}</b>》 (S${a.season})：${escapeHtml(a.reason)}${metaPart}`;
    });
    sections.push(`⚠️ <b>异常提醒</b>\n${lines.join("\n")}`);
  }

  if (hasLegacyDetails) {
    sections.push(res.details.map((d) => `• ${escapeHtml(d)}`).join("\n"));
  }

  if (res.deferred && res.deferred > 0) {
    sections.push(`<i>注：本轮有 ${res.deferred} 部订阅顺延至下次巡检。</i>`);
  }

  return sections.join("\n\n");
}

/**
 * Renders the daily 20:00 Shanghai digest. Sets `shouldSend: false` on completely quiet days.
 */
export function renderDailyDigest(input: {
  now: Date;
  subs: AnimeSubscription[];
  diagnostics: SubscriptionDiagnostic[];
  todayEvents: SubscriptionActivityEvent[];
  checkResult?: CheckSubResult;
}): { shouldSend: boolean; text: string } {
  const parts = getShanghaiDateParts(input.now);
  const tomorrowWeekday = parts.weekday === 7 ? 1 : parts.weekday + 1;
  const merged = mergeActivitySummary(input.todayEvents, input.checkResult);

  const hasTodayActivity =
    merged.newEpisodesCount > 0 ||
    merged.organizedEpisodesCount > 0 ||
    merged.finishedCount > 0 ||
    merged.alertsCount > 0;
  const hasCheckActivity = Boolean(
    input.checkResult &&
      ((input.checkResult.updates?.length || 0) > 0 ||
        (input.checkResult.organizedDetails?.length || 0) > 0 ||
        (input.checkResult.finishedTitles?.length || 0) > 0 ||
        (input.checkResult.alertDetails?.length || 0) > 0)
  );
  const unhealthyLines = buildUnhealthyLines(input.diagnostics);
  const hasAlertsOrPending = unhealthyLines.length > 0 || merged.alerts.length > 0;
  const tomorrowShows = input.diagnostics.filter(
    (d) => d.subscription.status === "active" && d.airWeekday === tomorrowWeekday
  );

  const shouldSend =
    hasTodayActivity || hasCheckActivity || hasAlertsOrPending || tomorrowShows.length > 0;

  const sections: string[] = [
    `📅 <b>追更日报</b>（${parts.dateStr} ${formatWeekdayLabel(parts.weekday)}）`,
  ];

  if (merged.newShows.length > 0) {
    const lines = merged.newShows.map((entry) => {
      const epStr = formatEpisodeNumbers(Array.from(entry.episodes));
      const groups =
        entry.subgroups.size > 0
          ? ` · ${escapeHtml(Array.from(entry.subgroups).join("/"))}`
          : "";
      return `• 《<b>${escapeHtml(entry.officialTitle)}</b>》 (S${entry.season})：第 <b>${epStr}</b> 集${groups}`;
    });
    sections.push(`🆕 <b>今日新更 (${merged.newEpisodesCount} 集)</b>\n${lines.join("\n")}`);
  }

  if (merged.organizedShows.length > 0) {
    const lines = merged.organizedShows.map((entry) => {
      const epStr = formatEpisodeNumbers(Array.from(entry.episodes));
      return `• 《<b>${escapeHtml(entry.officialTitle)}</b>》 (S${entry.season})：第 <b>${epStr}</b> 集`;
    });
    sections.push(`🧹 <b>今日补整理 (${merged.organizedEpisodesCount} 集)</b>\n${lines.join("\n")}`);
  }

  if (merged.finishedTitles.length > 0) {
    const lines = merged.finishedTitles.map((t) => `• 《<b>${escapeHtml(t)}</b>》`);
    sections.push(`🎊 <b>今日完结 (${merged.finishedCount} 部)</b>\n${lines.join("\n")}`);
  }

  if (hasAlertsOrPending) {
    const lines: string[] = [...unhealthyLines];
    for (const a of merged.alerts) {
      lines.push(
        `• 《<b>${escapeHtml(a.officialTitle)}</b>》 (S${a.season})：${escapeHtml(a.reason)}`
      );
    }
    sections.push(`⚠️ <b>待处理 / 异常提醒</b>\n${lines.join("\n")}`);
  }

  if (tomorrowShows.length > 0) {
    const lines = tomorrowShows.map((d) => {
      const sub = d.subscription;
      const nextPart = d.nextEpisode
        ? `（第 ${String(d.nextEpisode.ep && d.nextEpisode.ep > 0 ? d.nextEpisode.ep : d.nextEpisode.sort).padStart(2, "0")} 集）`
        : "";
      return `• 《<b>${escapeHtml(sub.officialTitle)}</b>》 (S${sub.season})${nextPart}`;
    });
    sections.push(
      `🗓 <b>明日播出（${formatWeekdayLabel(tomorrowWeekday)}）</b>\n${lines.join("\n")}`
    );
  }

  return { shouldSend, text: sections.join("\n\n") };
}

/**
 * Renders the fixed Sunday 20:00 Shanghai full weekly digest.
 */
export function renderWeeklyDigest(input: {
  now: Date;
  subs: AnimeSubscription[];
  diagnostics: SubscriptionDiagnostic[];
  weekEvents: SubscriptionActivityEvent[];
  checkResult?: CheckSubResult;
}): string {
  const parts = getShanghaiDateParts(input.now);
  const merged = mergeActivitySummary(input.weekEvents, input.checkResult);

  const activeCount = input.subs.filter((s) => s.status === "active").length;
  const pausedCount = input.subs.filter((s) => s.status === "paused").length;
  const finishedTotal = input.subs.filter((s) => s.status === "finished").length;

  const sections: string[] = [
    `📊 <b>追更周报</b>（${parts.weekKey} · 截至 ${parts.dateStr}）`,
    [
      "📈 <b>本周统计</b>",
      `• 新更推送：<b>${merged.newEpisodesCount}</b> 集`,
      `• 补整理完成：<b>${merged.organizedEpisodesCount}</b> 集`,
      `• 本周完结：<b>${merged.finishedCount}</b> 部`,
      `• 订阅概览：追更中 <b>${activeCount}</b> / 暂停 <b>${pausedCount}</b> / 已完结 <b>${finishedTotal}</b>`,
    ].join("\n"),
  ];

  if (merged.newShows.length > 0) {
    const lines = merged.newShows.map((entry) => {
      const epStr = SubscriptionService.formatEpisodeRanges(Array.from(entry.episodes));
      const groups =
        entry.subgroups.size > 0
          ? ` · ${escapeHtml(Array.from(entry.subgroups).join("/"))}`
          : "";
      return `• 《<b>${escapeHtml(entry.officialTitle)}</b>》 (S${entry.season})：第 <b>${epStr}</b> 集${groups}`;
    });
    sections.push(`🆕 <b>本周更新</b>\n${lines.join("\n")}`);
  }

  if (merged.finishedTitles.length > 0) {
    const lines = merged.finishedTitles.map((t) => `• 《<b>${escapeHtml(t)}</b>》`);
    sections.push(`🎊 <b>本周完结</b>\n${lines.join("\n")}`);
  }

  const diagLines = buildDiagnosticLines(input.diagnostics);
  if (diagLines.length > 0) {
    sections.push(`📺 <b>在追进度与缺集诊断</b>\n${diagLines.join("\n")}`);
  } else {
    sections.push("📺 <b>在追进度与缺集诊断</b>\n• 当前暂无追更中的番剧");
  }

  const unhealthyLines = buildUnhealthyLines(input.diagnostics);
  if (unhealthyLines.length > 0 || merged.alerts.length > 0) {
    const lines: string[] = [...unhealthyLines];
    for (const a of merged.alerts) {
      lines.push(
        `• 《<b>${escapeHtml(a.officialTitle)}</b>》 (S${a.season})：${escapeHtml(a.reason)}`
      );
    }
    sections.push(`⚠️ <b>待整理 / 异常告警</b>\n${lines.join("\n")}`);
  }

  const scheduleLines = buildScheduleLines(input.diagnostics);
  if (scheduleLines.length > 0) {
    sections.push(`🗓 <b>下周播出表</b>\n${scheduleLines.join("\n")}`);
  }

  return sections.join("\n\n");
}

/**
 * Renders the on-demand subscription dashboard for `/summary` and the `/subs` summary button.
 */
export function renderManualSummary(input: {
  now: Date;
  subs: AnimeSubscription[];
  diagnostics: SubscriptionDiagnostic[];
  recentEvents: SubscriptionActivityEvent[];
}): string {
  const parts = getShanghaiDateParts(input.now);
  const merged = mergeActivitySummary(input.recentEvents);

  const activeCount = input.subs.filter((s) => s.status === "active").length;
  const pausedCount = input.subs.filter((s) => s.status === "paused").length;
  const finishedTotal = input.subs.filter((s) => s.status === "finished").length;
  const unhealthyCount = input.diagnostics.filter((d) => d.unhealthy).length;
  const missingShowsCount = input.diagnostics.filter(
    (d) => d.subscription.status === "active" && d.missingEpisodes.length > 0
  ).length;

  const sections: string[] = [
    `📋 <b>追更总览</b>（${parts.dateStr} ${formatWeekdayLabel(parts.weekday)}）`,
    [
      `• 订阅总数：<b>${input.subs.length}</b>（追更中 ${activeCount} / 暂停 ${pausedCount} / 已完结 ${finishedTotal}）`,
      `• 健康检查：异常 <b>${unhealthyCount}</b> 部 · 疑似缺集 <b>${missingShowsCount}</b> 部`,
    ].join("\n"),
    [
      "🕒 <b>近 7 天动态</b>",
      `• 新更推送：<b>${merged.newEpisodesCount}</b> 集 · 补整理：<b>${merged.organizedEpisodesCount}</b> 集 · 完结：<b>${merged.finishedCount}</b> 部 · 告警：<b>${merged.alertsCount}</b> 条`,
    ].join("\n"),
  ];

  const diagLines = buildDiagnosticLines(input.diagnostics);
  if (diagLines.length > 0) {
    sections.push(`📺 <b>在追进度与缺集</b>\n${diagLines.join("\n")}`);
  } else {
    sections.push("📺 <b>在追进度与缺集</b>\n• 当前暂无追更中的番剧");
  }

  const unhealthyLines = buildUnhealthyLines(input.diagnostics);
  if (unhealthyLines.length > 0) {
    sections.push(`⚠️ <b>待整理 / 异常项</b>\n${unhealthyLines.join("\n")}`);
  }

  const scheduleLines = buildScheduleLines(input.diagnostics);
  if (scheduleLines.length > 0) {
    sections.push(`🗓 <b>每周播出概览</b>\n${scheduleLines.join("\n")}`);
  }

  return sections.join("\n\n");
}

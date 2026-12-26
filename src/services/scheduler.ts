import {
  AnimeRelease,
  AnimeSubscription,
  CheckSubAlertDetail,
  CheckSubResult,
  Env,
  PendingOrganizeItem,
  SubtitleLangTag,
  SubscriptionActivityEvent,
} from "../types";
import {
  detectSubtitleLangTag,
  extractReleaseVersion,
  normalizeQuality,
} from "../utils/parser";
import { AgentProfileService } from "./agentProfile";
import { searchAnimeResources } from "./aggregator";
import { ReleaseClusterService } from "./cluster";
import { StorageService } from "./storage";
import { SubscriptionService } from "./subscription";
import {
  diagnoseSubscriptions,
  getShanghaiDateParts,
  renderCheckRunSummary,
  renderDailyDigest,
  renderWeeklyDigest,
} from "./subscriptionDigest";
import { TelegramService } from "./telegram";
import { U115Client } from "./u115";
import { extractExplicitSeason } from "./u115/organize";

const DEFAULT_MAX_SUBREQUESTS = 40;
const DAY_MS = 24 * 3600 * 1000;
const STALE_PENDING_MS = 48 * 3600 * 1000;
const MISSING_GRACE_MS = 5 * 60 * 1000;

export interface SelectedEpisodeCandidate {
  release: AnimeRelease;
  logicalEpisode: number;
  rawEpisode: number;
}

export interface CheckSubOutcome {
  result: CheckSubResult;
  authOk: boolean;
  authError?: "115_NOT_AUTHENTICATED" | "115_AUTH_EXPIRED";
  authMessage?: string;
}

function extractMagnetHash(magnet: string): string {
  const match = magnet.match(/btih:([a-f0-9]{40})/i);
  return match ? match[1].toLowerCase() : "";
}

function matchesTextKeyword(rel: AnimeRelease, lowerKeyword: string): boolean {
  return (
    (rel.group || "").toLowerCase().includes(lowerKeyword) ||
    (rel.rawTitle || "").toLowerCase().includes(lowerKeyword)
  );
}

function matchesLangPref(tag: SubtitleLangTag, pref: NonNullable<AnimeSubscription["preferredLang"]>): boolean {
  if (pref === "CHS_JP") return tag === "CHS_JP";
  if (pref === "CHS_CHT") return tag === "CHS_CHT";
  if (pref === "CHS") return tag === "CHS" || tag === "CHS_JP" || tag === "CHS_CHT";
  if (pref === "CHT") return tag === "CHT" || tag === "CHS_CHT";
  return true;
}

/**
 * Selects the best single-episode candidate per logical episode for a subscription,
 * enforcing season guards, episode offset mapping, air-date sanity checks,
 * downloaded/pending deduplication, and lightweight preference filtering.
 */
export function selectEpisodesForSubscription(
  sub: AnimeSubscription,
  releases: AnimeRelease[],
  now: Date = new Date(),
  options?: { blockedSubgroups?: string[] }
): SelectedEpisodeCandidate[] {
  void now;
  const offset = sub.episodeOffset || 0;
  const startEp = sub.startEpisode || 1;
  const downloadedSet = new Set(sub.downloadedEpisodes || []);
  const activePendingSet = new Set(
    (sub.pendingOrganize || []).filter((item) => !item.failed).map((item) => item.episode)
  );
  const lockedSubLower = sub.subgroup?.trim().toLowerCase() || "";
  const blockedSubgroupsLower =
    !lockedSubLower && Array.isArray(options?.blockedSubgroups)
      ? options.blockedSubgroups.map((g) => g.trim().toLowerCase()).filter(Boolean)
      : [];
  const lastSubLower = !lockedSubLower ? sub.lastSubgroup?.trim().toLowerCase() || "" : "";
  const airDateMs = sub.airDate ? Date.parse(sub.airDate) : NaN;

  const byLogicalEp = new Map<number, SelectedEpisodeCandidate[]>();

  for (const r of releases) {
    if (r.isBatch || !Array.isArray(r.episodes) || r.episodes.length === 0) {
      continue;
    }

    const rawEp = r.episodes[0];
    if (typeof rawEp !== "number" || !Number.isFinite(rawEp)) {
      continue;
    }

    const explicitSeason = extractExplicitSeason(r.rawTitle);
    if (explicitSeason !== null && explicitSeason !== sub.season) {
      continue;
    }

    let logicalEp: number;
    if (offset > 0) {
      if (explicitSeason === sub.season && rawEp <= offset) {
        logicalEp = rawEp;
      } else if (rawEp > offset) {
        logicalEp = rawEp - offset;
      } else {
        continue;
      }
    } else {
      logicalEp = rawEp;
      if (sub.season > 1 && explicitSeason === null) {
        const pubDateMs = r.pubDate ? Date.parse(r.pubDate) : NaN;
        if (
          Number.isFinite(airDateMs) &&
          Number.isFinite(pubDateMs) &&
          airDateMs - pubDateMs > 30 * DAY_MS
        ) {
          continue;
        }
        if (sub.totalEps && logicalEp > sub.totalEps + 2) {
          continue;
        }
      }
    }

    if (logicalEp < startEp) {
      continue;
    }
    if (downloadedSet.has(logicalEp) || activePendingSet.has(logicalEp)) {
      continue;
    }

    if (lockedSubLower && !matchesTextKeyword(r, lockedSubLower)) {
      continue;
    }
    if (
      blockedSubgroupsLower.length > 0 &&
      blockedSubgroupsLower.some((b) => matchesTextKeyword(r, b))
    ) {
      continue;
    }
    if (
      sub.preferredQuality &&
      sub.preferredQuality !== "any" &&
      normalizeQuality(r.quality) !== sub.preferredQuality
    ) {
      continue;
    }
    if (sub.preferredLang && sub.preferredLang !== "any") {
      const tag = r.langTag ?? detectSubtitleLangTag(r.rawTitle, r.lang);
      if (!matchesLangPref(tag, sub.preferredLang)) {
        continue;
      }
    }

    const list = byLogicalEp.get(logicalEp) || [];
    list.push({ release: r, logicalEpisode: logicalEp, rawEpisode: rawEp });
    byLogicalEp.set(logicalEp, list);
  }

  const prefs = {
    subgroup: sub.subgroup,
    lastSubgroup: sub.lastSubgroup,
    preferredQuality: sub.preferredQuality,
    preferredLang: sub.preferredLang,
  };

  const selected: SelectedEpisodeCandidate[] = [];
  for (const [, candidates] of byLogicalEp.entries()) {
    let pool = candidates;
    if (lastSubLower) {
      const stickyMatches = candidates.filter((c) => matchesTextKeyword(c.release, lastSubLower));
      if (stickyMatches.length > 0) {
        pool = stickyMatches;
      }
    }

    let best = pool[0];
    let bestScore = ReleaseClusterService.scoreRelease(best.release, prefs);
    let bestVersion = extractReleaseVersion(best.release.rawTitle);

    for (let i = 1; i < pool.length; i++) {
      const cand = pool[i];
      const score = ReleaseClusterService.scoreRelease(cand.release, prefs);
      const version = extractReleaseVersion(cand.release.rawTitle);
      if (score > bestScore || (score === bestScore && version > bestVersion)) {
        best = cand;
        bestScore = score;
        bestVersion = version;
      }
    }

    selected.push(best);
  }

  return selected.sort((a, b) => a.logicalEpisode - b.logicalEpisode);
}

function getSucceededPushEpisodes(
  candidates: SelectedEpisodeCandidate[],
  pushRes: { state: boolean; result?: any }
): SelectedEpisodeCandidate[] {
  if (Array.isArray(pushRes.result)) {
    const succeeded: SelectedEpisodeCandidate[] = [];
    candidates.forEach((cand, idx) => {
      const epHash = extractMagnetHash(cand.release.magnet);
      const itemRes =
        (epHash
          ? pushRes.result.find(
              (r: any) =>
                String(r?.info_hash || "").toLowerCase() === epHash ||
                String(r?.url || "").toLowerCase().includes(epHash)
            )
          : undefined) ?? pushRes.result[idx];

      if (itemRes && Boolean(itemRes.state)) {
        succeeded.push(cand);
      } else if (itemRes && itemRes.state === undefined && pushRes.state) {
        succeeded.push(cand);
      }
    });
    return succeeded;
  }

  return pushRes.state ? [...candidates] : [];
}

function buildTaskByHashMap(tasks: any[]): Map<string, any> {
  const map = new Map<string, any>();
  for (const task of tasks) {
    const hash = String(task?.info_hash || "").trim().toLowerCase();
    if (hash) {
      map.set(hash, task);
    }
  }
  return map;
}

function findTaskByHash(tasks: any[], taskByHash: Map<string, any>, hash: string): any | undefined {
  if (!hash) return undefined;
  const direct = taskByHash.get(hash);
  if (direct) return direct;
  return tasks.find((t) => String(t?.url || "").toLowerCase().includes(hash));
}

function toPendingItem(
  cand: SelectedEpisodeCandidate,
  nowIso: string,
  overrides?: Partial<PendingOrganizeItem>
): PendingOrganizeItem {
  return {
    episode: cand.logicalEpisode,
    rawEpisode: cand.rawEpisode,
    hash: extractMagnetHash(cand.release.magnet),
    rawTitle: cand.release.rawTitle,
    pushedAt: nowIso,
    attempts: 0,
    ...overrides,
  };
}

function mergePendingItems(
  existing: PendingOrganizeItem[],
  incoming: PendingOrganizeItem[]
): PendingOrganizeItem[] {
  const merged = [...existing];
  for (const item of incoming) {
    const itemHash = (item.hash || "").toLowerCase();
    const existingIdx = merged.findIndex(
      (e) =>
        (itemHash && (e.hash || "").toLowerCase() === itemHash) ||
        e.episode === item.episode
    );
    if (existingIdx >= 0) {
      merged[existingIdx] = item;
    } else {
      merged.push(item);
    }
  }
  return merged;
}

export class SubscriptionScheduler {
  static readonly MAX_SUBREQUEST_BUDGET = DEFAULT_MAX_SUBREQUESTS;

  /**
   * Main entry for scheduled or manual subscription check.
   */
  static async runCheck(
    env: Env,
    manualNotifyChatId?: number | string,
    options?: {
      maxSubrequests?: number;
      subscriptionId?: string;
      suppressSummaryMessage?: boolean;
      now?: Date;
    }
  ): Promise<CheckSubResult> {
    const { result } = await this.runCheckInternal(env, manualNotifyChatId, options);
    return result;
  }

  /**
   * Detailed entry for scheduled or manual subscription check that also exposes
   * 115 auth failure status without repeating login verification.
   */
  static async runCheckDetailed(
    env: Env,
    manualNotifyChatId?: number | string,
    options?: {
      maxSubrequests?: number;
      subscriptionId?: string;
      suppressSummaryMessage?: boolean;
      now?: Date;
    }
  ): Promise<CheckSubOutcome> {
    return this.runCheckInternal(env, manualNotifyChatId, options);
  }

  /**
   * Cron entry point: runs a subscription check every 4 hours and merges results into
   * a single daily (20:00 Asia/Shanghai) or weekly (Sunday 20:00 Asia/Shanghai) digest.
   */
  static async runScheduled(
    env: Env,
    cron?: string,
    options?: { now?: Date; maxSubrequests?: number }
  ): Promise<CheckSubResult> {
    const now = options?.now ?? new Date();
    const parts = getShanghaiDateParts(now);
    const isEvening = parts.hour === 20;
    const subService = new SubscriptionService(env.CONFIG_KV);
    const digestState = await subService.getDigestState();
    const isWeekly =
      isEvening && parts.weekday === 7 && digestState.lastWeeklyKey !== parts.weekKey;
    const isDaily =
      isEvening && !isWeekly && digestState.lastDailyDate !== parts.dateStr;

    console.log(
      `[Scheduler] runScheduled (cron: ${cron || "manual"}, shanghai: ${parts.dateStr} ${parts.hour}:00, wd=${parts.weekday}, weekly=${isWeekly}, daily=${isDaily})`
    );

    const { result, authOk } = await this.runCheckInternal(env, undefined, {
      suppressSummaryMessage: isWeekly || isDaily,
      now,
      maxSubrequests: options?.maxSubrequests,
    });

    if (!authOk) {
      return result;
    }

    if (isWeekly || isDaily) {
      const tg = new TelegramService(env.TG_BOT_TOKEN);
      const allSubs = await subService.getAllSubscriptions();
      const diagnostics = await diagnoseSubscriptions(allSubs, env.CONFIG_KV, now, {
        fetchBangumi: true,
        maxBangumiFetches: 6,
      });

      if (isWeekly) {
        const weekEvents = await subService.getActivityEvents(parts.weekStartIso);
        const shouldSendWeekly =
          allSubs.length > 0 ||
          weekEvents.length > 0 ||
          result.updated > 0 ||
          (result.organizedCount || 0) > 0 ||
          (result.alertsCount || 0) > 0;

        if (shouldSendWeekly && env.TG_BOT_TOKEN && env.TG_ADMIN_ID) {
          const weeklyText = renderWeeklyDigest({
            now,
            subs: allSubs,
            diagnostics,
            weekEvents,
            checkResult: result,
          });
          await tg.sendMessage(env.TG_ADMIN_ID, weeklyText, { parse_mode: "HTML" });
        }

        await subService.saveDigestState({
          ...digestState,
          lastWeeklyKey: parts.weekKey,
          lastDailyDate: parts.dateStr,
        });
      } else {
        const todayEvents = await subService.getActivityEvents(parts.dayStartIso);
        const daily = renderDailyDigest({
          now,
          subs: allSubs,
          diagnostics,
          todayEvents,
          checkResult: result,
        });

        if (daily.shouldSend && env.TG_BOT_TOKEN && env.TG_ADMIN_ID) {
          await tg.sendMessage(env.TG_ADMIN_ID, daily.text, { parse_mode: "HTML" });
        }

        await subService.saveDigestState({
          ...digestState,
          lastDailyDate: parts.dateStr,
        });
      }
    }

    return result;
  }

  private static async runCheckInternal(
    env: Env,
    manualNotifyChatId?: number | string,
    options?: {
      maxSubrequests?: number;
      subscriptionId?: string;
      suppressSummaryMessage?: boolean;
      now?: Date;
    }
  ): Promise<CheckSubOutcome> {
    const now = options?.now ?? new Date();
    const nowIso = now.toISOString();
    const nowMs = now.getTime();
    const parts = getShanghaiDateParts(now);
    const yesterdayWeekday = parts.weekday === 1 ? 7 : parts.weekday - 1;

    const tg = new TelegramService(env.TG_BOT_TOKEN);
    const storage = new StorageService(env.CONFIG_KV);
    const subService = new SubscriptionService(env.CONFIG_KV);
    const targetChatId = manualNotifyChatId || env.TG_ADMIN_ID;
    const maxSubrequests = options?.maxSubrequests ?? DEFAULT_MAX_SUBREQUESTS;
    let estimatedSubrequests = 0;

    const result: CheckSubResult = {
      total: 0,
      checked: 0,
      updated: 0,
      newEpisodesCount: 0,
      details: [],
      deferred: 0,
      organizedCount: 0,
      finishedCount: 0,
      alertsCount: 0,
      updates: [],
      organizedDetails: [],
      alertDetails: [],
      finishedTitles: [],
    };

    // 1. Check user config & 115 login status
    const config = await storage.getUserConfig();
    if (!config || !config.cookie) {
      console.warn("[Scheduler] No 115 user config found.");
      if (env.TG_BOT_TOKEN && targetChatId) {
        await tg.sendMessage(
          targetChatId,
          "⚠️ <b>新番定时追更提示</b>：尚未登录 115 网盘，请先发送 <code>/login</code> 扫码绑定！",
          { parse_mode: "HTML" }
        );
      }
      return {
        result,
        authOk: false,
        authError: "115_NOT_AUTHENTICATED",
        authMessage: "尚未登录 115 网盘，请先完成扫码绑定",
      };
    }

    const client = new U115Client(config.cookie);
    estimatedSubrequests += 1;
    const userInfo = await client.getUserInfo();
    if (!userInfo) {
      console.warn("[Scheduler] 115 cookie is expired or invalid.");
      if (env.TG_BOT_TOKEN && targetChatId) {
        await tg.sendMessage(
          targetChatId,
          "⚠️ <b>新番定时追更告警</b>：115 登录凭证已失效，自动追更已暂停，请发送 <code>/login</code> 重新扫码登录！",
          { parse_mode: "HTML" }
        );
      }
      return {
        result,
        authOk: false,
        authError: "115_AUTH_EXPIRED",
        authMessage: "115 登录凭证已失效或已过期，请重新扫码登录",
      };
    }

    const allSubs = await subService.getAllSubscriptions();
    result.total = allSubs.length;
    const rootCid = config.anime_root_cid || "0";
    const activityEvents: Array<Omit<SubscriptionActivityEvent, "id">> = [];

    // Phase 1: Delayed Organize Closure
    const pendingSubs = allSubs.filter((s) => {
      if (options?.subscriptionId && s.id !== options.subscriptionId) return false;
      return Array.isArray(s.pendingOrganize) && s.pendingOrganize.length > 0;
    });

    if (pendingSubs.length > 0 && estimatedSubrequests + 2 <= maxSubrequests) {
      let offlineTasks: any[] = [];
      let offlineTasksFetched = false;
      try {
        estimatedSubrequests += 2;
        offlineTasks = await client.getOfflineTasks();
        offlineTasksFetched = true;
      } catch (err) {
        console.warn("[Scheduler] Failed to fetch offline tasks in Phase 1:", err);
      }

      if (offlineTasksFetched) {
        const taskByHash = buildTaskByHashMap(offlineTasks);

        for (const sub of pendingSubs) {
          const currentPending = sub.pendingOrganize || [];
          const readyItems: PendingOrganizeItem[] = [];
          const remainingPending: PendingOrganizeItem[] = [];
          const phase1Alerts: CheckSubAlertDetail[] = [];
          let changed = false;

          for (const item of currentPending) {
            const itemHash = (item.hash || "").trim().toLowerCase();
            const task = findTaskByHash(offlineTasks, taskByHash, itemHash);
            const isTaskCompleted = Boolean(task && (task.status === 2 || task.percentDone === 100));
            const isTaskFailed = Boolean(task && task.status === -1);
            const pushedMs = Date.parse(item.pushedAt);
            const ageMs = Number.isFinite(pushedMs) ? nowMs - pushedMs : 0;
            const isStale = Number.isFinite(pushedMs) && ageMs >= STALE_PENDING_MS;
            const isMissingAfterGrace = !task && Number.isFinite(pushedMs) && ageMs > MISSING_GRACE_MS;

            if (isTaskCompleted) {
              readyItems.push(item);
              continue;
            }

            if (item.failed === true) {
              remainingPending.push(item);
              continue;
            }

            if (isTaskFailed) {
              const reason = String(task?.error_msg || "115 离线下载失败");
              remainingPending.push({
                ...item,
                failed: true,
                lastAttemptAt: nowIso,
                lastError: reason,
              });
              phase1Alerts.push({
                subscriptionId: sub.id,
                officialTitle: sub.officialTitle,
                season: sub.season,
                reason,
              });
              changed = true;
              continue;
            }

            if (isStale) {
              const reason = String(task?.error_msg || "离线任务超时(>48h)");
              const staleHours = Math.max(1, Math.floor(ageMs / (3600 * 1000)));
              remainingPending.push({
                ...item,
                failed: true,
                lastAttemptAt: nowIso,
                lastError: reason,
              });
              phase1Alerts.push({
                subscriptionId: sub.id,
                officialTitle: sub.officialTitle,
                season: sub.season,
                reason,
                staleHours,
              });
              changed = true;
              continue;
            }

            if (isMissingAfterGrace) {
              readyItems.push(item);
              continue;
            }

            remainingPending.push(item);
          }

          let updatedPending = [...remainingPending];

          if (readyItems.length > 0) {
            if (sub.targetCid && sub.targetCid !== "0" && estimatedSubrequests + 4 <= maxSubrequests) {
              try {
                estimatedSubrequests += 4 + readyItems.length;
                const orgRes = await client.organizeSeasonDir(
                  sub.animeName,
                  sub.season,
                  sub.targetCid,
                  rootCid,
                  sub.officialTitle,
                  sub.episodeOffset || 0
                );
                const eps = Array.from(new Set(readyItems.map((i) => i.episode))).sort((a, b) => a - b);
                result.organizedDetails!.push({
                  subscriptionId: sub.id,
                  officialTitle: sub.officialTitle,
                  season: sub.season,
                  episodes: eps,
                  renamedCount: orgRes.renamed,
                });
                result.organizedCount = (result.organizedCount || 0) + 1;
                activityEvents.push({
                  timestamp: nowIso,
                  type: "organized",
                  subscriptionId: sub.id,
                  officialTitle: sub.officialTitle,
                  season: sub.season,
                  episodes: eps,
                });
                changed = true;
              } catch (orgErr) {
                const errMsg = orgErr instanceof Error ? orgErr.message : String(orgErr);
                console.warn(`[Scheduler] Delayed organize failed for 《${sub.officialTitle}》:`, orgErr);
                updatedPending = [
                  ...updatedPending,
                  ...readyItems.map((item) => ({
                    ...item,
                    attempts: (item.attempts || 0) + 1,
                    lastAttemptAt: nowIso,
                    lastError: errMsg,
                  })),
                ];
                changed = true;
              }
            } else {
              updatedPending = [...updatedPending, ...readyItems];
            }
          }

          for (const alert of phase1Alerts) {
            result.alertDetails!.push(alert);
            result.alertsCount = (result.alertsCount || 0) + 1;
            activityEvents.push({
              timestamp: nowIso,
              type: "alert",
              subscriptionId: alert.subscriptionId,
              officialTitle: alert.officialTitle,
              season: alert.season,
              detail: alert.reason,
            });
          }

          const finishedNow = Boolean(
            sub.totalEps &&
              sub.downloadedEpisodes.length >= sub.totalEps &&
              updatedPending.length === 0 &&
              sub.status === "active"
          );

          if (changed || finishedNow) {
            const patch: Partial<AnimeSubscription> = {
              pendingOrganize: updatedPending,
              ...(finishedNow ? { status: "finished" as const, finishedAt: nowIso } : {}),
            };
            await subService.updateSubscriptionProgress(sub.id, patch);
            Object.assign(sub, patch);

            if (finishedNow) {
              result.finishedTitles!.push(sub.officialTitle);
              result.finishedCount = (result.finishedCount || 0) + 1;
              activityEvents.push({
                timestamp: nowIso,
                type: "finished",
                subscriptionId: sub.id,
                officialTitle: sub.officialTitle,
                season: sub.season,
              });
            }
          }
        }
      }
    }

    // Phase 2: Smart Priority Order (airing today/yesterday first, then oldest-checked)
    const activeSubs = allSubs
      .filter((s) =>
        options?.subscriptionId ? s.id === options.subscriptionId : s.status === "active"
      )
      .sort((a, b) => {
        const aPriority = a.airWeekday === parts.weekday || a.airWeekday === yesterdayWeekday ? 0 : 1;
        const bPriority = b.airWeekday === parts.weekday || b.airWeekday === yesterdayWeekday ? 0 : 1;
        if (aPriority !== bPriority) return aPriority - bPriority;
        return (a.lastCheckedAt || "").localeCompare(b.lastCheckedAt || "");
      });

    if (activeSubs.length === 0) {
      console.log("[Scheduler] No active subscriptions to check.");
    }

    const agentProfile = await new AgentProfileService(env.CONFIG_KV).getProfile();

    // Phase 3: Search, Push, Instant-vs-Delayed Organize
    for (let i = 0; i < activeSubs.length; i++) {
      const sub = activeSubs[i];
      const effectiveSource = sub.source || config.preferred_source || "auto";
      const searchCost = effectiveSource === "auto" ? 4 : 2;

      if (estimatedSubrequests + searchCost > maxSubrequests) {
        result.deferred = activeSubs.length - i;
        console.warn(
          `[Scheduler] Subrequest budget reached (${estimatedSubrequests}/${maxSubrequests}); deferring ${result.deferred} remaining subscriptions.`
        );
        break;
      }

      result.checked += 1;
      try {
        console.log(
          `[Scheduler] Checking updates for 《${sub.officialTitle}》 (Season ${sub.season})...`
        );

        estimatedSubrequests += searchCost;
        const searchRes = await searchAnimeResources({
          name: sub.officialTitle || sub.animeName,
          japaneseName: sub.japaneseName,
          rawQuery: sub.animeName,
          subgroup: sub.subgroup,
          source: effectiveSource,
        });

        const candidates = selectEpisodesForSubscription(sub, searchRes.releases, now, {
          blockedSubgroups: agentProfile.blockedSubgroups,
        });

        if (candidates.length === 0) {
          const patch: Partial<AnimeSubscription> = {
            lastCheckedAt: nowIso,
            ...(sub.consecutiveFailures || sub.lastError || sub.lastErrorAt
              ? {
                  consecutiveFailures: 0,
                  lastError: undefined,
                  lastErrorAt: undefined,
                }
              : {}),
          };
          await subService.updateSubscriptionProgress(sub.id, patch);
          Object.assign(sub, patch);
          continue;
        }

        console.log(
          `[Scheduler] Found ${candidates.length} new episodes for 《${sub.officialTitle}》: ${candidates.map((c) => `E${c.logicalEpisode}`).join(", ")}`
        );

        // Ensure target directory (never allow root CID "0")
        let targetCid = sub.targetCid;
        if (!targetCid || targetCid === "0") {
          estimatedSubrequests += 4;
          targetCid = await client.ensureAnimeDir(sub.officialTitle, sub.season, rootCid);
        }
        if (!targetCid || targetCid === "0") {
          throw new Error(`Failed to resolve valid target directory CID for 《${sub.officialTitle}》`);
        }

        // Push offline tasks
        const magnets = candidates.map((c) => c.release.magnet);
        estimatedSubrequests += 1;
        const pushRes = await client.addOfflineTasks(magnets, targetCid);
        const succeeded = getSucceededPushEpisodes(candidates, pushRes);

        if (succeeded.length === 0) {
          let failReason = pushRes.error_msg;
          if (!failReason && Array.isArray(pushRes.result)) {
            const firstErr = pushRes.result.find((r: any) => !r?.state && r?.error_msg);
            if (firstErr?.error_msg) failReason = String(firstErr.error_msg);
          }
          throw new Error(failReason || "115 离线任务推送失败");
        }

        let organizedNow = false;
        let updatedPending = [...(sub.pendingOrganize || [])];
        let acceptedCandidates: SelectedEpisodeCandidate[] = succeeded;
        const failedPushAlerts: CheckSubAlertDetail[] = [];

        if (estimatedSubrequests + 5 <= maxSubrequests) {
          await new Promise((resolve) => setTimeout(resolve, 2000));

          let tasksAfterPush: any[] = [];
          try {
            estimatedSubrequests += 2;
            tasksAfterPush = await client.getOfflineTasks();
          } catch (taskErr) {
            console.warn("[Scheduler] Failed to inspect offline tasks after push:", taskErr);
            tasksAfterPush = [];
          }

          const postTaskByHash = buildTaskByHashMap(tasksAfterPush);
          const explicitlyDownloading: SelectedEpisodeCandidate[] = [];
          const explicitlyFailed: Array<{ cand: SelectedEpisodeCandidate; errorMsg: string }> = [];
          const confirmedCompleted: SelectedEpisodeCandidate[] = [];

          for (const cand of succeeded) {
            const hash = extractMagnetHash(cand.release.magnet);
            const task = findTaskByHash(tasksAfterPush, postTaskByHash, hash);
            if (!task) continue;
            if (task.status === 0 || task.status === 1) {
              explicitlyDownloading.push(cand);
            } else if (task.status === -1) {
              explicitlyFailed.push({
                cand,
                errorMsg: String(task.error_msg || "115 离线下载失败"),
              });
            } else if (task.status === 2 || task.percentDone === 100) {
              confirmedCompleted.push(cand);
            }
          }

          if (explicitlyDownloading.length === 0 && explicitlyFailed.length === 0) {
            try {
              estimatedSubrequests += 4 + succeeded.length;
              const orgRes = await client.organizeSeasonDir(
                sub.animeName,
                sub.season,
                targetCid,
                rootCid,
                sub.officialTitle,
                sub.episodeOffset || 0
              );
              const hasOrganizedSignal =
                confirmedCompleted.length === succeeded.length ||
                orgRes.moved > 0 ||
                orgRes.renamed > 0 ||
                (Array.isArray(orgRes.sampleNames) && orgRes.sampleNames.length > 0);
              if (hasOrganizedSignal) {
                organizedNow = true;
              } else {
                updatedPending = mergePendingItems(
                  updatedPending,
                  succeeded.map((cand) => toPendingItem(cand, nowIso))
                );
              }
            } catch (orgErr) {
              const errMsg = orgErr instanceof Error ? orgErr.message : String(orgErr);
              console.warn("[Scheduler] Auto-organize failed:", orgErr);
              updatedPending = mergePendingItems(
                updatedPending,
                succeeded.map((cand) =>
                  toPendingItem(cand, nowIso, {
                    attempts: 1,
                    lastAttemptAt: nowIso,
                    lastError: errMsg,
                  })
                )
              );
            }
          } else {
            const toQueue: PendingOrganizeItem[] = [];
            const failedSet = new Set(explicitlyFailed.map((f) => f.cand));
            acceptedCandidates = succeeded.filter((cand) => !failedSet.has(cand));
            for (const f of explicitlyFailed) {
              toQueue.push(
                toPendingItem(f.cand, nowIso, {
                  failed: true,
                  lastAttemptAt: nowIso,
                  lastError: f.errorMsg,
                })
              );
              failedPushAlerts.push({
                subscriptionId: sub.id,
                officialTitle: sub.officialTitle,
                season: sub.season,
                reason: f.errorMsg,
              });
            }
            for (const cand of acceptedCandidates) {
              toQueue.push(toPendingItem(cand, nowIso));
            }
            updatedPending = mergePendingItems(updatedPending, toQueue);
          }
        } else {
          console.warn(
            `[Scheduler] Skipping auto-organize for 《${sub.officialTitle}》 to stay within subrequest budget.`
          );
          updatedPending = mergePendingItems(
            updatedPending,
            succeeded.map((cand) => toPendingItem(cand, nowIso))
          );
        }

        if (acceptedCandidates.length > 0) {
          const newlyDownloadedEps = Array.from(
            new Set(acceptedCandidates.map((c) => c.logicalEpisode))
          ).sort((a, b) => a - b);
          const updatedDownloaded = Array.from(
            new Set([...sub.downloadedEpisodes, ...newlyDownloadedEps])
          ).sort((a, b) => a - b);
          const lastSubgroup = !sub.subgroup
            ? acceptedCandidates[acceptedCandidates.length - 1].release.group || sub.lastSubgroup
            : sub.lastSubgroup;

          const finishedNow = Boolean(
            sub.totalEps &&
              updatedDownloaded.length >= sub.totalEps &&
              updatedPending.length === 0 &&
              sub.status === "active"
          );

          const patch: Partial<AnimeSubscription> = {
            targetCid,
            downloadedEpisodes: updatedDownloaded,
            lastDownloadedAt: nowIso,
            lastSubgroup,
            pendingOrganize: updatedPending,
            consecutiveFailures: 0,
            lastError: undefined,
            lastErrorAt: undefined,
            lastCheckedAt: nowIso,
            ...(finishedNow ? { status: "finished" as const, finishedAt: nowIso } : {}),
          };
          await subService.updateSubscriptionProgress(sub.id, patch);
          Object.assign(sub, patch);

          const displaySubgroup = sub.subgroup || lastSubgroup;
          const epListStr = newlyDownloadedEps
            .map((e) => String(e).padStart(2, "0"))
            .join(", ");

          result.updated += 1;
          result.newEpisodesCount += newlyDownloadedEps.length;
          result.details.push(`《${sub.officialTitle}》: 第 ${epListStr} 集`);
          result.updates!.push({
            subscriptionId: sub.id,
            officialTitle: sub.officialTitle,
            season: sub.season,
            episodes: newlyDownloadedEps,
            subgroup: displaySubgroup,
            organizedNow,
            pendingCount: updatedPending.length,
            finishedNow,
          });

          activityEvents.push({
            timestamp: nowIso,
            type: "new_episodes",
            subscriptionId: sub.id,
            officialTitle: sub.officialTitle,
            season: sub.season,
            episodes: newlyDownloadedEps,
            subgroup: displaySubgroup,
          });

          if (finishedNow) {
            result.finishedTitles!.push(sub.officialTitle);
            result.finishedCount = (result.finishedCount || 0) + 1;
            activityEvents.push({
              timestamp: nowIso,
              type: "finished",
              subscriptionId: sub.id,
              officialTitle: sub.officialTitle,
              season: sub.season,
            });
          }
        } else {
          const patch: Partial<AnimeSubscription> = {
            targetCid,
            pendingOrganize: updatedPending,
            lastCheckedAt: nowIso,
          };
          await subService.updateSubscriptionProgress(sub.id, patch);
          Object.assign(sub, patch);
        }

        for (const alert of failedPushAlerts) {
          result.alertDetails!.push(alert);
          result.alertsCount = (result.alertsCount || 0) + 1;
          activityEvents.push({
            timestamp: nowIso,
            type: "alert",
            subscriptionId: alert.subscriptionId,
            officialTitle: alert.officialTitle,
            season: alert.season,
            detail: alert.reason,
          });
        }
      } catch (subErr) {
        console.error(`[Scheduler] Error checking 《${sub.officialTitle}》:`, subErr);
        const errMsg = subErr instanceof Error ? subErr.message : String(subErr);
        const consecutiveFailures = (sub.consecutiveFailures || 0) + 1;
        const patch: Partial<AnimeSubscription> = {
          consecutiveFailures,
          lastError: errMsg,
          lastErrorAt: nowIso,
          lastCheckedAt: nowIso,
        };
        await subService.updateSubscriptionProgress(sub.id, patch);
        Object.assign(sub, patch);

        if (consecutiveFailures >= 3) {
          result.alertDetails!.push({
            subscriptionId: sub.id,
            officialTitle: sub.officialTitle,
            season: sub.season,
            reason: errMsg,
            consecutiveFailures,
          });
          result.alertsCount = (result.alertsCount || 0) + 1;
          activityEvents.push({
            timestamp: nowIso,
            type: "alert",
            subscriptionId: sub.id,
            officialTitle: sub.officialTitle,
            season: sub.season,
            detail: errMsg,
          });
        }
      }
    }

    if (activityEvents.length > 0) {
      await subService.appendActivityEvents(activityEvents);
    }

    // Phase 4: Consolidated Summary Notification
    if (!options?.suppressSummaryMessage && env.TG_BOT_TOKEN && targetChatId) {
      const summaryText = renderCheckRunSummary(result);
      if (summaryText) {
        estimatedSubrequests += 1;
        await tg.sendMessage(targetChatId, summaryText, { parse_mode: "HTML" });
      }
    }

    return { result, authOk: true };
  }
}

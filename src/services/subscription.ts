import { KV_KEYS } from "../config/constants";
import {
  AnimeSubscription,
  SubscriptionActivityEvent,
  SubscriptionActivityStore,
  SubscriptionDigestState,
  SubscriptionStore,
} from "../types";

const ACTIVITY_RETENTION_MS = 14 * 24 * 3600 * 1000;
const ACTIVITY_MAX_EVENTS = 500;
const STALE_PENDING_MS = 48 * 3600 * 1000;

/**
 * Pure helper converting a YYYY-MM-DD date string (at UTC midnight) to ISO weekday (1=Mon..7=Sun).
 * Kept local to avoid circular imports with BangumiService.
 */
export function computeWeekdayFromDate(airDate?: string): number | undefined {
  if (!airDate) return undefined;
  const match = airDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return undefined;
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return undefined;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return undefined;
  }
  const utcDay = dt.getUTCDay();
  return utcDay === 0 ? 7 : utcDay;
}

export class SubscriptionService {
  private kv: KVNamespace;

  constructor(kv: KVNamespace) {
    this.kv = kv;
  }

  /**
   * Determines whether a subscription is unhealthy due to repeated failures,
   * failed pending organize items, or pending items older than 48 hours.
   */
  static isSubscriptionUnhealthy(
    sub: AnimeSubscription,
    nowMs: number = Date.now()
  ): boolean {
    if ((sub.consecutiveFailures || 0) >= 3) {
      return true;
    }
    const pending = sub.pendingOrganize || [];
    for (const item of pending) {
      if (item.failed === true) {
        return true;
      }
      const pushedMs = Date.parse(item.pushedAt);
      if (Number.isFinite(pushedMs) && nowMs - pushedMs >= STALE_PENDING_MS) {
        return true;
      }
    }
    return false;
  }

  /**
   * Formats episode numbers into compact sorted ranges (e.g. [1,2,3,5] -> "01-03, 05").
   */
  static formatEpisodeRanges(eps: number[]): string {
    const clean = Array.from(
      new Set(eps.filter((n) => typeof n === "number" && Number.isFinite(n)))
    ).sort((a, b) => a - b);

    if (clean.length === 0) return "无";

    const fmt = (ep: number) =>
      Number.isInteger(ep) ? String(ep).padStart(2, "0") : String(ep);

    const ranges: string[] = [];
    let start = clean[0];
    let end = clean[0];

    for (let i = 1; i < clean.length; i++) {
      const cur = clean[i];
      if (Number.isInteger(end) && Number.isInteger(cur) && cur === end + 1) {
        end = cur;
      } else {
        ranges.push(start === end ? fmt(start) : `${fmt(start)}-${fmt(end)}`);
        start = cur;
        end = cur;
      }
    }
    ranges.push(start === end ? fmt(start) : `${fmt(start)}-${fmt(end)}`);
    return ranges.join(", ");
  }

  private normalizeSubscription(s: AnimeSubscription): AnimeSubscription {
    return {
      ...s,
      downloadedEpisodes: Array.isArray(s.downloadedEpisodes) ? s.downloadedEpisodes : [],
      pendingOrganize: Array.isArray(s.pendingOrganize) ? s.pendingOrganize : [],
      episodeOffset: s.episodeOffset ?? 0,
      startEpisode: s.startEpisode ?? 1,
      preferredQuality: s.preferredQuality ?? "any",
      preferredLang: s.preferredLang ?? "any",
      consecutiveFailures: s.consecutiveFailures ?? 0,
      airWeekday: s.airWeekday ?? computeWeekdayFromDate(s.airDate),
    };
  }

  /**
   * Retrieves all anime subscriptions from KV.
   */
  async getAllSubscriptions(): Promise<AnimeSubscription[]> {
    try {
      const data = await this.kv.get(KV_KEYS.SUBSCRIPTIONS);
      if (!data) return [];
      const parsed = JSON.parse(data) as SubscriptionStore | AnimeSubscription[];
      const list = Array.isArray(parsed) ? parsed : parsed.subscriptions || [];
      return list.map((s) => this.normalizeSubscription(s));
    } catch (err) {
      console.error("[SubscriptionService] Error getting subscriptions:", err);
      return [];
    }
  }

  /**
   * Retrieves all currently active subscriptions for scheduled check.
   */
  async getActiveSubscriptions(): Promise<AnimeSubscription[]> {
    const all = await this.getAllSubscriptions();
    return all.filter((s) => s.status === "active");
  }

  /**
   * Finds a subscription by ID or anime name, with optional season disambiguation.
   */
  async getSubscription(
    idOrName: string,
    season?: number
  ): Promise<AnimeSubscription | null> {
    const all = await this.getAllSubscriptions();
    return all.find((s) => this.matchesSubscription(s, idOrName, season)) || null;
  }

  /**
   * Adds or updates an anime subscription in KV.
   * When updating an existing (officialTitle, season) subscription, preserves existing
   * downloadedEpisodes unless caller provides a non-empty array.
   */
  async addSubscription(
    data: Omit<AnimeSubscription, "id" | "createdAt" | "lastCheckedAt">
  ): Promise<AnimeSubscription> {
    const all = await this.getAllSubscriptions();
    const now = new Date().toISOString();

    const existingIdx = all.findIndex(
      (s) =>
        s.officialTitle.toLowerCase() === data.officialTitle.toLowerCase() &&
        s.season === data.season
    );

    let sub: AnimeSubscription;

    if (existingIdx >= 0) {
      const existing = all[existingIdx];
      const downloadedEpisodes =
        Array.isArray(data.downloadedEpisodes) && data.downloadedEpisodes.length > 0
          ? data.downloadedEpisodes
          : existing.downloadedEpisodes || [];
      const targetCid =
        (!data.targetCid || data.targetCid === "0") &&
        existing.targetCid &&
        existing.targetCid !== "0"
          ? existing.targetCid
          : data.targetCid;
      const airDate = data.airDate ?? existing.airDate;
      const airWeekday =
        data.airWeekday ??
        (data.airDate ? computeWeekdayFromDate(data.airDate) : undefined) ??
        existing.airWeekday ??
        computeWeekdayFromDate(airDate);

      sub = {
        ...existing,
        ...data,
        japaneseName: data.japaneseName ?? existing.japaneseName,
        totalEps: data.totalEps ?? existing.totalEps,
        subjectId: data.subjectId ?? existing.subjectId,
        airDate,
        airWeekday,
        preferredQuality: data.preferredQuality ?? existing.preferredQuality ?? "any",
        preferredLang: data.preferredLang ?? existing.preferredLang ?? "any",
        episodeOffset: data.episodeOffset ?? existing.episodeOffset ?? 0,
        startEpisode: data.startEpisode ?? existing.startEpisode ?? 1,
        pendingOrganize: data.pendingOrganize ?? existing.pendingOrganize ?? [],
        lastSubgroup: data.lastSubgroup ?? existing.lastSubgroup,
        targetCid,
        downloadedEpisodes,
        status: "active",
        consecutiveFailures: 0,
        lastError: undefined,
        lastErrorAt: undefined,
        finishedAt: undefined,
        lastCheckedAt: now,
      };
      all[existingIdx] = sub;
    } else {
      // Create new
      const id = `sub_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      sub = this.normalizeSubscription({
        ...data,
        id,
        createdAt: now,
        lastCheckedAt: now,
      });
      all.push(sub);
    }

    await this.saveSubscriptions(all);
    return sub;
  }

  /**
   * Removes a subscription by ID or anime name, with optional season disambiguation.
   */
  async removeSubscription(idOrName: string, season?: number): Promise<boolean> {
    const all = await this.getAllSubscriptions();
    const filtered = all.filter((s) => !this.matchesSubscription(s, idOrName, season));

    if (filtered.length === all.length) {
      return false;
    }

    await this.saveSubscriptions(filtered);
    return true;
  }

  /**
   * Updates an existing subscription object.
   */
  async updateSubscription(sub: AnimeSubscription): Promise<void> {
    const all = await this.getAllSubscriptions();
    const idx = all.findIndex((s) => s.id === sub.id);
    if (idx >= 0) {
      all[idx] = sub;
      await this.saveSubscriptions(all);
    }
  }

  /**
   * Reads fresh KV state immediately before patching only the matching subscription entry,
   * preventing lost updates when concurrent operations modify other subscriptions.
   */
  async updateSubscriptionProgress(
    id: string,
    patch: Partial<AnimeSubscription>
  ): Promise<void> {
    const all = await this.getAllSubscriptions();
    const idx = all.findIndex((s) => s.id === id);
    if (idx === -1) return;

    all[idx] = {
      ...all[idx],
      ...patch,
      id: all[idx].id,
      createdAt: all[idx].createdAt,
    };
    await this.saveSubscriptions(all);
  }

  private matchesSubscription(
    sub: AnimeSubscription,
    idOrName: string,
    season?: number
  ): boolean {
    if (season !== undefined && sub.season !== season) {
      return false;
    }
    const query = idOrName.trim().toLowerCase();
    return (
      sub.id === idOrName ||
      sub.animeName.toLowerCase() === query ||
      sub.officialTitle.toLowerCase() === query ||
      (sub.japaneseName ? sub.japaneseName.toLowerCase() === query : false)
    );
  }

  /**
   * Toggles subscription between "active" and "paused".
   */
  async toggleSubscriptionStatus(
    idOrName: string
  ): Promise<"active" | "paused" | null> {
    const sub = await this.getSubscription(idOrName);
    if (!sub) return null;

    if (sub.status === "active") {
      sub.status = "paused";
    } else if (sub.status === "paused") {
      sub.status = "active";
    } else {
      // If finished, reset to active
      sub.status = "active";
    }

    await this.updateSubscription(sub);
    return sub.status;
  }

  /**
   * Appends activity events to KV, pruning entries older than 14 days
   * and capping stored history to the most recent 500 events.
   */
  async appendActivityEvents(
    events: Array<Omit<SubscriptionActivityEvent, "id">>
  ): Promise<void> {
    if (!events || events.length === 0) return;

    const existing = await this.getActivityEvents();
    const nowMs = Date.now();
    const cutoffMs = nowMs - ACTIVITY_RETENTION_MS;

    const created: SubscriptionActivityEvent[] = events.map((ev) => ({
      ...ev,
      id: `evt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    }));

    const merged = [...existing, ...created]
      .filter((ev) => {
        const ts = Date.parse(ev.timestamp);
        return Number.isFinite(ts) && ts >= cutoffMs;
      })
      .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));

    const capped =
      merged.length > ACTIVITY_MAX_EVENTS
        ? merged.slice(merged.length - ACTIVITY_MAX_EVENTS)
        : merged;

    const payload: SubscriptionActivityStore = { events: capped };
    await this.kv.put(KV_KEYS.SUB_ACTIVITY_LOG, JSON.stringify(payload));
  }

  /**
   * Retrieves stored subscription activity events, optionally filtered to timestamp >= sinceIso.
   */
  async getActivityEvents(sinceIso?: string): Promise<SubscriptionActivityEvent[]> {
    try {
      const raw = await this.kv.get(KV_KEYS.SUB_ACTIVITY_LOG);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as SubscriptionActivityStore | SubscriptionActivityEvent[];
      const events = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.events)
          ? parsed.events
          : [];

      if (!sinceIso) return events;

      const sinceMs = Date.parse(sinceIso);
      return events.filter((ev) => {
        if (!ev || typeof ev.timestamp !== "string") return false;
        const evMs = Date.parse(ev.timestamp);
        if (Number.isFinite(sinceMs) && Number.isFinite(evMs)) {
          return evMs >= sinceMs;
        }
        return ev.timestamp >= sinceIso;
      });
    } catch (err) {
      console.error("[SubscriptionService] Error getting activity events:", err);
      return [];
    }
  }

  /**
   * Retrieves digest send state (last daily date / weekly key) from KV.
   */
  async getDigestState(): Promise<SubscriptionDigestState> {
    try {
      const raw = await this.kv.get(KV_KEYS.SUB_DIGEST_STATE);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as SubscriptionDigestState;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch (err) {
      console.error("[SubscriptionService] Error getting digest state:", err);
      return {};
    }
  }

  /**
   * Saves digest send state to KV.
   */
  async saveDigestState(state: SubscriptionDigestState): Promise<void> {
    await this.kv.put(KV_KEYS.SUB_DIGEST_STATE, JSON.stringify(state));
  }

  private async saveSubscriptions(subs: AnimeSubscription[]): Promise<void> {
    const payload: SubscriptionStore = { subscriptions: subs };
    await this.kv.put(KV_KEYS.SUBSCRIPTIONS, JSON.stringify(payload));
  }
}

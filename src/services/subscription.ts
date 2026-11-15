import { KV_KEYS } from "../config/constants";
import { AnimeSubscription, SubscriptionStore } from "../types";

export class SubscriptionService {
  private kv: KVNamespace;

  constructor(kv: KVNamespace) {
    this.kv = kv;
  }

  /**
   * Retrieves all anime subscriptions from KV.
   */
  async getAllSubscriptions(): Promise<AnimeSubscription[]> {
    try {
      const data = await this.kv.get(KV_KEYS.SUBSCRIPTIONS);
      if (!data) return [];
      const parsed = JSON.parse(data) as SubscriptionStore | AnimeSubscription[];
      if (Array.isArray(parsed)) {
        return parsed;
      }
      return parsed.subscriptions || [];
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

      sub = {
        ...existing,
        ...data,
        japaneseName: data.japaneseName ?? existing.japaneseName,
        totalEps: data.totalEps ?? existing.totalEps,
        targetCid,
        downloadedEpisodes,
        status: "active",
        lastCheckedAt: now,
      };
      all[existingIdx] = sub;
    } else {
      // Create new
      const id = `sub_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      sub = {
        ...data,
        id,
        createdAt: now,
        lastCheckedAt: now,
      };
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

  private async saveSubscriptions(subs: AnimeSubscription[]): Promise<void> {
    const payload: SubscriptionStore = { subscriptions: subs };
    await this.kv.put(KV_KEYS.SUBSCRIPTIONS, JSON.stringify(payload));
  }
}

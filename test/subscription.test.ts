import { describe, expect, it } from "vitest";
import { SubscriptionService } from "../src/services/subscription";
import { AnimeSubscription } from "../src/types/subscription";

class MockKVNamespace {
  private store = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.store.get(key) || null;
  }

  async put(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
}

describe("SubscriptionService", () => {
  it("should add and retrieve anime subscriptions in KV", async () => {
    const mockKv = new MockKVNamespace() as unknown as KVNamespace;
    const service = new SubscriptionService(mockKv);

    const sub1 = await service.addSubscription({
      animeName: "芙莉莲",
      officialTitle: "葬送的芙莉莲",
      subgroup: "喵萌奶茶屋",
      season: 1,
      targetCid: "123456",
      targetPath: "/动漫/葬送的芙莉莲/Season 1/",
      downloadedEpisodes: [1, 2],
      totalEps: 28,
      source: "auto",
      status: "active",
    });

    expect(sub1.id).toBeDefined();
    expect(sub1.officialTitle).toBe("葬送的芙莉莲");
    expect(sub1.status).toBe("active");

    const all = await service.getAllSubscriptions();
    expect(all.length).toBe(1);
    expect(all[0].animeName).toBe("芙莉莲");

    const found = await service.getSubscription("葬送的芙莉莲");
    expect(found).not.toBeNull();
    expect(found?.id).toBe(sub1.id);
  });

  it("should toggle subscription status between active and paused", async () => {
    const mockKv = new MockKVNamespace() as unknown as KVNamespace;
    const service = new SubscriptionService(mockKv);

    const sub = await service.addSubscription({
      animeName: "败犬女主",
      officialTitle: "败犬女主太多了！",
      season: 1,
      targetCid: "654321",
      targetPath: "/动漫/败犬女主太多了！/Season 1/",
      downloadedEpisodes: [1],
      totalEps: 12,
      source: "auto",
      status: "active",
    });

    const status1 = await service.toggleSubscriptionStatus(sub.id);
    expect(status1).toBe("paused");

    const status2 = await service.toggleSubscriptionStatus(sub.id);
    expect(status2).toBe("active");
  });

  it("should remove subscriptions accurately", async () => {
    const mockKv = new MockKVNamespace() as unknown as KVNamespace;
    const service = new SubscriptionService(mockKv);

    await service.addSubscription({
      animeName: "猫与龙",
      officialTitle: "猫与龙",
      season: 1,
      targetCid: "111",
      targetPath: "/动漫/猫与龙/Season 1/",
      downloadedEpisodes: [1],
      totalEps: 12,
      source: "auto",
      status: "active",
    });

    const deleted = await service.removeSubscription("猫与龙");
    expect(deleted).toBe(true);

    const all = await service.getAllSubscriptions();
    expect(all.length).toBe(0);
  });

  it("should disambiguate subscriptions by optional season parameter", async () => {
    const mockKv = new MockKVNamespace() as unknown as KVNamespace;
    const service = new SubscriptionService(mockKv);

    const s1 = await service.addSubscription({
      animeName: "芙莉莲",
      officialTitle: "葬送的芙莉莲",
      japaneseName: "葬送のフリーレン",
      season: 1,
      targetCid: "101",
      targetPath: "/动漫/葬送的芙莉莲/Season 1/",
      downloadedEpisodes: [1, 2, 3],
      source: "auto",
      status: "active",
    });

    const s2 = await service.addSubscription({
      animeName: "芙莉莲",
      officialTitle: "葬送的芙莉莲",
      japaneseName: "葬送のフリーレン",
      season: 2,
      targetCid: "102",
      targetPath: "/动漫/葬送的芙莉莲/Season 2/",
      downloadedEpisodes: [1],
      source: "auto",
      status: "active",
    });

    expect((await service.getSubscription("葬送的芙莉莲", 2))?.id).toBe(s2.id);
    expect((await service.getSubscription("葬送的芙莉莲", 1))?.id).toBe(s1.id);
    expect((await service.getSubscription("葬送のフリーレン", 1))?.id).toBe(s1.id);
    // Backward-compatible without season
    expect((await service.getSubscription("葬送的芙莉莲"))?.id).toBe(s1.id);

    const removedS2 = await service.removeSubscription("葬送的芙莉莲", 2);
    expect(removedS2).toBe(true);
    const remaining = await service.getAllSubscriptions();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe(s1.id);
  });

  it("should preserve existing downloadedEpisodes when addSubscription updates an existing subscription with empty array", async () => {
    const mockKv = new MockKVNamespace() as unknown as KVNamespace;
    const service = new SubscriptionService(mockKv);

    await service.addSubscription({
      animeName: "芙莉莲",
      officialTitle: "葬送的芙莉莲",
      japaneseName: "葬送のフリーレン",
      subgroup: "喵萌奶茶屋",
      season: 1,
      targetCid: "123456",
      targetPath: "/动漫/葬送的芙莉莲/Season 1/",
      downloadedEpisodes: [1, 2, 3, 4],
      totalEps: 28,
      source: "auto",
      status: "active",
    });

    const updated = await service.addSubscription({
      animeName: "芙莉莲",
      officialTitle: "葬送的芙莉莲",
      subgroup: "LoliHouse",
      season: 1,
      targetCid: "0",
      targetPath: "/动漫/葬送的芙莉莲/Season 1/",
      downloadedEpisodes: [],
      source: "auto",
      status: "active",
    });

    expect(updated.downloadedEpisodes).toEqual([1, 2, 3, 4]);
    expect(updated.subgroup).toBe("LoliHouse");
    expect(updated.japaneseName).toBe("葬送のフリーレン");
    expect(updated.targetCid).toBe("123456");

    const replaced = await service.addSubscription({
      animeName: "芙莉莲",
      officialTitle: "葬送的芙莉莲",
      season: 1,
      targetCid: "999",
      targetPath: "/动漫/葬送的芙莉莲/Season 1/",
      downloadedEpisodes: [1, 2, 3, 4, 5],
      source: "auto",
      status: "active",
    });
    expect(replaced.downloadedEpisodes).toEqual([1, 2, 3, 4, 5]);
    expect(replaced.targetCid).toBe("999");
  });

  it("should patch only the targeted entry from fresh KV in updateSubscriptionProgress", async () => {
    const mockKv = new MockKVNamespace() as unknown as KVNamespace;
    const service = new SubscriptionService(mockKv);

    const subA = await service.addSubscription({
      animeName: "A",
      officialTitle: "Anime A",
      season: 1,
      targetCid: "111",
      targetPath: "/A/Season 1/",
      downloadedEpisodes: [1],
      source: "auto",
      status: "active",
    });

    const subB = await service.addSubscription({
      animeName: "B",
      officialTitle: "Anime B",
      season: 1,
      targetCid: "222",
      targetPath: "/B/Season 1/",
      downloadedEpisodes: [1],
      source: "auto",
      status: "active",
    });

    // Simulate concurrent modification to subB while subA check is running
    await service.toggleSubscriptionStatus(subB.id);

    await service.updateSubscriptionProgress(subA.id, {
      downloadedEpisodes: [1, 2],
      lastDownloadedAt: "2026-11-15T12:00:00.000Z",
    });

    const freshA = await service.getSubscription(subA.id);
    const freshB = await service.getSubscription(subB.id);
    expect(freshA?.downloadedEpisodes).toEqual([1, 2]);
    expect(freshB?.status).toBe("paused");

    // Simulate concurrent deletion before patch
    await service.removeSubscription(subA.id);
    await service.updateSubscriptionProgress(subA.id, { downloadedEpisodes: [1, 2, 3] });
    expect(await service.getSubscription(subA.id)).toBeNull();
  });

  it("should normalize legacy KV subscription records with safe defaults", async () => {
    const mockKv = new MockKVNamespace() as unknown as KVNamespace;
    const legacyRecord = {
      id: "legacy_1",
      animeName: "老番",
      officialTitle: "老番",
      season: 1,
      targetCid: "888",
      targetPath: "/动漫/老番/Season 1/",
      source: "auto",
      status: "active",
      airDate: "2026-10-02", // Friday -> 5
      createdAt: "2026-10-02T00:00:00.000Z",
      lastCheckedAt: "2026-10-02T00:00:00.000Z",
    };
    await mockKv.put("anime_subscriptions", JSON.stringify({ subscriptions: [legacyRecord] }));

    const service = new SubscriptionService(mockKv);
    const [sub] = await service.getAllSubscriptions();

    expect(sub.downloadedEpisodes).toEqual([]);
    expect(sub.pendingOrganize).toEqual([]);
    expect(sub.episodeOffset).toBe(0);
    expect(sub.startEpisode).toBe(1);
    expect(sub.preferredQuality).toBe("any");
    expect(sub.preferredLang).toBe("any");
    expect(sub.consecutiveFailures).toBe(0);
    expect(sub.airWeekday).toBe(5);
  });

  it("should preserve new optional fields and reset failure/finish state when reactivating via addSubscription", async () => {
    const mockKv = new MockKVNamespace() as unknown as KVNamespace;
    const service = new SubscriptionService(mockKv);

    const created = await service.addSubscription({
      animeName: "芙莉莲",
      officialTitle: "葬送的芙莉莲",
      season: 2,
      targetCid: "200",
      targetPath: "/动漫/葬送的芙莉莲/Season 2/",
      downloadedEpisodes: [1, 2],
      subjectId: 400602,
      airDate: "2026-10-03", // Saturday -> 6
      preferredQuality: "4K",
      preferredLang: "CHS_JP",
      episodeOffset: 12,
      startEpisode: 1,
      lastSubgroup: "喵萌奶茶屋",
      pendingOrganize: [
        {
          episode: 2,
          hash: "abc123",
          rawTitle: "[喵萌奶茶屋] Frieren - 14",
          pushedAt: "2026-12-24T00:00:00.000Z",
          attempts: 1,
        },
      ],
      source: "auto",
      status: "finished",
      finishedAt: "2026-12-20T00:00:00.000Z",
      consecutiveFailures: 4,
      lastError: "network timeout",
      lastErrorAt: "2026-12-21T00:00:00.000Z",
    });

    expect(created.airWeekday).toBe(6);

    const reactivated = await service.addSubscription({
      animeName: "芙莉莲",
      officialTitle: "葬送的芙莉莲",
      season: 2,
      targetCid: "0",
      targetPath: "/动漫/葬送的芙莉莲/Season 2/",
      downloadedEpisodes: [],
      source: "auto",
      status: "active",
    });

    expect(reactivated.status).toBe("active");
    expect(reactivated.subjectId).toBe(400602);
    expect(reactivated.airDate).toBe("2026-10-03");
    expect(reactivated.airWeekday).toBe(6);
    expect(reactivated.preferredQuality).toBe("4K");
    expect(reactivated.preferredLang).toBe("CHS_JP");
    expect(reactivated.episodeOffset).toBe(12);
    expect(reactivated.startEpisode).toBe(1);
    expect(reactivated.lastSubgroup).toBe("喵萌奶茶屋");
    expect(reactivated.pendingOrganize).toHaveLength(1);
    expect(reactivated.consecutiveFailures).toBe(0);
    expect(reactivated.lastError).toBeUndefined();
    expect(reactivated.lastErrorAt).toBeUndefined();
    expect(reactivated.finishedAt).toBeUndefined();

    // Updating airDate without airWeekday should recompute airWeekday instead of keeping stale value
    const shifted = await service.addSubscription({
      animeName: "芙莉莲",
      officialTitle: "葬送的芙莉莲",
      season: 2,
      targetCid: "200",
      targetPath: "/动漫/葬送的芙莉莲/Season 2/",
      downloadedEpisodes: [],
      airDate: "2026-10-04", // Sunday -> 7
      source: "auto",
      status: "active",
    });
    expect(shifted.airWeekday).toBe(7);
  });

  it("should append, prune (>14d), cap (500), and filter activity events", async () => {
    const mockKv = new MockKVNamespace() as unknown as KVNamespace;
    const service = new SubscriptionService(mockKv);

    const nowMs = Date.now();
    const oldIso = new Date(nowMs - 15 * 24 * 3600 * 1000).toISOString();
    const recentIso = new Date(nowMs - 2 * 3600 * 1000).toISOString();
    const newerIso = new Date(nowMs - 30 * 60 * 1000).toISOString();

    await service.appendActivityEvents([
      {
        timestamp: oldIso,
        type: "new_episodes",
        subscriptionId: "sub_old",
        officialTitle: "过期番",
        season: 1,
        episodes: [1],
      },
      {
        timestamp: recentIso,
        type: "new_episodes",
        subscriptionId: "sub_1",
        officialTitle: "测试番",
        season: 1,
        episodes: [3],
        subgroup: "LoliHouse",
      },
      {
        timestamp: newerIso,
        type: "organized",
        subscriptionId: "sub_1",
        officialTitle: "测试番",
        season: 1,
        episodes: [3],
      },
    ]);

    const allEvents = await service.getActivityEvents();
    expect(allEvents).toHaveLength(2);
    expect(allEvents.every((e) => e.id.startsWith("evt_"))).toBe(true);
    expect(allEvents.some((e) => e.subscriptionId === "sub_old")).toBe(false);

    const sinceThreshold = new Date(nowMs - 60 * 60 * 1000).toISOString();
    const filtered = await service.getActivityEvents(sinceThreshold);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].type).toBe("organized");

    // Verify cap at 500 most recent events
    const bulk = Array.from({ length: 520 }, (_, i) => ({
      timestamp: new Date(nowMs - (520 - i) * 1000).toISOString(),
      type: "new_episodes" as const,
      subscriptionId: `sub_bulk_${i}`,
      officialTitle: `番剧${i}`,
      season: 1,
      episodes: [1],
    }));
    await service.appendActivityEvents(bulk);

    const capped = await service.getActivityEvents();
    expect(capped).toHaveLength(500);
    expect(capped[0].subscriptionId).toBe("sub_bulk_20");
    expect(capped[499].subscriptionId).toBe("sub_bulk_519");

    // Safe fallback on corrupt JSON
    await mockKv.put("sub_activity_log", "{not-json");
    expect(await service.getActivityEvents()).toEqual([]);
  });

  it("should persist and safely load digest state", async () => {
    const mockKv = new MockKVNamespace() as unknown as KVNamespace;
    const service = new SubscriptionService(mockKv);

    expect(await service.getDigestState()).toEqual({});

    await service.saveDigestState({ lastDailyDate: "2026-12-25", lastWeeklyKey: "2026-W52" });
    expect(await service.getDigestState()).toEqual({
      lastDailyDate: "2026-12-25",
      lastWeeklyKey: "2026-W52",
    });

    await mockKv.put("sub_digest_state", "broken");
    expect(await service.getDigestState()).toEqual({});
  });

  it("should evaluate isSubscriptionUnhealthy accurately", () => {
    const nowMs = Date.parse("2026-12-25T12:00:00.000Z");
    const base: AnimeSubscription = {
      id: "s1",
      animeName: "A",
      officialTitle: "A",
      season: 1,
      targetCid: "1",
      targetPath: "/A/Season 1/",
      downloadedEpisodes: [1],
      source: "auto",
      status: "active",
      createdAt: "2026-12-01T00:00:00.000Z",
      lastCheckedAt: "2026-12-25T08:00:00.000Z",
    };

    expect(SubscriptionService.isSubscriptionUnhealthy(base, nowMs)).toBe(false);
    expect(
      SubscriptionService.isSubscriptionUnhealthy({ ...base, consecutiveFailures: 2 }, nowMs)
    ).toBe(false);
    expect(
      SubscriptionService.isSubscriptionUnhealthy({ ...base, consecutiveFailures: 3 }, nowMs)
    ).toBe(true);
    expect(
      SubscriptionService.isSubscriptionUnhealthy(
        {
          ...base,
          pendingOrganize: [
            {
              episode: 2,
              hash: "h1",
              rawTitle: "ep2",
              pushedAt: new Date(nowMs - 47 * 3600 * 1000).toISOString(),
              attempts: 1,
            },
          ],
        },
        nowMs
      )
    ).toBe(false);
    expect(
      SubscriptionService.isSubscriptionUnhealthy(
        {
          ...base,
          pendingOrganize: [
            {
              episode: 2,
              hash: "h1",
              rawTitle: "ep2",
              pushedAt: new Date(nowMs - 48 * 3600 * 1000).toISOString(),
              attempts: 2,
            },
          ],
        },
        nowMs
      )
    ).toBe(true);
    expect(
      SubscriptionService.isSubscriptionUnhealthy(
        {
          ...base,
          pendingOrganize: [
            {
              episode: 2,
              hash: "h1",
              rawTitle: "ep2",
              pushedAt: new Date(nowMs - 1 * 3600 * 1000).toISOString(),
              attempts: 5,
              failed: true,
            },
          ],
        },
        nowMs
      )
    ).toBe(true);
  });

  it("should format episode ranges cleanly", () => {
    expect(SubscriptionService.formatEpisodeRanges([])).toBe("无");
    expect(SubscriptionService.formatEpisodeRanges([5])).toBe("05");
    expect(SubscriptionService.formatEpisodeRanges([3, 1, 2, 2, 5, 7, 8, 9, 12])).toBe(
      "01-03, 05, 07-09, 12"
    );
    expect(SubscriptionService.formatEpisodeRanges([1, 2, Number.NaN, 4])).toBe("01-02, 04");
  });
});

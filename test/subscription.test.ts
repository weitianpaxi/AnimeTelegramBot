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
});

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
});

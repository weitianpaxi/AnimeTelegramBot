import { describe, expect, it } from "vitest";
import { SearchSessionService } from "../src/services/searchSession";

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

describe("SearchSessionService", () => {
  it("should save and retrieve search session data with clusters", async () => {
    const mockKv = new MockKVNamespace() as unknown as KVNamespace;

    const session = await SearchSessionService.saveSession(mockKv, {
      animeName: "芙莉莲",
      officialTitle: "葬送的芙莉莲",
      season: 1,
      clusters: [
        {
          clusterId: "c0",
          groupName: "喵萌奶茶屋",
          quality: "1080p",
          lang: "简日双语",
          isBatch: true,
          episodeCount: 28,
          totalSizeFormatted: "14.2 GB",
          releases: [],
        },
      ],
    });

    expect(session.sessionId).toBeDefined();
    expect(session.officialTitle).toBe("葬送的芙莉莲");

    const retrieved = await SearchSessionService.getSession(mockKv, session.sessionId);
    expect(retrieved).not.toBeNull();
    expect(retrieved?.sessionId).toBe(session.sessionId);
    expect(retrieved?.clusters.length).toBe(1);
    expect(retrieved?.clusters[0].groupName).toBe("喵萌奶茶屋");
    expect(session.sessionId.length).toBeLessThanOrEqual(16);
    expect(await SearchSessionService.getSession(mockKv, "")).toBeNull();
  });
});

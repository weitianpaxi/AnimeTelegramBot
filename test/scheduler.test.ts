import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { API_ENDPOINTS, KV_KEYS } from "../src/config/constants";
import { AnimeSubscription, Env, UserConfig } from "../src/types";
import { U115Client } from "../src/services/u115";
import { TelegramService } from "../src/services/telegram";

const { mockSearchAnimeResources } = vi.hoisted(() => ({
  mockSearchAnimeResources: vi.fn(),
}));

vi.mock("../src/services/aggregator", () => ({
  searchAnimeResources: mockSearchAnimeResources,
}));

import { SubscriptionScheduler } from "../src/services/scheduler";

type TestSubscription = AnimeSubscription & { japaneseName?: string };

class MockKV {
  private store = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }

  async put(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
}

function createEnv(
  kv: MockKV,
  userConfig: UserConfig,
  subscriptions: TestSubscription[]
): Env {
  kv.put(KV_KEYS.CONFIG, JSON.stringify(userConfig));
  kv.put(KV_KEYS.SUBSCRIPTIONS, JSON.stringify({ subscriptions }));

  return {
    CONFIG_KV: kv as unknown as KVNamespace,
    TG_BOT_TOKEN: "test_tg_token",
    TG_ADMIN_ID: "10001",
  };
}

describe("SubscriptionScheduler Real runCheck Tests", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    mockSearchAnimeResources.mockReset();
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: (...args: any[]) => void) => {
      if (typeof fn === "function") fn();
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("passes officialTitle/japaneseName/rawQuery, filters wrong season & downloaded eps, and repairs targetCid '0' via real fetch", async () => {
    const kv = new MockKV();
    const sub: TestSubscription = {
      id: "sub_frieren_s2",
      animeName: "芙莉莲",
      officialTitle: "葬送的芙莉莲",
      japaneseName: "葬送のフリーレン",
      subgroup: "喵萌奶茶屋",
      season: 2,
      targetCid: "0",
      targetPath: "/动漫/葬送的芙莉莲/Season 2/",
      downloadedEpisodes: [1, 2],
      source: "auto",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      lastCheckedAt: "2026-01-02T00:00:00.000Z",
    };

    const env = createEnv(
      kv,
      {
        cookie: "UID=test; CID=test",
        anime_root_cid: "cid_anime_root",
        anime_root_path: "/动漫",
        preferred_source: "auto",
        updated_at: "2026-01-01T00:00:00.000Z",
      },
      [sub]
    );

    mockSearchAnimeResources.mockResolvedValue({
      releases: [
        {
          rawTitle: "[喵萌奶茶屋] 葬送的芙莉莲 S02 [01-12全集][1080p]",
          magnet: "magnet:?xt=urn:btih:0000000000000000000000000000000000000000",
          group: "喵萌奶茶屋",
          episodes: [1, 2, 3],
          isBatch: true,
          quality: "1080p",
          lang: "CHS",
        },
        {
          rawTitle: "[喵萌奶茶屋] 葬送的芙莉莲 S02E02 [1080p].mkv",
          magnet: "magnet:?xt=urn:btih:2222222222222222222222222222222222222222",
          group: "喵萌奶茶屋",
          episodes: [2],
          isBatch: false,
          quality: "1080p",
          lang: "CHS",
        },
        {
          rawTitle: "[喵萌奶茶屋] 葬送的芙莉莲 S01E03 [1080p].mkv",
          magnet: "magnet:?xt=urn:btih:1111111111111111111111111111111111111113",
          group: "喵萌奶茶屋",
          episodes: [3],
          isBatch: false,
          quality: "1080p",
          lang: "CHS",
        },
        {
          rawTitle: "[喵萌奶茶屋] 葬送的芙莉莲 第一季 - 04 [1080p].mkv",
          magnet: "magnet:?xt=urn:btih:1111111111111111111111111111111111111114",
          group: "喵萌奶茶屋",
          episodes: [4],
          isBatch: false,
          quality: "1080p",
          lang: "CHS",
        },
        {
          rawTitle: "[喵萌奶茶屋] 葬送的芙莉莲 S02E03 [1080p].mkv",
          magnet: "magnet:?xt=urn:btih:3333333333333333333333333333333333333333",
          group: "喵萌奶茶屋",
          episodes: [3],
          isBatch: false,
          quality: "1080p",
          lang: "CHS",
        },
      ],
      sourceUsed: "蜜柑计划",
      sourceKey: "mikan",
    });

    let pushedWpPathId = "";
    const pushedUrls: string[] = [];
    const sentTgMessages: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);

      if (url === API_ENDPOINTS.U115_NAV) {
        return { ok: true, json: async () => ({ state: true, data: { user_name: "Tester" } }) } as Response;
      }
      if (url.startsWith(API_ENDPOINTS.U115_FILES_ADD)) {
        const body = new URLSearchParams(String(init?.body || ""));
        const cname = body.get("cname") || "";
        const cid = cname === "Season 2" ? "cid_frieren_season2" : "cid_frieren_root";
        return { ok: true, json: async () => ({ state: true, cid }) } as Response;
      }
      if (url.startsWith(API_ENDPOINTS.U115_FILES)) {
        return { ok: true, json: async () => ({ state: true, data: [] }) } as Response;
      }
      if (url.startsWith(API_ENDPOINTS.U115_OFFLINE_ADD)) {
        const body = new URLSearchParams(String(init?.body || ""));
        pushedWpPathId = body.get("wp_path_id") || "";
        for (const [k, v] of body.entries()) {
          if (k.startsWith("url[")) pushedUrls.push(v);
        }
        return {
          ok: true,
          text: async () =>
            JSON.stringify({
              state: true,
              result: [{ state: true, info_hash: "3333333333333333333333333333333333333333" }],
            }),
        } as Response;
      }
      if (url.startsWith(API_ENDPOINTS.U115_OFFLINE_TASKS)) {
        return { ok: true, json: async () => ({ tasks: [] }) } as Response;
      }
      if (url.startsWith(API_ENDPOINTS.TELEGRAM_API_BASE)) {
        const payload = JSON.parse(String(init?.body || "{}"));
        sentTgMessages.push(payload.text || "");
        return { ok: true, json: async () => ({ ok: true }) } as Response;
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const res = await SubscriptionScheduler.runCheck(env);

    expect(mockSearchAnimeResources).toHaveBeenCalledWith({
      name: "葬送的芙莉莲",
      japaneseName: "葬送のフリーレン",
      rawQuery: "芙莉莲",
      subgroup: "喵萌奶茶屋",
      source: "auto",
    });

    expect(pushedWpPathId).toBe("cid_frieren_season2");
    expect(pushedUrls).toEqual(["magnet:?xt=urn:btih:3333333333333333333333333333333333333333"]);
    expect(res.checked).toBe(1);
    expect(res.updated).toBe(1);
    expect(res.newEpisodesCount).toBe(1);
    expect(res.details).toEqual(["《葬送的芙莉莲》: 第 03 集"]);
    expect(sentTgMessages).toHaveLength(1);
    expect(sentTgMessages[0]).toContain("第 *03* 集");

    const savedRaw = await kv.get(KV_KEYS.SUBSCRIPTIONS);
    const saved = JSON.parse(savedRaw!).subscriptions[0] as TestSubscription;
    expect(saved.targetCid).toBe("cid_frieren_season2");
    expect(saved.downloadedEpisodes).toEqual([1, 2, 3]);
  });

  it("checks per-item pushRes.result so partially failed episodes are NOT marked downloaded", async () => {
    const kv = new MockKV();
    const sub: TestSubscription = {
      id: "sub_partial",
      animeName: "迷宫饭",
      officialTitle: "迷宫饭",
      season: 1,
      targetCid: "cid_dungeon_s1",
      targetPath: "/动漫/迷宫饭/Season 1/",
      downloadedEpisodes: [1, 2],
      source: "mikan",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      lastCheckedAt: "2026-01-02T00:00:00.000Z",
    };

    const env = createEnv(kv, { cookie: "UID=1; CID=1", updated_at: "2026-01-01T00:00:00.000Z" }, [sub]);

    const hash3 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const hash4 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    mockSearchAnimeResources.mockResolvedValue({
      releases: [
        {
          rawTitle: "[Sub] 迷宫饭 - 03 [1080p].mkv",
          magnet: `magnet:?xt=urn:btih:${hash3}`,
          group: "Sub",
          episodes: [3],
          isBatch: false,
          quality: "1080p",
          lang: "CHS",
        },
        {
          rawTitle: "[Sub] 迷宫饭 - 04 [1080p].mkv",
          magnet: `magnet:?xt=urn:btih:${hash4}`,
          group: "Sub",
          episodes: [4],
          isBatch: false,
          quality: "1080p",
          lang: "CHS",
        },
      ],
      sourceUsed: "蜜柑计划",
      sourceKey: "mikan",
    });

    vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue({ user_name: "Tester" });
    vi.spyOn(U115Client.prototype, "addOfflineTasks").mockResolvedValue({
      state: true,
      result: [
        { state: true, info_hash: hash3 },
        { state: false, error_msg: "magnet invalid" },
      ],
    });
    vi.spyOn(U115Client.prototype, "organizeSeasonDir").mockResolvedValue({
      moved: 1,
      renamed: 1,
      sampleNames: ["迷宫饭 S01E03.mkv"],
      officialTitle: "迷宫饭",
      season: 1,
    });
    const tgSpy = vi.spyOn(TelegramService.prototype, "sendMessage").mockResolvedValue(true);

    const res = await SubscriptionScheduler.runCheck(env);

    expect(res.updated).toBe(1);
    expect(res.newEpisodesCount).toBe(1);
    expect(res.details).toEqual(["《迷宫饭》: 第 03 集"]);
    expect(tgSpy).toHaveBeenCalledTimes(1);
    expect(tgSpy.mock.calls[0][1]).toContain("第 *03* 集");
    expect(tgSpy.mock.calls[0][1]).not.toContain("04");

    const saved = JSON.parse((await kv.get(KV_KEYS.SUBSCRIPTIONS))!).subscriptions[0] as TestSubscription;
    expect(saved.downloadedEpisodes).toEqual([1, 2, 3]);
  });

  it("handles organizeSeasonDir errors gracefully without losing downloadedEpisodes or aborting remaining subs", async () => {
    const kv = new MockKV();
    const subs: TestSubscription[] = [
      {
        id: "sub_1",
        animeName: "Anime A",
        officialTitle: "Anime A",
        season: 1,
        targetCid: "cid_a",
        targetPath: "/Anime A/Season 1/",
        downloadedEpisodes: [],
        source: "mikan",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
        lastCheckedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "sub_2",
        animeName: "Anime B",
        officialTitle: "Anime B",
        season: 1,
        targetCid: "cid_b",
        targetPath: "/Anime B/Season 1/",
        downloadedEpisodes: [],
        source: "mikan",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
        lastCheckedAt: "2026-01-02T00:00:00.000Z",
      },
    ];

    const env = createEnv(kv, { cookie: "UID=1; CID=1", updated_at: "2026-01-01T00:00:00.000Z" }, subs);

    mockSearchAnimeResources.mockImplementation(async ({ name }) => ({
      releases: [
        {
          rawTitle: `[Group] ${name} - 01 [1080p].mkv`,
          magnet:
            name === "Anime A"
              ? "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
              : "magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          group: "Group",
          episodes: [1],
          isBatch: false,
          quality: "1080p",
          lang: "CHS",
        },
      ],
      sourceUsed: "蜜柑计划",
      sourceKey: "mikan",
    }));

    vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue({ user_name: "Tester" });
    vi.spyOn(U115Client.prototype, "addOfflineTasks").mockResolvedValue({ state: true });
    vi.spyOn(U115Client.prototype, "organizeSeasonDir").mockImplementation(async (name) => {
      if (name === "Anime A") {
        throw new Error("Organize failed temporarily");
      }
      return { moved: 0, renamed: 1, sampleNames: [], officialTitle: name, season: 1 };
    });
    vi.spyOn(TelegramService.prototype, "sendMessage").mockResolvedValue(true);

    const res = await SubscriptionScheduler.runCheck(env);

    expect(res.checked).toBe(2);
    expect(res.updated).toBe(2);
    expect(res.newEpisodesCount).toBe(2);

    const saved = JSON.parse((await kv.get(KV_KEYS.SUBSCRIPTIONS))!).subscriptions as TestSubscription[];
    expect(saved[0].downloadedEpisodes).toEqual([1]);
    expect(saved[1].downloadedEpisodes).toEqual([1]);
  });

  it("caps checked subscriptions gracefully to guard against Cloudflare subrequest exhaustion and prioritizes oldest-checked", async () => {
    const kv = new MockKV();
    const subs: TestSubscription[] = Array.from({ length: 18 }, (_, i) => ({
      id: `sub_${i}`,
      animeName: `Anime_${i}`,
      officialTitle: `Anime_${i}`,
      season: 1,
      targetCid: `cid_${i}`,
      targetPath: `/Anime_${i}/Season 1/`,
      downloadedEpisodes: [],
      source: "auto",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      lastCheckedAt: new Date(Date.UTC(2026, 0, 18 - i)).toISOString(), // sub_17 is oldest!
    }));

    const env = createEnv(kv, { cookie: "UID=1; CID=1", updated_at: "2026-01-01T00:00:00.000Z" }, subs);
    const checkedOrder: string[] = [];

    mockSearchAnimeResources.mockImplementation(async ({ name }) => {
      checkedOrder.push(name);
      return { releases: [], sourceUsed: "蜜柑计划", sourceKey: "mikan" };
    });

    vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue({ user_name: "Tester" });

    const res = await SubscriptionScheduler.runCheck(env);

    expect(res.total).toBe(18);
    expect(res.checked).toBeGreaterThan(0);
    expect(res.checked).toBeLessThan(18);
    // Oldest-checked subscription (Anime_17) must be checked first
    expect(checkedOrder[0]).toBe("Anime_17");
  });
});

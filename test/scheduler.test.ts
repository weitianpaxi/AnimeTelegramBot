import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { API_ENDPOINTS, KV_KEYS } from "../src/config/constants";
import { AnimeRelease, AnimeSubscription, Env, UserConfig } from "../src/types";
import { U115Client } from "../src/services/u115";
import { TelegramService } from "../src/services/telegram";
import { BangumiService } from "../src/services/bangumi";
import { SubscriptionService } from "../src/services/subscription";

const { mockSearchAnimeResources } = vi.hoisted(() => ({
  mockSearchAnimeResources: vi.fn(),
}));

vi.mock("../src/services/aggregator", () => ({
  searchAnimeResources: mockSearchAnimeResources,
}));

import {
  selectEpisodesForSubscription,
  SubscriptionScheduler,
} from "../src/services/scheduler";

class MockKV {
  private store = new Map<string, string>();

  async get(key: string, type?: string): Promise<any> {
    const val = this.store.get(key);
    if (val === undefined) return null;
    return type === "json" ? JSON.parse(val) : val;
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
  userConfig: UserConfig | null,
  subscriptions: AnimeSubscription[]
): Env {
  if (userConfig) {
    kv.put(KV_KEYS.CONFIG, JSON.stringify(userConfig));
  }
  kv.put(KV_KEYS.SUBSCRIPTIONS, JSON.stringify({ subscriptions }));

  return {
    CONFIG_KV: kv as unknown as KVNamespace,
    TG_BOT_TOKEN: "test_tg_token",
    TG_ADMIN_ID: "10001",
  };
}

function makeSub(overrides: Partial<AnimeSubscription> = {}): AnimeSubscription {
  return {
    id: "sub_test",
    animeName: "测试番剧",
    officialTitle: "测试番剧",
    season: 1,
    targetCid: "cid_test_s1",
    targetPath: "/动漫/测试番剧/Season 1/",
    downloadedEpisodes: [],
    source: "mikan",
    status: "active",
    createdAt: "2026-12-01T00:00:00.000Z",
    lastCheckedAt: "2026-12-20T00:00:00.000Z",
    ...overrides,
  };
}

function makeRelease(overrides: Partial<AnimeRelease> = {}): AnimeRelease {
  return {
    rawTitle: "[喵萌奶茶屋] 测试番剧 - 01 [1080p][简日双语].mkv",
    magnet: "magnet:?xt=urn:btih:1111111111111111111111111111111111111111",
    group: "喵萌奶茶屋",
    episodes: [1],
    isBatch: false,
    quality: "1080p",
    lang: "CHS",
    langTag: "CHS_JP",
    ...overrides,
  };
}

describe("selectEpisodesForSubscription", () => {
  it("filters locked subgroup, quality, and language preferences and breaks ties by version", () => {
    const sub = makeSub({
      subgroup: "喵萌奶茶屋",
      preferredQuality: "1080p",
      preferredLang: "CHS",
      downloadedEpisodes: [1],
    });

    const releases: AnimeRelease[] = [
      makeRelease({
        rawTitle: "[LoliHouse] 测试番剧 - 02 [1080p][简日双语].mkv",
        group: "LoliHouse",
        episodes: [2],
        magnet: "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      }),
      makeRelease({
        rawTitle: "[喵萌奶茶屋] 测试番剧 - 02 [720p][简日双语].mkv",
        quality: "720p",
        episodes: [2],
        magnet: "magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      }),
      makeRelease({
        rawTitle: "[喵萌奶茶屋] 测试番剧 - 02 [1080p][CHT].mkv",
        lang: "CHT",
        langTag: "CHT",
        episodes: [2],
        magnet: "magnet:?xt=urn:btih:cccccccccccccccccccccccccccccccccccccccc",
      }),
      makeRelease({
        rawTitle: "[喵萌奶茶屋] 测试番剧 - 02 [1080p][CHS].mkv",
        lang: "CHS",
        langTag: "CHS",
        episodes: [2],
        magnet: "magnet:?xt=urn:btih:dddddddddddddddddddddddddddddddddddddddd",
      }),
      makeRelease({
        rawTitle: "[喵萌奶茶屋] 测试番剧 - 02v2 [1080p][CHS].mkv",
        lang: "CHS",
        langTag: "CHS",
        episodes: [2],
        magnet: "magnet:?xt=urn:btih:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      }),
      makeRelease({
        rawTitle: "[喵萌奶茶屋] 测试番剧 - 03 [1080p][简繁内封].mkv",
        lang: "CHS",
        langTag: "CHS_CHT",
        episodes: [3],
        magnet: "magnet:?xt=urn:btih:ffffffffffffffffffffffffffffffffffffffff",
      }),
    ];

    const selected = selectEpisodesForSubscription(sub, releases);
    expect(selected.map((c) => c.logicalEpisode)).toEqual([2, 3]);
    expect(selected[0].release.rawTitle).toContain("02v2");
    expect(selected[1].release.langTag).toBe("CHS_CHT");
  });

  it("enforces strict CHS_JP, CHS_CHT, and CHT language preference matching", () => {
    const releases: AnimeRelease[] = [
      makeRelease({ rawTitle: "[G] Show - 01 [1080p][CHS].mkv", lang: "CHS", langTag: "CHS", episodes: [1] }),
      makeRelease({ rawTitle: "[G] Show - 02 [1080p][CHS_JP].mkv", lang: "CHS", langTag: "CHS_JP", episodes: [2] }),
      makeRelease({ rawTitle: "[G] Show - 03 [1080p][CHS_CHT].mkv", lang: "CHS", langTag: "CHS_CHT", episodes: [3] }),
      makeRelease({ rawTitle: "[G] Show - 04 [1080p][CHT].mkv", lang: "CHT", langTag: "CHT", episodes: [4] }),
    ];

    expect(
      selectEpisodesForSubscription(makeSub({ preferredLang: "CHS_JP" }), releases).map((c) => c.logicalEpisode)
    ).toEqual([2]);
    expect(
      selectEpisodesForSubscription(makeSub({ preferredLang: "CHS_CHT" }), releases).map((c) => c.logicalEpisode)
    ).toEqual([3]);
    expect(
      selectEpisodesForSubscription(makeSub({ preferredLang: "CHT" }), releases).map((c) => c.logicalEpisode)
    ).toEqual([3, 4]);
  });

  it("prefers sticky lastSubgroup when unlocked and falls back when unavailable", () => {
    const sub = makeSub({
      subgroup: undefined,
      lastSubgroup: "悠哈璃羽字幕社",
    });

    const releases: AnimeRelease[] = [
      makeRelease({
        rawTitle: "[喵萌奶茶屋] 测试番剧 - 01 [1080p][简日双语].mkv",
        group: "喵萌奶茶屋",
        episodes: [1],
      }),
      makeRelease({
        rawTitle: "[悠哈璃羽字幕社] 测试番剧 - 01 [1080p][CHS].mkv",
        group: "悠哈璃羽字幕社",
        langTag: "CHS",
        episodes: [1],
      }),
      makeRelease({
        rawTitle: "[LoliHouse] 测试番剧 - 02 [1080p][简繁内封].mkv",
        group: "LoliHouse",
        langTag: "CHS_CHT",
        episodes: [2],
      }),
    ];

    const selected = selectEpisodesForSubscription(sub, releases);
    expect(selected.map((c) => [c.logicalEpisode, c.release.group])).toEqual([
      [1, "悠哈璃羽字幕社"],
      [2, "LoliHouse"],
    ]);
  });

  it("maps episodeOffset correctly, rejects S1 eps 1..offset, and accepts explicit S2 eps", () => {
    const sub = makeSub({
      season: 2,
      episodeOffset: 12,
      startEpisode: 2,
      downloadedEpisodes: [],
    });

    const releases: AnimeRelease[] = [
      makeRelease({ rawTitle: "[Sub] Show - 05 [1080p].mkv", episodes: [5] }), // S1 ep rejected
      makeRelease({ rawTitle: "[Sub] Show - 12 [1080p].mkv", episodes: [12] }), // S1 finale rejected
      makeRelease({ rawTitle: "[Sub] Show - 13 [1080p].mkv", episodes: [13] }), // logical 1 < startEpisode 2
      makeRelease({ rawTitle: "[Sub] Show - 14 [1080p].mkv", episodes: [14] }), // logical 2 accepted
      makeRelease({ rawTitle: "[Sub] Show S02E03 [1080p].mkv", episodes: [3] }), // explicit S2 logical 3 accepted
      makeRelease({ rawTitle: "[Sub] Show S01E15 [1080p].mkv", episodes: [15] }), // explicit S1 rejected
    ];

    const selected = selectEpisodesForSubscription(sub, releases);
    expect(selected.map((c) => ({ logical: c.logicalEpisode, raw: c.rawEpisode }))).toEqual([
      { logical: 2, raw: 14 },
      { logical: 3, raw: 3 },
    ]);
  });

  it("filters old-season pubDate, out-of-range episodes, startEpisode floor, and active pendingOrganize items", () => {
    const sub = makeSub({
      season: 2,
      airDate: "2026-10-01",
      totalEps: 12,
      startEpisode: 2,
      pendingOrganize: [
        {
          episode: 3,
          hash: "3333333333333333333333333333333333333333",
          rawTitle: "ep3",
          pushedAt: "2026-12-20T00:00:00.000Z",
          attempts: 0,
        },
        {
          episode: 4,
          hash: "4444444444444444444444444444444444444444",
          rawTitle: "ep4",
          pushedAt: "2026-12-20T00:00:00.000Z",
          attempts: 1,
          failed: true,
        },
      ],
    });

    const releases: AnimeRelease[] = [
      makeRelease({ rawTitle: "[Sub] Show - 01 [1080p].mkv", episodes: [1], pubDate: "2026-10-02T00:00:00.000Z" }),
      makeRelease({ rawTitle: "[Sub] Show - 02 [1080p].mkv", episodes: [2], pubDate: "2026-06-01T00:00:00.000Z" }), // >30d before airDate
      makeRelease({ rawTitle: "[Sub] Show - 03 [1080p].mkv", episodes: [3], pubDate: "2026-10-15T00:00:00.000Z" }), // active pending -> skipped
      makeRelease({ rawTitle: "[Sub] Show - 04 [1080p].mkv", episodes: [4], pubDate: "2026-10-22T00:00:00.000Z" }), // failed pending -> retry allowed
      makeRelease({ rawTitle: "[Sub] Show - 05 [1080p].mkv", episodes: [5], pubDate: "2026-10-29T00:00:00.000Z" }),
      makeRelease({ rawTitle: "[Sub] Show - 15 [1080p].mkv", episodes: [15], pubDate: "2026-11-05T00:00:00.000Z" }), // > totalEps + 2
      makeRelease({ rawTitle: "[Sub] Show S02E02 [1080p].mkv", episodes: [2], pubDate: "2026-06-01T00:00:00.000Z" }), // explicit S2 skips pubDate guard
    ];

    const selected = selectEpisodesForSubscription(sub, releases);
    expect(selected.map((c) => c.logicalEpisode)).toEqual([2, 4, 5]);
  });

  it("skips blockedSubgroups for unlocked subscriptions even when higher-scored, while respecting explicit subgroup locks (A3)", () => {
    const now = new Date("2026-12-25T08:00:00.000Z");
    const blockedHighScore = makeRelease({
      rawTitle: "[BadSub] 测试番剧 - 01 [1080p][简日双语].mkv",
      group: "BadSub",
      quality: "1080p",
      lang: "CHS",
      langTag: "CHS_JP",
      episodes: [1],
      magnet: "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
    const allowedLowerScore = makeRelease({
      rawTitle: "[GoodSub] 测试番剧 - 01 [720p][CHS].mkv",
      group: "GoodSub",
      quality: "720p",
      lang: "CHS",
      langTag: "CHS",
      episodes: [1],
      magnet: "magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });

    const unlockedSub = makeSub({
      subgroup: undefined,
      preferredQuality: "any",
      preferredLang: "any",
    });

    // 1. Only available release belongs to a blocked subgroup -> returns []
    expect(
      selectEpisodesForSubscription(unlockedSub, [blockedHighScore], now, {
        blockedSubgroups: ["BadSub"],
      })
    ).toEqual([]);

    // 2. Higher-score blocked release + lower-score non-blocked release -> selects ONLY non-blocked
    const mixedSelected = selectEpisodesForSubscription(
      unlockedSub,
      [blockedHighScore, allowedLowerScore],
      now,
      { blockedSubgroups: ["badsub"] }
    );
    expect(mixedSelected).toHaveLength(1);
    expect(mixedSelected[0].release.group).toBe("GoodSub");
    expect(mixedSelected[0].release.magnet).toBe(allowedLowerScore.magnet);

    // 3. Explicit sub.subgroup lock takes precedence over global blockedSubgroups
    const lockedSub = makeSub({
      subgroup: "BadSub",
      preferredQuality: "any",
      preferredLang: "any",
    });
    const lockedSelected = selectEpisodesForSubscription(
      lockedSub,
      [blockedHighScore, allowedLowerScore],
      now,
      { blockedSubgroups: ["BadSub"] }
    );
    expect(lockedSelected).toHaveLength(1);
    expect(lockedSelected[0].release.group).toBe("BadSub");
    expect(lockedSelected[0].release.magnet).toBe(blockedHighScore.magnet);
  });
});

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
    const sub = makeSub({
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
      createdAt: "2026-01-01T00:00:00.000Z",
      lastCheckedAt: "2026-01-02T00:00:00.000Z",
    });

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
    const sentTgPayloads: Array<{ text: string; parse_mode?: string }> = [];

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
        sentTgPayloads.push(payload);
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
    expect(sentTgPayloads).toHaveLength(1);
    expect(sentTgPayloads[0].parse_mode).toBe("HTML");
    expect(sentTgPayloads[0].text).toContain("第 <b>03</b> 集");

    const savedRaw = await kv.get(KV_KEYS.SUBSCRIPTIONS);
    const saved = JSON.parse(savedRaw!).subscriptions[0] as AnimeSubscription;
    expect(saved.targetCid).toBe("cid_frieren_season2");
    expect(saved.downloadedEpisodes).toEqual([1, 2, 3]);
  });

  it("checks per-item pushRes.result so partially failed episodes are NOT marked downloaded", async () => {
    const kv = new MockKV();
    const sub = makeSub({
      id: "sub_partial",
      animeName: "迷宫饭",
      officialTitle: "迷宫饭",
      season: 1,
      targetCid: "cid_dungeon_s1",
      targetPath: "/动漫/迷宫饭/Season 1/",
      downloadedEpisodes: [1, 2],
      source: "mikan",
    });

    const env = createEnv(kv, { cookie: "UID=1; CID=1", updated_at: "2026-01-01T00:00:00.000Z" }, [sub]);

    const hash3 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const hash4 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    mockSearchAnimeResources.mockResolvedValue({
      releases: [
        makeRelease({
          rawTitle: "[Sub] 迷宫饭 - 03 [1080p].mkv",
          magnet: `magnet:?xt=urn:btih:${hash3}`,
          group: "Sub",
          episodes: [3],
        }),
        makeRelease({
          rawTitle: "[Sub] 迷宫饭 - 04 [1080p].mkv",
          magnet: `magnet:?xt=urn:btih:${hash4}`,
          group: "Sub",
          episodes: [4],
        }),
      ],
      sourceUsed: "蜜柑计划",
      sourceKey: "mikan",
    });

    vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue({ user_name: "Tester" });
    vi.spyOn(U115Client.prototype, "getOfflineTasks").mockResolvedValue([
      { info_hash: hash3, status: 2, percentDone: 100 },
    ]);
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
    expect(tgSpy.mock.calls[0][1]).toContain("第 <b>03</b> 集");
    expect(tgSpy.mock.calls[0][1]).not.toContain("04");
    expect(tgSpy.mock.calls[0][2]).toEqual({ parse_mode: "HTML" });

    const saved = JSON.parse((await kv.get(KV_KEYS.SUBSCRIPTIONS))!).subscriptions[0] as AnimeSubscription;
    expect(saved.downloadedEpisodes).toEqual([1, 2, 3]);
    expect(saved.pendingOrganize).toEqual([]);
  });

  it("handles organizeSeasonDir errors gracefully by queueing pendingOrganize without aborting remaining subs", async () => {
    const kv = new MockKV();
    const subs: AnimeSubscription[] = [
      makeSub({
        id: "sub_1",
        animeName: "Anime A",
        officialTitle: "Anime A",
        targetCid: "cid_a",
        targetPath: "/Anime A/Season 1/",
        lastCheckedAt: "2026-01-01T00:00:00.000Z",
      }),
      makeSub({
        id: "sub_2",
        animeName: "Anime B",
        officialTitle: "Anime B",
        targetCid: "cid_b",
        targetPath: "/Anime B/Season 1/",
        lastCheckedAt: "2026-01-02T00:00:00.000Z",
      }),
    ];

    const env = createEnv(kv, { cookie: "UID=1; CID=1", updated_at: "2026-01-01T00:00:00.000Z" }, subs);

    mockSearchAnimeResources.mockImplementation(async ({ name }) => ({
      releases: [
        makeRelease({
          rawTitle: `[Group] ${name} - 01 [1080p].mkv`,
          magnet:
            name === "Anime A"
              ? "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
              : "magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          group: "Group",
          episodes: [1],
        }),
      ],
      sourceUsed: "蜜柑计划",
      sourceKey: "mikan",
    }));

    vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue({ user_name: "Tester" });
    vi.spyOn(U115Client.prototype, "getOfflineTasks").mockResolvedValue([]);
    vi.spyOn(U115Client.prototype, "addOfflineTasks").mockResolvedValue({ state: true });
    vi.spyOn(U115Client.prototype, "organizeSeasonDir").mockImplementation(async (name) => {
      if (name === "Anime A") {
        throw new Error("Organize failed temporarily");
      }
      return { moved: 0, renamed: 1, sampleNames: [], officialTitle: name, season: 1 };
    });
    const tgSpy = vi.spyOn(TelegramService.prototype, "sendMessage").mockResolvedValue(true);

    const res = await SubscriptionScheduler.runCheck(env);

    expect(res.checked).toBe(2);
    expect(res.updated).toBe(2);
    expect(res.newEpisodesCount).toBe(2);
    expect(tgSpy).toHaveBeenCalledTimes(1); // single consolidated summary

    const saved = JSON.parse((await kv.get(KV_KEYS.SUBSCRIPTIONS))!).subscriptions as AnimeSubscription[];
    expect(saved[0].downloadedEpisodes).toEqual([1]);
    expect(saved[0].pendingOrganize).toHaveLength(1);
    expect(saved[0].pendingOrganize![0].episode).toBe(1);
    expect(saved[1].downloadedEpisodes).toEqual([1]);
    expect(saved[1].pendingOrganize).toEqual([]);
  });

  it("caps checked subscriptions gracefully to guard against Cloudflare subrequest exhaustion and prioritizes oldest-checked", async () => {
    const kv = new MockKV();
    const subs: AnimeSubscription[] = Array.from({ length: 18 }, (_, i) =>
      makeSub({
        id: `sub_${i}`,
        animeName: `Anime_${i}`,
        officialTitle: `Anime_${i}`,
        targetCid: `cid_${i}`,
        targetPath: `/Anime_${i}/Season 1/`,
        source: "auto",
        lastCheckedAt: new Date(Date.UTC(2026, 0, 18 - i)).toISOString(),
      })
    );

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
    expect(res.deferred).toBe(18 - res.checked);
    expect(checkedOrder[0]).toBe("Anime_17");
  });

  it("queues non-instant tasks into pendingOrganize and closes them out on next run with auto-finish", async () => {
    const kv = new MockKV();
    const t1 = new Date("2026-12-25T04:00:00.000Z");
    const t2 = new Date("2026-12-25T08:00:00.000Z");
    const hash12 = "1212121212121212121212121212121212121212";

    const sub = makeSub({
      id: "sub_delayed",
      animeName: "延期整理番",
      officialTitle: "延期整理番",
      season: 2,
      episodeOffset: 12,
      totalEps: 12,
      downloadedEpisodes: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    });

    const env = createEnv(kv, { cookie: "UID=1; CID=1", updated_at: "2026-12-01T00:00:00.000Z" }, [sub]);

    mockSearchAnimeResources.mockResolvedValue({
      releases: [
        makeRelease({
          rawTitle: "[喵萌奶茶屋] 延期整理番 - 24 [1080p][简日双语].mkv",
          magnet: `magnet:?xt=urn:btih:${hash12}`,
          episodes: [24],
        }),
      ],
      sourceUsed: "蜜柑计划",
      sourceKey: "mikan",
    });

    vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue({ user_name: "Tester" });
    vi.spyOn(U115Client.prototype, "addOfflineTasks").mockResolvedValue({ state: true });
    vi.spyOn(U115Client.prototype, "getOfflineTasks").mockResolvedValue([
      { info_hash: hash12, status: 1, percentDone: 45 },
    ]);
    const orgSpy = vi.spyOn(U115Client.prototype, "organizeSeasonDir").mockResolvedValue({
      moved: 1,
      renamed: 1,
      sampleNames: ["延期整理番 S02E12.mkv"],
      officialTitle: "延期整理番",
      season: 2,
    });
    const tgSpy = vi.spyOn(TelegramService.prototype, "sendMessage").mockResolvedValue(true);
    vi.spyOn(Date, "now").mockReturnValue(t1.getTime());

    // Run 1: task still downloading (status: 1) -> queued in pendingOrganize, NOT finished yet
    const res1 = await SubscriptionScheduler.runCheck(env, undefined, { now: t1 });
    expect(orgSpy).not.toHaveBeenCalled();
    expect(res1.updates).toHaveLength(1);
    expect(res1.updates![0].organizedNow).toBe(false);
    expect(res1.updates![0].finishedNow).toBe(false);
    expect(tgSpy).toHaveBeenCalledTimes(1);
    expect(tgSpy.mock.calls[0][1]).toContain("⏳ 离线中");
    expect(tgSpy.mock.calls[0][2]).toEqual({ parse_mode: "HTML" });

    const subAfterRun1 = (await new SubscriptionService(env.CONFIG_KV).getAllSubscriptions())[0];
    expect(subAfterRun1.status).toBe("active");
    expect(subAfterRun1.pendingOrganize).toHaveLength(1);
    expect(subAfterRun1.pendingOrganize![0]).toMatchObject({
      episode: 12,
      rawEpisode: 24,
      hash: hash12,
    });

    // Run 2: task completed (status: 2) -> Phase 1 organizes with episodeOffset, clears pending, auto-finishes
    mockSearchAnimeResources.mockResolvedValue({ releases: [], sourceUsed: "蜜柑计划", sourceKey: "mikan" });
    vi.spyOn(U115Client.prototype, "getOfflineTasks").mockResolvedValue([
      { info_hash: hash12, status: 2, percentDone: 100 },
    ]);
    vi.spyOn(Date, "now").mockReturnValue(t2.getTime());

    const res2 = await SubscriptionScheduler.runCheck(env, undefined, { now: t2 });
    expect(orgSpy).toHaveBeenCalledWith(
      "延期整理番",
      2,
      "cid_test_s1",
      "0",
      "延期整理番",
      12
    );
    expect(res2.organizedCount).toBe(1);
    expect(res2.finishedCount).toBe(1);
    expect(res2.finishedTitles).toEqual(["延期整理番"]);
    expect(tgSpy).toHaveBeenCalledTimes(2);
    expect(tgSpy.mock.calls[1][1]).toContain("补整理完成");
    expect(tgSpy.mock.calls[1][1]).toContain("已自动完结");

    const subService = new SubscriptionService(env.CONFIG_KV);
    const subAfterRun2 = (await subService.getAllSubscriptions())[0];
    expect(subAfterRun2.status).toBe("finished");
    expect(subAfterRun2.finishedAt).toBe(t2.toISOString());
    expect(subAfterRun2.pendingOrganize).toEqual([]);

    const events = await subService.getActivityEvents();
    expect(events.map((e) => e.type)).toEqual(["new_episodes", "organized", "finished"]);
  });

  it("debounces failure alerts until 3 consecutive failures and alerts once for 48h stale pending items", async () => {
    const kv = new MockKV();
    const baseNow = new Date("2026-12-25T08:00:00.000Z");
    const staleHash = "9999999999999999999999999999999999999999";

    const failingSub = makeSub({
      id: "sub_fail",
      animeName: "报错番",
      officialTitle: "报错番",
    });
    const staleSub = makeSub({
      id: "sub_stale",
      animeName: "超时番",
      officialTitle: "超时番",
      pendingOrganize: [
        {
          episode: 5,
          hash: staleHash,
          rawTitle: "[Sub] 超时番 - 05.mkv",
          pushedAt: new Date(baseNow.getTime() - 49 * 3600 * 1000).toISOString(),
          attempts: 0,
        },
      ],
    });

    const env = createEnv(kv, { cookie: "UID=1; CID=1", updated_at: "2026-12-01T00:00:00.000Z" }, [
      failingSub,
      staleSub,
    ]);

    vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue({ user_name: "Tester" });
    vi.spyOn(U115Client.prototype, "getOfflineTasks").mockResolvedValue([
      { info_hash: staleHash, status: 1, percentDone: 10 },
    ]);
    mockSearchAnimeResources.mockImplementation(async ({ name }) => {
      if (name === "报错番") {
        throw new Error("Upstream timeout");
      }
      return { releases: [], sourceUsed: "蜜柑计划", sourceKey: "mikan" };
    });
    const tgSpy = vi.spyOn(TelegramService.prototype, "sendMessage").mockResolvedValue(true);
    vi.spyOn(Date, "now").mockReturnValue(baseNow.getTime());

    // Run 1: failingSub failure #1 (silent), staleSub hits 48h -> alerts once
    const res1 = await SubscriptionScheduler.runCheck(env, undefined, { now: baseNow });
    expect(res1.alertsCount).toBe(1);
    expect(res1.alertDetails![0].officialTitle).toBe("超时番");
    expect(res1.alertDetails![0].staleHours).toBe(49);
    expect(tgSpy).toHaveBeenCalledTimes(1);
    expect(tgSpy.mock.calls[0][1]).toContain("滞留 49 小时");

    const after1 = await new SubscriptionService(env.CONFIG_KV).getAllSubscriptions();
    expect(after1.find((s) => s.id === "sub_fail")?.consecutiveFailures).toBe(1);
    expect(after1.find((s) => s.id === "sub_stale")?.pendingOrganize![0].failed).toBe(true);

    // Run 2: failingSub failure #2 (silent), staleSub already marked failed -> no re-alert
    const res2 = await SubscriptionScheduler.runCheck(env, undefined, { now: baseNow });
    expect(res2.alertsCount).toBe(0);
    expect(tgSpy).toHaveBeenCalledTimes(1);

    // Run 3: failingSub failure #3 -> alert triggered!
    const res3 = await SubscriptionScheduler.runCheck(env, undefined, { now: baseNow });
    expect(res3.alertsCount).toBe(1);
    expect(res3.alertDetails![0]).toMatchObject({
      officialTitle: "报错番",
      consecutiveFailures: 3,
      reason: "Upstream timeout",
    });
    expect(tgSpy).toHaveBeenCalledTimes(2);
    expect(tgSpy.mock.calls[1][1]).toContain("连续失败 3 次");
  });

  it("prioritizes airing today/yesterday over older non-airing subscriptions", async () => {
    const kv = new MockKV();
    // 2026-12-25T04:00:00Z = Friday (weekday 5) 12:00 Asia/Shanghai; yesterday = Thursday (4)
    const now = new Date("2026-12-25T04:00:00.000Z");

    const subs: AnimeSubscription[] = [
      makeSub({
        id: "sub_old_mon",
        animeName: "周一老番",
        officialTitle: "周一老番",
        airWeekday: 1,
        lastCheckedAt: "2026-12-01T00:00:00.000Z",
      }),
      makeSub({
        id: "sub_fri",
        animeName: "周五新番",
        officialTitle: "周五新番",
        airWeekday: 5,
        lastCheckedAt: "2026-12-24T12:00:00.000Z",
      }),
      makeSub({
        id: "sub_thu",
        animeName: "周四新番",
        officialTitle: "周四新番",
        airWeekday: 4,
        lastCheckedAt: "2026-12-24T08:00:00.000Z",
      }),
    ];

    const env = createEnv(kv, { cookie: "UID=1; CID=1", updated_at: "2026-12-01T00:00:00.000Z" }, subs);
    const checkedOrder: string[] = [];

    vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue({ user_name: "Tester" });
    mockSearchAnimeResources.mockImplementation(async ({ name }) => {
      checkedOrder.push(name);
      return { releases: [], sourceUsed: "蜜柑计划", sourceKey: "mikan" };
    });

    await SubscriptionScheduler.runCheck(env, undefined, { now });
    expect(checkedOrder).toEqual(["周四新番", "周五新番", "周一老番"]);
  });

  it("allows targeted subscriptionId checks even when a subscription is paused", async () => {
    const kv = new MockKV();
    const subs = [
      makeSub({ id: "sub_paused", animeName: "暂停番", officialTitle: "暂停番", status: "paused" }),
      makeSub({ id: "sub_active", animeName: "活跃番", officialTitle: "活跃番", status: "active" }),
    ];
    const env = createEnv(kv, { cookie: "UID=1; CID=1", updated_at: "2026-12-01T00:00:00.000Z" }, subs);
    const checkedOrder: string[] = [];

    vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue({ user_name: "Tester" });
    mockSearchAnimeResources.mockImplementation(async ({ name }) => {
      checkedOrder.push(name);
      return { releases: [], sourceUsed: "蜜柑计划", sourceKey: "mikan" };
    });

    const res = await SubscriptionScheduler.runCheck(env, undefined, { subscriptionId: "sub_paused" });
    expect(res.checked).toBe(1);
    expect(checkedOrder).toEqual(["暂停番"]);
  });

  it("excludes immediately failed post-push tasks (status -1) from downloadedEpisodes/updates/events so they remain retryable", async () => {
    const kv = new MockKV();
    const now = new Date("2026-12-25T08:00:00.000Z");
    const hash3 = "3333333333333333333333333333333333333333";
    const hash4 = "4444444444444444444444444444444444444444";

    const sub = makeSub({
      id: "sub_partial_fail",
      animeName: "部分失败番",
      officialTitle: "部分失败番",
      totalEps: 4,
      downloadedEpisodes: [1, 2],
    });
    const env = createEnv(kv, { cookie: "UID=1; CID=1", updated_at: "2026-12-01T00:00:00.000Z" }, [sub]);

    const release3 = makeRelease({
      rawTitle: "[Sub] 部分失败番 - 03 [1080p].mkv",
      magnet: `magnet:?xt=urn:btih:${hash3}`,
      episodes: [3],
    });
    const release4 = makeRelease({
      rawTitle: "[Sub] 部分失败番 - 04 [1080p].mkv",
      magnet: `magnet:?xt=urn:btih:${hash4}`,
      episodes: [4],
    });

    mockSearchAnimeResources.mockResolvedValue({
      releases: [release3, release4],
      sourceUsed: "蜜柑计划",
      sourceKey: "mikan",
    });

    vi.spyOn(Date, "now").mockReturnValue(now.getTime());
    vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue({ user_name: "Tester" });
    vi.spyOn(U115Client.prototype, "addOfflineTasks").mockResolvedValue({ state: true });
    vi.spyOn(U115Client.prototype, "getOfflineTasks").mockResolvedValue([
      { info_hash: hash3, status: 1, percentDone: 25 },
      { info_hash: hash4, status: -1, error_msg: "链接已失效" },
    ]);
    const tgSpy = vi.spyOn(TelegramService.prototype, "sendMessage").mockResolvedValue(true);

    const res = await SubscriptionScheduler.runCheck(env, undefined, { now });

    expect(res.updated).toBe(1);
    expect(res.newEpisodesCount).toBe(1);
    expect(res.details).toEqual(["《部分失败番》: 第 03 集"]);
    expect(res.updates).toHaveLength(1);
    expect(res.updates![0].episodes).toEqual([3]);
    expect(res.updates![0].organizedNow).toBe(false);
    expect(res.updates![0].finishedNow).toBe(false);
    expect(res.alertsCount).toBe(1);
    expect(res.alertDetails![0]).toMatchObject({
      subscriptionId: "sub_partial_fail",
      reason: "链接已失效",
    });
    expect(tgSpy).toHaveBeenCalledTimes(1);

    const subService = new SubscriptionService(env.CONFIG_KV);
    const saved = (await subService.getAllSubscriptions())[0];
    expect(saved.status).toBe("active");
    expect(saved.downloadedEpisodes).toEqual([1, 2, 3]);
    expect(saved.pendingOrganize).toHaveLength(2);
    expect(saved.pendingOrganize!.find((p) => p.episode === 3)?.failed).toBeUndefined();
    expect(saved.pendingOrganize!.find((p) => p.episode === 4)).toMatchObject({
      episode: 4,
      hash: hash4,
      failed: true,
      lastError: "链接已失效",
    });

    const events = await subService.getActivityEvents();
    expect(events.map((e) => [e.type, e.episodes || null])).toEqual([
      ["new_episodes", [3]],
      ["alert", null],
    ]);

    // Episode 4 must remain retryable on the next selection pass
    const retryCandidates = selectEpisodesForSubscription(saved, [release3, release4], now);
    expect(retryCandidates.map((c) => c.logicalEpisode)).toEqual([4]);
  });

  it("persists failed pendingOrganize and alert without bumping updated/lastDownloadedAt when all pushed tasks fail immediately", async () => {
    const kv = new MockKV();
    const now = new Date("2026-12-25T08:00:00.000Z");
    const hash4 = "4444444444444444444444444444444444444444";

    const sub = makeSub({
      id: "sub_all_fail",
      animeName: "全失败番",
      officialTitle: "全失败番",
      downloadedEpisodes: [],
      lastCheckedAt: "2026-12-24T00:00:00.000Z",
    });
    const env = createEnv(kv, { cookie: "UID=1; CID=1", updated_at: "2026-12-01T00:00:00.000Z" }, [sub]);

    mockSearchAnimeResources.mockResolvedValue({
      releases: [
        makeRelease({
          rawTitle: "[Sub] 全失败番 - 04 [1080p].mkv",
          magnet: `magnet:?xt=urn:btih:${hash4}`,
          episodes: [4],
        }),
      ],
      sourceUsed: "蜜柑计划",
      sourceKey: "mikan",
    });

    vi.spyOn(Date, "now").mockReturnValue(now.getTime());
    vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue({ user_name: "Tester" });
    vi.spyOn(U115Client.prototype, "addOfflineTasks").mockResolvedValue({ state: true });
    vi.spyOn(U115Client.prototype, "getOfflineTasks").mockResolvedValue([
      { info_hash: hash4, status: -1, error_msg: "解析种子失败" },
    ]);
    const tgSpy = vi.spyOn(TelegramService.prototype, "sendMessage").mockResolvedValue(true);

    const res = await SubscriptionScheduler.runCheck(env, undefined, { now });

    expect(res.updated).toBe(0);
    expect(res.newEpisodesCount).toBe(0);
    expect(res.details).toEqual([]);
    expect(res.updates).toEqual([]);
    expect(res.alertsCount).toBe(1);
    expect(res.alertDetails![0]).toMatchObject({
      subscriptionId: "sub_all_fail",
      reason: "解析种子失败",
    });
    expect(tgSpy).toHaveBeenCalledTimes(1);
    expect(tgSpy.mock.calls[0][1]).toContain("解析种子失败");

    const subService = new SubscriptionService(env.CONFIG_KV);
    const saved = (await subService.getAllSubscriptions())[0];
    expect(saved.downloadedEpisodes).toEqual([]);
    expect(saved.lastDownloadedAt).toBeUndefined();
    expect(saved.lastCheckedAt).toBe(now.toISOString());
    expect(saved.pendingOrganize).toHaveLength(1);
    expect(saved.pendingOrganize![0]).toMatchObject({
      episode: 4,
      hash: hash4,
      failed: true,
      lastError: "解析种子失败",
    });

    const events = await subService.getActivityEvents();
    expect(events.map((e) => e.type)).toEqual(["alert"]);
  });

  it("loads blockedSubgroups from agent_taste_profile in KV during runCheckDetailed and respects explicit subgroup locks (A3)", async () => {
    const kv = new MockKV();
    const now = new Date("2026-12-25T08:00:00.000Z");
    const blockedEp1Hash = "1111111111111111111111111111111111111111";
    const blockedEp2Hash = "2222222222222222222222222222222222222222";
    const allowedEp2Hash = "3333333333333333333333333333333333333333";
    const lockedEp1Hash = "4444444444444444444444444444444444444444";

    const unlockedSub = makeSub({
      id: "sub_unlocked",
      animeName: "无锁测试番",
      officialTitle: "无锁测试番",
      subgroup: undefined,
      preferredQuality: "any",
      preferredLang: "any",
      targetCid: "cid_unlocked",
    });
    const lockedSub = makeSub({
      id: "sub_locked",
      animeName: "锁定测试番",
      officialTitle: "锁定测试番",
      subgroup: "BadSub",
      preferredQuality: "any",
      preferredLang: "any",
      targetCid: "cid_locked",
    });

    const env = createEnv(
      kv,
      { cookie: "UID=1; CID=1", updated_at: "2026-12-01T00:00:00.000Z" },
      [unlockedSub, lockedSub]
    );
    await kv.put(
      KV_KEYS.AGENT_PROFILE,
      JSON.stringify({
        favoriteGenres: [],
        dislikedGenres: [],
        preferredQuality: "1080p",
        preferredLang: "CHS_JP",
        preferredSubgroups: [],
        blockedSubgroups: ["BadSub"],
        autoSubscribePolicy: "ask_first",
        updatedAt: now.toISOString(),
      })
    );

    mockSearchAnimeResources.mockImplementation(async ({ name }) => {
      if (name === "无锁测试番") {
        return {
          releases: [
            makeRelease({
              rawTitle: "[BadSub] 无锁测试番 - 01 [1080p][简日双语].mkv",
              group: "BadSub",
              quality: "1080p",
              lang: "CHS",
              langTag: "CHS_JP",
              episodes: [1],
              magnet: `magnet:?xt=urn:btih:${blockedEp1Hash}`,
            }),
            makeRelease({
              rawTitle: "[BadSub] 无锁测试番 - 02 [1080p][简日双语].mkv",
              group: "BadSub",
              quality: "1080p",
              lang: "CHS",
              langTag: "CHS_JP",
              episodes: [2],
              magnet: `magnet:?xt=urn:btih:${blockedEp2Hash}`,
            }),
            makeRelease({
              rawTitle: "[GoodSub] 无锁测试番 - 02 [720p][CHS].mkv",
              group: "GoodSub",
              quality: "720p",
              lang: "CHS",
              langTag: "CHS",
              episodes: [2],
              magnet: `magnet:?xt=urn:btih:${allowedEp2Hash}`,
            }),
          ],
          sourceUsed: "蜜柑计划",
          sourceKey: "mikan",
        };
      }
      return {
        releases: [
          makeRelease({
            rawTitle: "[BadSub] 锁定测试番 - 01 [1080p][简日双语].mkv",
            group: "BadSub",
            episodes: [1],
            magnet: `magnet:?xt=urn:btih:${lockedEp1Hash}`,
          }),
        ],
        sourceUsed: "蜜柑计划",
        sourceKey: "mikan",
      };
    });

    vi.spyOn(Date, "now").mockReturnValue(now.getTime());
    vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue({ user_name: "Tester" });
    const addTasksSpy = vi
      .spyOn(U115Client.prototype, "addOfflineTasks")
      .mockResolvedValue({ state: true });
    vi.spyOn(U115Client.prototype, "getOfflineTasks").mockResolvedValue([
      { info_hash: allowedEp2Hash, status: 2, percentDone: 100 },
      { info_hash: lockedEp1Hash, status: 2, percentDone: 100 },
    ]);
    vi.spyOn(U115Client.prototype, "organizeSeasonDir").mockResolvedValue({
      moved: 1,
      renamed: 1,
      sampleNames: [],
      officialTitle: "test",
      season: 1,
    });
    vi.spyOn(TelegramService.prototype, "sendMessage").mockResolvedValue(true);

    const outcome = await SubscriptionScheduler.runCheckDetailed(env, undefined, {
      now,
      suppressSummaryMessage: true,
    });

    expect(outcome.authOk).toBe(true);
    expect(outcome.authError).toBeUndefined();
    expect(addTasksSpy).toHaveBeenCalledTimes(2);
    expect(addTasksSpy).toHaveBeenCalledWith(
      [`magnet:?xt=urn:btih:${allowedEp2Hash}`],
      "cid_unlocked"
    );
    expect(addTasksSpy).toHaveBeenCalledWith(
      [`magnet:?xt=urn:btih:${lockedEp1Hash}`],
      "cid_locked"
    );

    const saved = await new SubscriptionService(env.CONFIG_KV).getAllSubscriptions();
    expect(saved.find((s) => s.id === "sub_unlocked")?.downloadedEpisodes).toEqual([2]);
    expect(saved.find((s) => s.id === "sub_locked")?.downloadedEpisodes).toEqual([1]);
  });

  it("reports structured auth errors from runCheckDetailed for missing/empty credentials and expired login (R5)", async () => {
    const tgSpy = vi.spyOn(TelegramService.prototype, "sendMessage").mockResolvedValue(true);

    // 1. Missing config
    const kvMissing = new MockKV();
    const envMissing = createEnv(kvMissing, null, [makeSub()]);
    const missingOutcome = await SubscriptionScheduler.runCheckDetailed(envMissing, undefined, {
      suppressSummaryMessage: true,
    });
    expect(missingOutcome.authOk).toBe(false);
    expect(missingOutcome.authError).toBe("115_NOT_AUTHENTICATED");
    expect(missingOutcome.authMessage).toBeTruthy();
    expect(missingOutcome.result.checked).toBe(0);

    // 2. Empty cookie string
    const kvEmptyCookie = new MockKV();
    const envEmptyCookie = createEnv(
      kvEmptyCookie,
      { cookie: "", updated_at: "2026-12-01T00:00:00.000Z" },
      [makeSub()]
    );
    const emptyCookieOutcome = await SubscriptionScheduler.runCheckDetailed(
      envEmptyCookie,
      undefined,
      { suppressSummaryMessage: true }
    );
    expect(emptyCookieOutcome.authOk).toBe(false);
    expect(emptyCookieOutcome.authError).toBe("115_NOT_AUTHENTICATED");
    expect(emptyCookieOutcome.result.checked).toBe(0);

    // 3. Expired cookie (getUserInfo returns null)
    const kvExpired = new MockKV();
    const envExpired = createEnv(
      kvExpired,
      { cookie: "UID=expired; CID=expired", updated_at: "2026-12-01T00:00:00.000Z" },
      [makeSub()]
    );
    vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue(null);
    const expiredOutcome = await SubscriptionScheduler.runCheckDetailed(envExpired, undefined, {
      suppressSummaryMessage: true,
    });
    expect(expiredOutcome.authOk).toBe(false);
    expect(expiredOutcome.authError).toBe("115_AUTH_EXPIRED");
    expect(expiredOutcome.authMessage).toBeTruthy();
    expect(expiredOutcome.result.checked).toBe(0);
    expect(tgSpy).toHaveBeenCalledTimes(3);
  });
});

describe("SubscriptionScheduler.runScheduled", () => {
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

  it("sends consolidated check summary only at daytime 12:00 Asia/Shanghai", async () => {
    const kv = new MockKV();
    const now = new Date("2026-12-25T04:00:00.000Z"); // Friday 12:00 Shanghai
    const sub = makeSub({
      id: "sub_day",
      animeName: "日间番",
      officialTitle: "日间番",
      airWeekday: 5,
    });
    const env = createEnv(kv, { cookie: "UID=1; CID=1", updated_at: "2026-12-01T00:00:00.000Z" }, [sub]);

    vi.spyOn(Date, "now").mockReturnValue(now.getTime());
    vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue({ user_name: "Tester" });
    vi.spyOn(U115Client.prototype, "addOfflineTasks").mockResolvedValue({ state: true });
    vi.spyOn(U115Client.prototype, "getOfflineTasks").mockResolvedValue([
      { info_hash: "1111111111111111111111111111111111111111", status: 2, percentDone: 100 },
    ]);
    vi.spyOn(U115Client.prototype, "organizeSeasonDir").mockResolvedValue({
      moved: 1,
      renamed: 1,
      sampleNames: ["日间番 S01E01.mkv"],
      officialTitle: "日间番",
      season: 1,
    });
    mockSearchAnimeResources.mockResolvedValue({
      releases: [makeRelease({ rawTitle: "[Sub] 日间番 - 01 [1080p].mkv", episodes: [1] })],
      sourceUsed: "蜜柑计划",
      sourceKey: "mikan",
    });
    const tgSpy = vi.spyOn(TelegramService.prototype, "sendMessage").mockResolvedValue(true);

    await SubscriptionScheduler.runScheduled(env, "0 */4 * * *", { now });

    expect(tgSpy).toHaveBeenCalledTimes(1);
    expect(tgSpy.mock.calls[0][1]).toContain("追更巡检完成");
    expect(tgSpy.mock.calls[0][2]).toEqual({ parse_mode: "HTML" });
  });

  it("merges check update into ONE daily digest on weekday 20:00 and stays silent on quiet days", async () => {
    const fridayEvening = new Date("2026-12-25T12:00:00.000Z"); // Friday 20:00 Shanghai

    // Case A: update present -> single daily digest (no separate check summary)
    const kvActive = new MockKV();
    const subActive = makeSub({
      id: "sub_daily",
      animeName: "晚间番",
      officialTitle: "晚间番",
      airWeekday: 3,
    });
    const envActive = createEnv(
      kvActive,
      { cookie: "UID=1; CID=1", updated_at: "2026-12-01T00:00:00.000Z" },
      [subActive]
    );
    vi.spyOn(Date, "now").mockReturnValue(fridayEvening.getTime());
    vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue({ user_name: "Tester" });
    vi.spyOn(U115Client.prototype, "addOfflineTasks").mockResolvedValue({ state: true });
    vi.spyOn(U115Client.prototype, "getOfflineTasks").mockResolvedValue([
      { info_hash: "1111111111111111111111111111111111111111", status: 2, percentDone: 100 },
    ]);
    vi.spyOn(U115Client.prototype, "organizeSeasonDir").mockResolvedValue({
      moved: 1,
      renamed: 1,
      sampleNames: ["晚间番 S01E01.mkv"],
      officialTitle: "晚间番",
      season: 1,
    });
    mockSearchAnimeResources.mockResolvedValue({
      releases: [makeRelease({ rawTitle: "[Sub] 晚间番 - 01 [1080p].mkv", episodes: [1] })],
      sourceUsed: "蜜柑计划",
      sourceKey: "mikan",
    });
    const tgSpy = vi.spyOn(TelegramService.prototype, "sendMessage").mockResolvedValue(true);

    await SubscriptionScheduler.runScheduled(envActive, "0 */4 * * *", { now: fridayEvening });

    expect(tgSpy).toHaveBeenCalledTimes(1);
    expect(tgSpy.mock.calls[0][1]).toContain("追更日报");
    expect(tgSpy.mock.calls[0][1]).toContain("晚间番");
    expect(tgSpy.mock.calls[0][1]).not.toContain("追更巡检完成");
    expect(tgSpy.mock.calls[0][2]).toEqual({ parse_mode: "HTML" });
    expect((await new SubscriptionService(envActive.CONFIG_KV).getDigestState()).lastDailyDate).toBe(
      "2026-12-25"
    );

    // Case B: completely quiet Friday evening -> 0 messages sent
    tgSpy.mockClear();
    const kvQuiet = new MockKV();
    const subQuiet = makeSub({
      id: "sub_quiet",
      animeName: "安静番",
      officialTitle: "安静番",
      airWeekday: 3, // Wednesday, not Saturday
    });
    const envQuiet = createEnv(
      kvQuiet,
      { cookie: "UID=1; CID=1", updated_at: "2026-12-01T00:00:00.000Z" },
      [subQuiet]
    );
    mockSearchAnimeResources.mockResolvedValue({ releases: [], sourceUsed: "蜜柑计划", sourceKey: "mikan" });

    await SubscriptionScheduler.runScheduled(envQuiet, "0 */4 * * *", { now: fridayEvening });
    expect(tgSpy).not.toHaveBeenCalled();
    expect((await new SubscriptionService(envQuiet.CONFIG_KV).getDigestState()).lastDailyDate).toBe(
      "2026-12-25"
    );
  });

  it("sends full weekly digest on Sunday 20:00 Asia/Shanghai and deduplicates reruns via lastWeeklyKey", async () => {
    const sundayEvening = new Date("2026-12-27T12:00:00.000Z"); // Sunday 20:00 Shanghai
    const kv = new MockKV();
    const sub = makeSub({
      id: "sub_weekly",
      animeName: "周报番",
      officialTitle: "周报番",
      subjectId: 12345,
      airWeekday: 7,
      downloadedEpisodes: [1, 2],
    });
    const env = createEnv(kv, { cookie: "UID=1; CID=1", updated_at: "2026-12-01T00:00:00.000Z" }, [sub]);

    vi.spyOn(Date, "now").mockReturnValue(sundayEvening.getTime());
    vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue({ user_name: "Tester" });
    vi.spyOn(BangumiService, "getEpisodes").mockResolvedValue([]);
    mockSearchAnimeResources.mockResolvedValue({ releases: [], sourceUsed: "蜜柑计划", sourceKey: "mikan" });
    const tgSpy = vi.spyOn(TelegramService.prototype, "sendMessage").mockResolvedValue(true);

    await SubscriptionScheduler.runScheduled(env, "0 */4 * * *", { now: sundayEvening });
    expect(tgSpy).toHaveBeenCalledTimes(1);
    expect(tgSpy.mock.calls[0][1]).toContain("追更周报");
    expect(tgSpy.mock.calls[0][1]).toContain("周报番");
    expect(tgSpy.mock.calls[0][2]).toEqual({ parse_mode: "HTML" });

    const state = await new SubscriptionService(env.CONFIG_KV).getDigestState();
    expect(state.lastWeeklyKey).toBe("2026-W52");
    expect(state.lastDailyDate).toBe("2026-12-27");

    // Rerun on same Sunday 20:00 -> no duplicate digest
    tgSpy.mockClear();
    await SubscriptionScheduler.runScheduled(env, "0 */4 * * *", { now: sundayEvening });
    expect(tgSpy).not.toHaveBeenCalled();
  });

  it("does not send weekly/daily digest when 115 cookie is missing", async () => {
    const sundayEvening = new Date("2026-12-27T12:00:00.000Z");
    const kv = new MockKV();
    const env = createEnv(kv, null, [makeSub()]);
    const tgSpy = vi.spyOn(TelegramService.prototype, "sendMessage").mockResolvedValue(true);

    await SubscriptionScheduler.runScheduled(env, "0 */4 * * *", { now: sundayEvening });
    expect(tgSpy).toHaveBeenCalledTimes(1);
    expect(tgSpy.mock.calls[0][1]).toContain("尚未登录 115 网盘");
    expect(tgSpy.mock.calls[0][2]).toEqual({ parse_mode: "HTML" });
  });
});

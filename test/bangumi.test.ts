import { describe, expect, it } from "vitest";
import { BangumiService } from "../src/services/bangumi";

describe("Bangumi Metadata Service", () => {
  it("should detect season numbers from title strings using regex heuristics", async () => {
    const s2Title = "葬送的芙莉莲 第二季";
    const s2Res = await BangumiService.resolveSeasonNumber(999001, "葬送のフリーレン 第2期", s2Title);
    expect(s2Res).toBe(2);

    const s3Title = "Re:从零开始的异世界生活 3rd Season";
    const s3Res = await BangumiService.resolveSeasonNumber(999002, "Re:ゼロから始める異世界生活 3rd season", s3Title);
    expect(s3Res).toBe(3);

    const s4Title = "进击的巨人 The Final Season Part 2";
    const s4Res = await BangumiService.resolveSeasonNumber(999003, "進撃の巨人 The Final Season Part 2", s4Title);
    expect(s4Res).toBe(4);
  });

  it("should resolve season info with isMultiSeason flag correctly", async () => {
    // Mock fetch relations
    const originalFetch = global.fetch;
    global.fetch = async (url: any) => {
      if (String(url).includes("/subjects/999001/subjects")) {
        return {
          ok: true,
          json: async () => [{ id: 999000, type: 2, relation: "前传", name: "葬送のフリーレン 第1期", name_cn: "葬送的芙莉莲" }],
        } as any;
      }
      return { ok: true, json: async () => [] } as any;
    };

    try {
      const s2Info = await BangumiService.resolveSeasonInfo(999001, "葬送のフリーレン 第2期", "葬送的芙莉莲 第二季");
      expect(s2Info.season).toBe(2);
      expect(s2Info.isMultiSeason).toBe(true);

      const s1Standalone = await BangumiService.resolveSeasonInfo(999099, "千と千尋の神隠し", "千与千寻");
      expect(s1Standalone.season).toBe(1);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it("should return null for empty search keyword", async () => {
    const res = await BangumiService.matchAnime("");
    expect(res).toBeNull();
  });

  it("should use neutral User-Agent and avoid redundant relation fetches and 主线故事 traversal", async () => {
    const originalFetch = global.fetch;
    const fetchedUrls: string[] = [];
    const seenUserAgents: string[] = [];

    global.fetch = async (url: any, init?: RequestInit) => {
      const urlStr = String(url);
      fetchedUrls.push(urlStr);
      const headers = (init?.headers || {}) as Record<string, string>;
      if (headers["User-Agent"]) {
        seenUserAgents.push(headers["User-Agent"]);
      }

      if (urlStr.includes("/subjects/1002/subjects")) {
        return {
          ok: true,
          json: async () => [
            { id: 1001, type: 2, relation: "前传", name: "Test S1", name_cn: "测试番剧" },
          ],
        } as any;
      }
      if (urlStr.includes("/subjects/1001/subjects")) {
        return {
          ok: true,
          json: async () => [],
        } as any;
      }
      if (urlStr.includes("/subjects/2001/subjects")) {
        // Spin-off / OVA pointing to main TV series via 主线故事 (must NOT increment season)
        return {
          ok: true,
          json: async () => [
            { id: 1001, type: 2, relation: "主线故事", name: "Main Series", name_cn: "正篇" },
          ],
        } as any;
      }
      return { ok: true, json: async () => [] } as any;
    };

    try {
      const info = await BangumiService.resolveSeasonInfo(1002, "Test After Story", "测试番剧 续篇");
      expect(info.season).toBe(2);
      expect(info.isMultiSeason).toBe(true);
      // 1002 must only be fetched ONCE (not twice between resolveSeasonInfo and resolveSeasonNumber)
      expect(fetchedUrls.filter((u) => u.includes("/subjects/1002/subjects"))).toHaveLength(1);
      expect(fetchedUrls.filter((u) => u.includes("/subjects/1001/subjects"))).toHaveLength(1);

      expect(seenUserAgents.length).toBeGreaterThan(0);
      for (const ua of seenUserAgents) {
        expect(ua).toBe("115-anime-telegram-bot/1.5");
      }

      const spinoffSeason = await BangumiService.resolveSeasonNumber(2001, "Spin-off OVA", "番外篇");
      expect(spinoffSeason).toBe(1);

      const spinoffInfo = await BangumiService.resolveSeasonInfo(2001, "Spin-off OVA", "番外篇");
      expect(spinoffInfo.season).toBe(1);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it("should compute weekday (1=Mon..7=Sun) from airDate and reject invalid dates", () => {
    expect(BangumiService.computeWeekdayFromDate("2026-12-21")).toBe(1); // Monday
    expect(BangumiService.computeWeekdayFromDate("2026-12-25")).toBe(5); // Friday
    expect(BangumiService.computeWeekdayFromDate("2026-12-26")).toBe(6); // Saturday
    expect(BangumiService.computeWeekdayFromDate("2026-12-27")).toBe(7); // Sunday
    expect(BangumiService.computeWeekdayFromDate("2026-02-30")).toBeUndefined();
    expect(BangumiService.computeWeekdayFromDate("invalid")).toBeUndefined();
    expect(BangumiService.computeWeekdayFromDate("")).toBeUndefined();
    expect(BangumiService.computeWeekdayFromDate(undefined)).toBeUndefined();
  });

  it("should search anime candidates, rank exact matches first, and cap relation lookups at 3", async () => {
    const originalFetch = global.fetch;
    const relationCalls: string[] = [];

    global.fetch = async (url: any) => {
      const urlStr = String(url);
      if (urlStr.includes("/v0/search/subjects")) {
        return {
          ok: true,
          json: async () => ({
            data: [
              { id: 10, name: "Foo Other", name_cn: "芙莉莲 剧场版", date: "2026-01-01", eps: 1 },
              {
                id: 20,
                name: "Sousou no Frieren",
                name_cn: "葬送的芙莉莲",
                date: "2023-09-29",
                eps: 28,
                rating: { score: 8.8 },
                platform: "TV",
              },
              {
                id: 30,
                name: "Sousou no Frieren 2nd Season",
                name_cn: "葬送的芙莉莲 第二季",
                date: "2026-01-16",
                eps: 12,
              },
              { id: 40, name: "Foo Spin 1", name_cn: "芙莉莲 外传1", date: "2024-01-01" },
              { id: 50, name: "Foo Spin 2", name_cn: "芙莉莲 外传2", date: "2024-02-01" },
            ],
          }),
        } as any;
      }
      if (urlStr.includes("/subjects/") && urlStr.endsWith("/subjects")) {
        relationCalls.push(urlStr);
        return { ok: true, json: async () => [] } as any;
      }
      return { ok: false, status: 404, json: async () => ({}) } as any;
    };

    try {
      expect(await BangumiService.searchAnimeCandidates("   ")).toEqual([]);

      const candidates = await BangumiService.searchAnimeCandidates("葬送的芙莉莲", undefined, 5);
      expect(candidates).toHaveLength(5);
      // Exact match (id=20) must be ranked first
      expect(candidates[0].subjectId).toBe(20);
      expect(candidates[0].officialTitle).toBe("葬送的芙莉莲");
      expect(candidates[0].year).toBe("2023");
      expect(candidates[0].totalEps).toBe(28);
      expect(candidates[0].score).toBe(8.8);
      expect(candidates[0].platform).toBe("TV");

      // Explicit season title (id=30) skips relation lookup and gets season=2
      const s2 = candidates.find((c) => c.subjectId === 30);
      expect(s2?.season).toBe(2);
      expect(s2?.isMultiSeason).toBe(true);

      // Only the first 3 candidates without explicit title season trigger relation lookup (ids 20, 10, 40; id 50 skipped)
      expect(relationCalls).toHaveLength(3);
      expect(relationCalls.some((u) => u.includes("/subjects/50/subjects"))).toBe(false);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it("should fetch, filter, sort, and KV-cache episodes and fall back to [] on errors", async () => {
    const originalFetch = global.fetch;
    const store = new Map<string, string>();
    const putCalls: Array<{ key: string; options?: any }> = [];
    const mockKv = {
      get: async (key: string, type?: string) => {
        const val = store.get(key);
        if (!val) return null;
        return type === "json" ? JSON.parse(val) : val;
      },
      put: async (key: string, value: string, options?: any) => {
        store.set(key, value);
        putCalls.push({ key, options });
      },
    } as unknown as KVNamespace;

    let fetchCount = 0;
    global.fetch = async (url: any, init?: RequestInit) => {
      fetchCount++;
      expect(String(url)).toContain("subject_id=400602&type=0&limit=100");
      expect((init?.headers as Record<string, string>)["User-Agent"]).toBe(
        "115-anime-telegram-bot/1.5"
      );
      return {
        ok: true,
        json: async () => ({
          data: [
            { id: 2, type: 0, sort: 2, ep: 2, name: "Ep2", name_cn: "第2话", airdate: "2026-01-23" },
            { id: 9, type: 1, sort: 1, ep: 1, name: "SP", name_cn: "特别篇", airdate: "2026-01-17" },
            { id: 1, type: 0, sort: 1, ep: 1, name: "Ep1", name_cn: "第1话", airdate: "2026-01-16" },
          ],
        }),
      } as any;
    };

    try {
      expect(await BangumiService.getEpisodes(0, mockKv)).toEqual([]);

      const eps = await BangumiService.getEpisodes(400602, mockKv);
      expect(eps).toHaveLength(2);
      expect(eps.map((e) => e.sort)).toEqual([1, 2]);
      expect(eps[0].nameCn).toBe("第1话");
      expect(putCalls).toHaveLength(1);
      expect(putCalls[0].key).toBe("bgm_eps:400602");
      expect(putCalls[0].options?.expirationTtl).toBe(86400);

      // Second call reads from KV cache
      const cached = await BangumiService.getEpisodes(400602, mockKv);
      expect(cached).toEqual(eps);
      expect(fetchCount).toBe(1);

      // Error fallback
      global.fetch = async () => ({ ok: false, status: 500 }) as any;
      expect(await BangumiService.getEpisodes(999999, mockKv)).toEqual([]);

      global.fetch = async () => {
        throw new Error("network down");
      };
      expect(await BangumiService.getEpisodes(888888)).toEqual([]);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it("should compute aired episodes using Asia/Shanghai (UTC+8) boundary and return nextEpisode", () => {
    const episodes = [
      { id: 1, type: 0, sort: 1, ep: 1, name: "E1", nameCn: "第1话", airdate: "2026-12-25" },
      { id: 2, type: 0, sort: 2, ep: 2, name: "E2", nameCn: "第2话", airdate: "2026-12-26" },
      { id: 3, type: 0, sort: 3, ep: 3, name: "E3", nameCn: "第3话", airdate: "2027-01-02" },
      { id: 4, type: 0, sort: 4, ep: 0, name: "E4", nameCn: "第4话", airdate: "2026-12-26" }, // fallback to sort=4
      { id: 5, type: 1, sort: 5, ep: 5, name: "SP", nameCn: "SP", airdate: "2026-12-20" }, // ignored non-main
      { id: 6, type: 0, sort: 6, ep: 6, name: "TBD", nameCn: "待定", airdate: "" }, // ignored invalid date
      { id: 7, type: 0, sort: 7, ep: 7, name: "E7", nameCn: "第7话", airdate: "2027-01-02" },
    ];

    // 2026-12-25 15:59 UTC == 2026-12-25 23:59 Asia/Shanghai
    const beforeMidnight = BangumiService.computeAiredEpisodes(
      episodes,
      new Date("2026-12-25T15:59:59Z")
    );
    expect(beforeMidnight.airedNumbers).toEqual([1]);
    expect(beforeMidnight.latestAired).toBe(1);
    expect(beforeMidnight.nextEpisode?.id).toBe(2);

    // 2026-12-25 16:00 UTC == 2026-12-26 00:00 Asia/Shanghai
    const afterMidnight = BangumiService.computeAiredEpisodes(
      episodes,
      new Date("2026-12-25T16:00:00Z")
    );
    expect(afterMidnight.airedNumbers).toEqual([1, 2, 4]);
    expect(afterMidnight.latestAired).toBe(4);
    expect(afterMidnight.nextEpisode?.id).toBe(3);

    // All aired
    const allAired = BangumiService.computeAiredEpisodes(
      episodes,
      new Date("2027-02-01T00:00:00Z")
    );
    expect(allAired.airedNumbers).toEqual([1, 2, 3, 4, 7]);
    expect(allAired.latestAired).toBe(7);
    expect(allAired.nextEpisode).toBeUndefined();
  });
});

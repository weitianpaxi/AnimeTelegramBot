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
});

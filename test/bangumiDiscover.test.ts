import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { API_ENDPOINTS, KV_KEYS } from "../src/config/constants";
import { BangumiService } from "../src/services/bangumi";

function createMockKv() {
  const store = new Map<string, string>();
  const kv = {
    get: vi.fn(async (key: string, type?: string) => {
      const val = store.get(key);
      if (val === undefined) return null;
      return type === "json" ? JSON.parse(val) : val;
    }),
    put: vi.fn(async (key: string, value: string, _options?: KVNamespacePutOptions) => {
      store.set(key, value);
    }),
  } as unknown as KVNamespace;

  return { kv, store };
}

describe("BangumiService discovery, calendar, and detail", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe("getAiringCalendar", () => {
    it("parses Bangumi /calendar payload, sorts weekdays 1..7, caches for 6h, and hits cache", async () => {
      const { kv } = createMockKv();
      const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
        expect(String(url)).toBe(API_ENDPOINTS.BANGUMI_CALENDAR);
        return {
          ok: true,
          json: async () => [
            {
              weekday: { id: 7, cn: "星期日" },
              items: [
                {
                  id: 1002,
                  name: "Sunday Anime",
                  name_cn: "",
                  air_date: "2026-10-04",
                  rating: { score: 7.4, rank: 888 },
                  collection: { doing: 3210 },
                  summary: "Sunday summary",
                },
                { id: "bad-id", name: "Ignored" },
              ],
            },
            {
              weekday: { id: 9, cn: "无效" },
              items: [],
            },
            {
              weekday: { id: 1, cn: "星期一" },
              items: [
                {
                  id: 1001,
                  name: "Monday Anime",
                  name_cn: "周一新番",
                  air_date: "2026-10-05",
                  rank: 42,
                  rating: { score: 8.5, rank: 99 },
                  collection: { doing: 12000 },
                  summary: "Monday summary",
                },
              ],
            },
          ],
        } as Response;
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const days = await BangumiService.getAiringCalendar(kv);
      expect(days).toHaveLength(2);
      expect(days.map((d) => d.weekday)).toEqual([1, 7]);
      expect(days.map((d) => d.weekdayLabel)).toEqual(["周一", "周日"]);

      expect(days[0].items).toEqual([
        {
          subjectId: 1001,
          name: "Monday Anime",
          nameCn: "周一新番",
          officialTitle: "周一新番",
          airDate: "2026-10-05",
          airWeekday: 1,
          score: 8.5,
          rank: 42,
          doingCount: 12000,
          summary: "Monday summary",
        },
      ]);
      expect(days[1].items).toEqual([
        {
          subjectId: 1002,
          name: "Sunday Anime",
          nameCn: "",
          officialTitle: "Sunday Anime",
          airDate: "2026-10-04",
          airWeekday: 7,
          score: 7.4,
          rank: 888,
          doingCount: 3210,
          summary: "Sunday summary",
        },
      ]);

      expect(kv.put).toHaveBeenCalledTimes(1);
      expect(kv.put).toHaveBeenCalledWith(
        KV_KEYS.BGM_CALENDAR_CACHE,
        JSON.stringify(days),
        { expirationTtl: 21600 }
      );

      // Second call hits KV cache without invoking fetch again
      const cached = await BangumiService.getAiringCalendar(kv);
      expect(cached).toEqual(days);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("handles HTTP errors gracefully and returns [] without caching", async () => {
      const { kv } = createMockKv();
      global.fetch = vi.fn(async () => ({
        ok: false,
        status: 503,
        statusText: "Service Unavailable",
      })) as unknown as typeof fetch;

      const result = await BangumiService.getAiringCalendar(kv);
      expect(result).toEqual([]);
      expect(kv.put).not.toHaveBeenCalled();
    });
  });

  describe("discoverAnime", () => {
    it("sends exact POST URL with clamped limit/offset and structured JSON body, and maps fields cleanly", async () => {
      const capturedRequests: Array<{ url: string; init?: RequestInit }> = [];
      const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = String(url);
        capturedRequests.push({ url: urlStr, init });

        if (urlStr.startsWith(API_ENDPOINTS.BANGUMI_SEARCH)) {
          return {
            ok: true,
            json: async () => ({
              data: [
                {
                  id: 5001,
                  name: "Sousou no Frieren 2nd Season",
                  name_cn: "葬送的芙莉莲 第二季",
                  date: "2026-01-16",
                  eps: 12,
                  platform: "TV",
                  summary: "Continuing journey",
                  rating: { score: 8.9, rank: 15 },
                  tags: [
                    { name: "奇幻", count: 500 },
                    { name: "冒险", count: 300 },
                    "奇幻",
                  ],
                  meta_tags: ["TV", " 冒险 ", "漫画改"],
                },
                {
                  id: 5002,
                  name: "Sequel Without Number",
                  name_cn: "无数字续作",
                  date: "2026-04-01",
                  total_episodes: 13,
                  rank: 120,
                  rating: { score: 7.9 },
                  summary: "Second season via prequel relation",
                  tags: [{ name: "科幻", count: 200 }],
                  meta_tags: ["原创"],
                },
              ],
            }),
          } as Response;
        }

        if (urlStr === `${API_ENDPOINTS.BANGUMI_SUBJECTS}/5002/subjects`) {
          return {
            ok: true,
            json: async () => [
              { id: 4002, type: 2, relation: "前传", name: "Original S1", name_cn: "第一季" },
            ],
          } as Response;
        }

        if (urlStr === `${API_ENDPOINTS.BANGUMI_SUBJECTS}/4002/subjects`) {
          return { ok: true, json: async () => [] } as Response;
        }

        return { ok: false, status: 404, statusText: "Not Found" } as Response;
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const items = await BangumiService.discoverAnime({
        keyword: "  芙莉莲  ",
        tags: ["奇幻", "  ", "冒险"],
        airDateFrom: "2026-01-01",
        airDateTo: "2026-06-30",
        minScore: 7.5,
        maxScore: 9.5,
        sort: "heat",
        limit: 99,
        offset: -5,
        nsfw: false,
      });

      expect(capturedRequests[0].url).toBe(`${API_ENDPOINTS.BANGUMI_SEARCH}?limit=20&offset=0`);
      expect(capturedRequests[0].init?.method).toBe("POST");
      expect(JSON.parse(String(capturedRequests[0].init?.body))).toEqual({
        keyword: "芙莉莲",
        sort: "heat",
        filter: {
          type: [2],
          tag: ["奇幻", "冒险"],
          air_date: [">=2026-01-01", "<=2026-06-30"],
          rating: [">=7.5", "<=9.5"],
          nsfw: false,
        },
      });

      expect(items).toHaveLength(2);
      expect(items[0]).toEqual({
        subjectId: 5001,
        name: "Sousou no Frieren 2nd Season",
        nameCn: "葬送的芙莉莲 第二季",
        officialTitle: "葬送的芙莉莲 第二季",
        season: 2,
        isMultiSeason: true,
        airDate: "2026-01-16",
        year: "2026",
        totalEps: 12,
        score: 8.9,
        platform: "TV",
        summary: "Continuing journey",
        rank: 15,
        tags: ["奇幻", "冒险", "TV", "漫画改"],
      });
      expect(items[1]).toEqual({
        subjectId: 5002,
        name: "Sequel Without Number",
        nameCn: "无数字续作",
        officialTitle: "无数字续作",
        season: 2,
        isMultiSeason: true,
        airDate: "2026-04-01",
        year: "2026",
        totalEps: 13,
        score: 7.9,
        platform: undefined,
        summary: "Second season via prequel relation",
        rank: 120,
        tags: ["科幻", "原创"],
      });

      // Verify lower bound clamp (limit < 1 -> 1) and default sort="score"
      const secondCallIdx = capturedRequests.length;
      await BangumiService.discoverAnime({ limit: 0, offset: 4 });
      expect(capturedRequests[secondCallIdx].url).toBe(
        `${API_ENDPOINTS.BANGUMI_SEARCH}?limit=1&offset=4`
      );
      expect(JSON.parse(String(capturedRequests[secondCallIdx].init?.body))).toEqual({
        keyword: "",
        sort: "score",
        filter: { type: [2] },
      });
    });

    it("caps relation lookups at 3 unlabelled subjects and returns [] on HTTP failure", async () => {
      const relationUrls: string[] = [];
      global.fetch = vi.fn(async (url: RequestInfo | URL) => {
        const urlStr = String(url);
        if (urlStr.startsWith(API_ENDPOINTS.BANGUMI_SEARCH)) {
          return {
            ok: true,
            json: async () => ({
              data: [1, 2, 3, 4].map((n) => ({
                id: 7000 + n,
                name: `Show ${n}`,
                name_cn: `动画${n}`,
              })),
            }),
          } as Response;
        }
        if (urlStr.endsWith("/subjects")) {
          relationUrls.push(urlStr);
          return { ok: true, json: async () => [] } as Response;
        }
        return { ok: false, status: 500, statusText: "Error" } as Response;
      }) as unknown as typeof fetch;

      const items = await BangumiService.discoverAnime({});
      expect(items).toHaveLength(4);
      expect(relationUrls).toHaveLength(3);
      expect(relationUrls.some((u) => u.includes("/7004/subjects"))).toBe(false);

      global.fetch = vi.fn(async () => ({
        ok: false,
        status: 502,
        statusText: "Bad Gateway",
      })) as unknown as typeof fetch;
      expect(await BangumiService.discoverAnime({ keyword: "fail" })).toEqual([]);
    });
  });

  describe("getSubjectDetail", () => {
    it("rejects subjectId <= 0 without calling fetch", async () => {
      const fetchMock = vi.fn();
      global.fetch = fetchMock as unknown as typeof fetch;

      expect(await BangumiService.getSubjectDetail(0)).toBeNull();
      expect(await BangumiService.getSubjectDetail(-10)).toBeNull();
      expect(await BangumiService.getSubjectDetail(Number.NaN)).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("fetches detail, filters relations to type===2, resolves season via prequel graph, caches 24h, and hits cache", async () => {
      const { kv } = createMockKv();
      const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
        const urlStr = String(url);
        if (urlStr === `${API_ENDPOINTS.BANGUMI_SUBJECTS}/6002`) {
          return {
            ok: true,
            json: async () => ({
              id: 6002,
              name: "Example After Story",
              name_cn: "示例动画 续章",
              date: "2026-07-03",
              eps: 12,
              platform: "TV",
              summary: "Detail summary",
              rating: { score: 8.6, rank: 77 },
              tags: [
                { name: "剧情", count: 120 },
                { name: "奇幻", count: 450 },
                { name: "   ", count: 999 },
              ],
              meta_tags: ["TV", " 轻改 "],
              collection: {
                wish: 1000,
                collect: 2000,
                doing: 3000,
                on_hold: 150,
                dropped: 80,
              },
            }),
          } as Response;
        }
        if (urlStr === `${API_ENDPOINTS.BANGUMI_SUBJECTS}/6002/subjects`) {
          return {
            ok: true,
            json: async () => [
              { id: 6001, type: 2, relation: "前传", name: "Example S1", name_cn: "示例动画" },
              { id: 9001, type: 1, relation: "书籍", name: "Manga", name_cn: "原作漫画" },
              { id: 6003, type: 2, relation: "番外篇", name: "OVA", name_cn: "示例OVA" },
            ],
          } as Response;
        }
        if (urlStr === `${API_ENDPOINTS.BANGUMI_SUBJECTS}/6001/subjects`) {
          return { ok: true, json: async () => [] } as Response;
        }
        return { ok: false, status: 404, statusText: "Not Found" } as Response;
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const detail = await BangumiService.getSubjectDetail(6002, kv);
      expect(detail).toEqual({
        subjectId: 6002,
        name: "Example After Story",
        nameCn: "示例动画 续章",
        officialTitle: "示例动画 续章",
        season: 2,
        isMultiSeason: true,
        airDate: "2026-07-03",
        year: "2026",
        totalEps: 12,
        platform: "TV",
        summary: "Detail summary",
        score: 8.6,
        rank: 77,
        tags: [
          { name: "奇幻", count: 450 },
          { name: "剧情", count: 120 },
        ],
        metaTags: ["TV", "轻改"],
        collection: {
          wish: 1000,
          collect: 2000,
          doing: 3000,
          onHold: 150,
          dropped: 80,
        },
        relations: [
          { subjectId: 6001, relation: "前传", name: "Example S1", nameCn: "示例动画" },
          { subjectId: 6003, relation: "番外篇", name: "OVA", nameCn: "示例OVA" },
        ],
      });

      expect(kv.put).toHaveBeenCalledTimes(1);
      expect(kv.put).toHaveBeenCalledWith(
        `${KV_KEYS.BGM_SUBJECT_PREFIX}6002`,
        JSON.stringify(detail),
        { expirationTtl: 86400 }
      );

      const callsAfterFirst = fetchMock.mock.calls.length;
      const cached = await BangumiService.getSubjectDetail(6002, kv);
      expect(cached).toEqual(detail);
      expect(fetchMock).toHaveBeenCalledTimes(callsAfterFirst);
    });

    it("returns null on HTTP error without caching", async () => {
      const { kv } = createMockKv();
      global.fetch = vi.fn(async () => ({
        ok: false,
        status: 404,
        statusText: "Not Found",
      })) as unknown as typeof fetch;

      expect(await BangumiService.getSubjectDetail(99999, kv)).toBeNull();
      expect(kv.put).not.toHaveBeenCalled();
    });

    it("reuses preloaded relations in resolveSeasonInfo so unnumbered titles fetch /subjects/{id}/subjects exactly once (A4)", async () => {
      const { kv } = createMockKv();
      const relationFetchCounts = new Map<string, number>();

      global.fetch = vi.fn(async (url: RequestInfo | URL) => {
        const urlStr = String(url);
        if (urlStr.endsWith("/subjects")) {
          relationFetchCounts.set(urlStr, (relationFetchCounts.get(urlStr) || 0) + 1);
        }

        // Case 1: unnumbered standalone title with no prequels
        if (urlStr === `${API_ENDPOINTS.BANGUMI_SUBJECTS}/7201`) {
          return {
            ok: true,
            json: async () => ({
              id: 7201,
              name: "Original Test Anime",
              name_cn: "原创测试番",
              date: "2026-04-05",
              eps: 12,
              platform: "TV",
              summary: "Standalone original anime",
              rating: { score: 8.1, rank: 210 },
              tags: [{ name: "原创", count: 300 }],
              meta_tags: ["TV"],
            }),
          } as Response;
        }
        if (urlStr === `${API_ENDPOINTS.BANGUMI_SUBJECTS}/7201/subjects`) {
          return { ok: true, json: async () => [] } as Response;
        }

        // Case 2: unnumbered sequel title with 1 prequel (7201)
        if (urlStr === `${API_ENDPOINTS.BANGUMI_SUBJECTS}/7202`) {
          return {
            ok: true,
            json: async () => ({
              id: 7202,
              name: "Original Test Anime: Next Chapter",
              name_cn: "原创测试番 续篇",
              date: "2027-04-05",
              eps: 12,
              platform: "TV",
              summary: "Unnumbered sequel resolved via prequel relation",
              rating: { score: 8.4, rank: 150 },
              tags: [{ name: "原创", count: 400 }],
              meta_tags: ["TV"],
            }),
          } as Response;
        }
        if (urlStr === `${API_ENDPOINTS.BANGUMI_SUBJECTS}/7202/subjects`) {
          return {
            ok: true,
            json: async () => [
              {
                id: 7201,
                type: 2,
                relation: "前传",
                name: "Original Test Anime",
                name_cn: "原创测试番",
              },
            ],
          } as Response;
        }

        return { ok: false, status: 404, statusText: "Not Found" } as Response;
      }) as unknown as typeof fetch;

      const standalone = await BangumiService.getSubjectDetail(7201, kv);
      expect(standalone?.season).toBe(1);
      expect(standalone?.isMultiSeason).toBe(false);
      expect(relationFetchCounts.get(`${API_ENDPOINTS.BANGUMI_SUBJECTS}/7201/subjects`)).toBe(1);

      relationFetchCounts.clear();
      const sequel = await BangumiService.getSubjectDetail(7202, kv);
      expect(sequel?.season).toBe(2);
      expect(sequel?.isMultiSeason).toBe(true);
      expect(relationFetchCounts.get(`${API_ENDPOINTS.BANGUMI_SUBJECTS}/7202/subjects`)).toBe(1);
      expect(relationFetchCounts.get(`${API_ENDPOINTS.BANGUMI_SUBJECTS}/7201/subjects`)).toBe(1);
    });
  });
});

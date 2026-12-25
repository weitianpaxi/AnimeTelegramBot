import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BangumiService } from "../src/services/bangumi";
import {
  addDaysToDateStr,
  diagnoseSubscriptions,
  formatWeekdayLabel,
  getShanghaiDateParts,
  renderCheckRunSummary,
  renderDailyDigest,
  renderManualSummary,
  renderWeeklyDigest,
} from "../src/services/subscriptionDigest";
import { U115Client } from "../src/services/u115";
import { AnimeSubscription, BangumiEpisodeInfo } from "../src/types";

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

function makeSub(overrides: Partial<AnimeSubscription> = {}): AnimeSubscription {
  return {
    id: "sub_1",
    animeName: "芙莉莲",
    officialTitle: "葬送的芙莉莲",
    season: 1,
    targetCid: "100",
    targetPath: "/动漫/葬送的芙莉莲/Season 1/",
    downloadedEpisodes: [1, 2],
    totalEps: 12,
    source: "auto",
    status: "active",
    createdAt: "2026-12-01T00:00:00.000Z",
    lastCheckedAt: "2026-12-25T08:00:00.000Z",
    ...overrides,
  };
}

describe("Shanghai Date Helpers", () => {
  it("computes Asia/Shanghai date parts, ISO week key, and rolling window boundaries", () => {
    // 2026-12-25T16:30:00Z == 2026-12-26 00:30:00+08:00 (Saturday)
    const parts = getShanghaiDateParts(new Date("2026-12-25T16:30:00.000Z"));
    expect(parts.dateStr).toBe("2026-12-26");
    expect(parts.year).toBe(2026);
    expect(parts.month).toBe(12);
    expect(parts.day).toBe(26);
    expect(parts.hour).toBe(0);
    expect(parts.weekday).toBe(6);
    expect(parts.weekKey).toBe("2026-W52");
    expect(parts.dayStartIso).toBe("2026-12-25T16:00:00.000Z");
    expect(parts.weekStartIso).toBe("2026-12-19T16:00:00.000Z");

    // Sunday 2026-12-27 20:00:00+08:00 -> week starts Monday 2026-12-21 00:00:00+08:00
    const sunParts = getShanghaiDateParts(new Date("2026-12-27T12:00:00.000Z"));
    expect(sunParts.dateStr).toBe("2026-12-27");
    expect(sunParts.weekday).toBe(7);
    expect(sunParts.hour).toBe(20);
    expect(sunParts.weekKey).toBe("2026-W52");
    expect(sunParts.weekStartIso).toBe("2026-12-20T16:00:00.000Z");
  });

  it("handles addDaysToDateStr and formatWeekdayLabel", () => {
    expect(addDaysToDateStr("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysToDateStr("2026-01-01", -1)).toBe("2025-12-31");
    expect(addDaysToDateStr("2026-12-27", -6)).toBe("2026-12-21");
    expect(formatWeekdayLabel(1)).toBe("周一");
    expect(formatWeekdayLabel(7)).toBe("周日");
    expect(formatWeekdayLabel(undefined)).toBe("待定");
    expect(formatWeekdayLabel(9)).toBe("待定");
  });
});

describe("diagnoseSubscriptions", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("detects missing episodes from Bangumi aired list and excludes active pending items", async () => {
    const kv = new MockKVNamespace() as unknown as KVNamespace;
    const now = new Date("2026-12-25T12:00:00.000Z"); // 20:00+08:00 Friday
    const eps: BangumiEpisodeInfo[] = [
      { id: 1, type: 0, sort: 1, ep: 1, name: "", nameCn: "", airdate: "2026-12-04" },
      { id: 2, type: 0, sort: 2, ep: 2, name: "", nameCn: "", airdate: "2026-12-11" },
      { id: 3, type: 0, sort: 3, ep: 3, name: "", nameCn: "", airdate: "2026-12-18" },
      { id: 4, type: 0, sort: 4, ep: 4, name: "", nameCn: "", airdate: "2026-12-25" },
      { id: 5, type: 0, sort: 5, ep: 5, name: "", nameCn: "", airdate: "2027-01-01" },
    ];

    const getEpSpy = vi.spyOn(BangumiService, "getEpisodes").mockResolvedValue(eps);
    const computeSpy = vi.spyOn(BangumiService, "computeAiredEpisodes").mockReturnValue({
      airedNumbers: [1, 2, 3, 4],
      latestAired: 4,
      nextEpisode: eps[4],
    });

    const sub = makeSub({
      subjectId: 400602,
      downloadedEpisodes: [1, 2],
      pendingOrganize: [
        {
          episode: 4,
          hash: "h4",
          rawTitle: "ep4",
          pushedAt: "2026-12-25T10:00:00.000Z",
          attempts: 1,
        },
      ],
    });

    const [diag] = await diagnoseSubscriptions([sub], kv, now);
    expect(getEpSpy).toHaveBeenCalledWith(400602, kv);
    expect(computeSpy).toHaveBeenCalledTimes(1);
    expect(diag.airedEpisodes).toEqual([1, 2, 3, 4]);
    expect(diag.missingEpisodes).toEqual([3]);
    expect(diag.pendingCount).toBe(1);
    expect(diag.stalePendingCount).toBe(0);
    expect(diag.failedPendingCount).toBe(0);
    expect(diag.unhealthy).toBe(false);
    expect(diag.airWeekday).toBe(5); // 2027-01-01 is Friday
  });

  it("falls back to internal gaps when Bangumi data is unavailable and handles errors gracefully", async () => {
    const kv = new MockKVNamespace() as unknown as KVNamespace;
    const now = new Date("2026-12-25T12:00:00.000Z");

    vi.spyOn(BangumiService, "getEpisodes").mockRejectedValue(new Error("API down"));

    const sub = makeSub({
      subjectId: 999,
      startEpisode: 2,
      downloadedEpisodes: [2, 5],
      pendingOrganize: [
        {
          episode: 3,
          hash: "h3",
          rawTitle: "ep3",
          pushedAt: "2026-12-22T00:00:00.000Z", // > 48h stale
          attempts: 3,
          failed: true,
        },
      ],
    });

    const [diag] = await diagnoseSubscriptions([sub], kv, now);
    // Ep 3 failed in pendingOrganize, so it is NOT excluded from missingEpisodes
    expect(diag.missingEpisodes).toEqual([3, 4]);
    expect(diag.stalePendingCount).toBe(1);
    expect(diag.failedPendingCount).toBe(1);
    expect(diag.unhealthy).toBe(true);
  });

  it("reads cached Bangumi episodes from KV without consuming maxBangumiFetches budget", async () => {
    const kv = new MockKVNamespace() as unknown as KVNamespace;
    const eps: BangumiEpisodeInfo[] = [
      { id: 1, type: 0, sort: 1, ep: 1, name: "", nameCn: "", airdate: "2026-12-01" },
      { id: 2, type: 0, sort: 2, ep: 2, name: "", nameCn: "", airdate: "2026-12-08" },
    ];
    await kv.put("bgm_eps:111", JSON.stringify(eps));

    const getEpSpy = vi.spyOn(BangumiService, "getEpisodes").mockResolvedValue(eps);
    vi.spyOn(BangumiService, "computeAiredEpisodes").mockReturnValue({
      airedNumbers: [1, 2],
      latestAired: 2,
    });

    const res = await diagnoseSubscriptions(
      [
        makeSub({ id: "s1", subjectId: 111, downloadedEpisodes: [1] }),
        makeSub({ id: "s2", subjectId: 222, downloadedEpisodes: [1] }),
        makeSub({ id: "s3", subjectId: 333, downloadedEpisodes: [1] }),
      ],
      kv,
      new Date("2026-12-25T12:00:00.000Z"),
      { fetchBangumi: true, maxBangumiFetches: 1 }
    );

    expect(getEpSpy).toHaveBeenCalledTimes(1);
    expect(getEpSpy).toHaveBeenCalledWith(222, kv);
    expect(res[0].missingEpisodes).toEqual([2]);
  });
});

describe("Digest & Check Summary Renderers", () => {
  it("renderCheckRunSummary returns null on quiet run and escapes HTML otherwise", () => {
    expect(
      renderCheckRunSummary({
        total: 3,
        checked: 3,
        updated: 0,
        newEpisodesCount: 0,
        details: [],
      })
    ).toBeNull();

    const text = renderCheckRunSummary({
      total: 3,
      checked: 2,
      updated: 2,
      newEpisodesCount: 2,
      deferred: 1,
      details: [],
      updates: [
        {
          subscriptionId: "s1",
          officialTitle: "A < B & C",
          season: 1,
          episodes: [3],
          subgroup: "Sub<Group>",
          organizedNow: true,
          pendingCount: 0,
          finishedNow: true,
        },
        {
          subscriptionId: "s2",
          officialTitle: "Test Show",
          season: 2,
          episodes: [1],
          organizedNow: false,
          pendingCount: 1,
          finishedNow: false,
        },
      ],
      organizedDetails: [
        {
          subscriptionId: "s3",
          officialTitle: "Delayed <Title>",
          season: 1,
          episodes: [5],
          renamedCount: 2,
        },
      ],
      finishedTitles: ["Finished & Done"],
      alertDetails: [
        {
          subscriptionId: "s4",
          officialTitle: "Broken <Show>",
          season: 1,
          reason: "HTTP 500 & timeout",
          consecutiveFailures: 3,
          staleHours: 50,
        },
      ],
    });

    expect(text).not.toBeNull();
    expect(text).toContain("第 <b>03</b> 集");
    expect(text).toContain("✅ 已自动整理重命名");
    expect(text).toContain("⏳ 离线中，完成后将自动整理");
    expect(text).toContain("🎊 已自动完结");
    expect(text).toContain("A &lt; B &amp; C");
    expect(text).toContain("Sub&lt;Group&gt;");
    expect(text).toContain("Delayed &lt;Title&gt;");
    expect(text).toContain("Finished &amp; Done");
    expect(text).toContain("Broken &lt;Show&gt;");
    expect(text).toContain("HTTP 500 &amp; timeout");
    expect(text).toContain("顺延至下次巡检");
  });

  it("renderDailyDigest stays quiet when empty and dedupes merged checkResult + events", () => {
    const now = new Date("2026-12-25T12:00:00.000Z"); // Friday 20:00 Shanghai
    const quietSub = makeSub({ airWeekday: 1 }); // Monday (not tomorrow Saturday)
    const quiet = renderDailyDigest({
      now,
      subs: [quietSub],
      diagnostics: [
        {
          subscription: quietSub,
          airedEpisodes: [1, 2],
          missingEpisodes: [],
          pendingCount: 0,
          stalePendingCount: 0,
          failedPendingCount: 0,
          unhealthy: false,
          airWeekday: 1,
        },
      ],
      todayEvents: [],
    });
    expect(quiet.shouldSend).toBe(false);

    const saturdaySub = makeSub({
      id: "s_sat",
      officialTitle: "周六新番 & 测试",
      airWeekday: 6,
    });
    const active = renderDailyDigest({
      now,
      subs: [saturdaySub],
      diagnostics: [
        {
          subscription: saturdaySub,
          airedEpisodes: [1, 2],
          missingEpisodes: [],
          pendingCount: 0,
          stalePendingCount: 0,
          failedPendingCount: 0,
          unhealthy: false,
          airWeekday: 6,
        },
      ],
      todayEvents: [
        {
          id: "e1",
          timestamp: "2026-12-25T08:00:00.000Z",
          type: "new_episodes",
          subscriptionId: "s_sat",
          officialTitle: "周六新番 & 测试",
          season: 1,
          episodes: [3],
          subgroup: "喵萌",
        },
      ],
      checkResult: {
        total: 1,
        checked: 1,
        updated: 1,
        newEpisodesCount: 2,
        details: [],
        updates: [
          {
            subscriptionId: "s_sat",
            officialTitle: "周六新番 & 测试",
            season: 1,
            episodes: [3, 4], // ep 3 overlaps event -> total must be 2, not 3
            subgroup: "喵萌",
            organizedNow: true,
            pendingCount: 0,
            finishedNow: false,
          },
        ],
      },
    });

    expect(active.shouldSend).toBe(true);
    expect(active.text).toContain("今日新更 (2 集)");
    expect(active.text).toContain("明日播出（周六）");
    expect(active.text).toContain("周六新番 &amp; 测试");
  });

  it("renders weekly digest and manual summary with ranges and schedule", () => {
    const now = new Date("2026-12-27T12:00:00.000Z"); // Sunday 20:00 Shanghai
    const subA = makeSub({
      id: "s1",
      officialTitle: "番剧A",
      downloadedEpisodes: [1, 2, 3, 5],
      airWeekday: 1,
    });
    const subB = makeSub({
      id: "s2",
      officialTitle: "番剧B",
      status: "finished",
      downloadedEpisodes: [1, 2, 3],
    });
    const diagnostics = [
      {
        subscription: subA,
        airedEpisodes: [1, 2, 3, 4, 5],
        missingEpisodes: [4],
        pendingCount: 1,
        stalePendingCount: 0,
        failedPendingCount: 0,
        unhealthy: false,
        airWeekday: 1,
      },
      {
        subscription: subB,
        airedEpisodes: [1, 2, 3],
        missingEpisodes: [],
        pendingCount: 0,
        stalePendingCount: 0,
        failedPendingCount: 0,
        unhealthy: false,
      },
    ];
    const events = [
      {
        id: "e1",
        timestamp: "2026-12-24T12:00:00.000Z",
        type: "new_episodes" as const,
        subscriptionId: "s1",
        officialTitle: "番剧A",
        season: 1,
        episodes: [5],
      },
      {
        id: "e2",
        timestamp: "2026-12-26T12:00:00.000Z",
        type: "finished" as const,
        subscriptionId: "s2",
        officialTitle: "番剧B",
        season: 1,
      },
    ];

    const weekly = renderWeeklyDigest({
      now,
      subs: [subA, subB],
      diagnostics,
      weekEvents: events,
    });
    expect(weekly).toContain("追更周报");
    expect(weekly).toContain("2026-W52");
    expect(weekly).toContain("01-03, 05");
    expect(weekly).toContain("缺集 04");
    expect(weekly).toContain("下周播出表");
    expect(weekly).toContain("周一");
    expect(weekly).toContain("番剧B");

    const manual = renderManualSummary({
      now,
      subs: [subA, subB],
      diagnostics,
      recentEvents: events,
    });
    expect(manual).toContain("追更总览");
    expect(manual).toContain("近 7 天动态");
    expect(manual).toContain("每周播出概览");
    expect(manual).toContain("缺集 04");
  });
});

describe("U115 scanSeasonEpisodes & episodeOffset", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("scans episodes across root and up to 5 subfolders, applying episodeOffset and ignoring errors", async () => {
    const client = new U115Client("cookie=1");
    const tree: Record<string, any[]> = {
      cid_s2: [
        { fid: "f1", n: "[Group] Show - 13 [1080p].mkv", s: 500 * 1024 * 1024 },
        { fid: "f2", n: "Show S02E02.mkv", s: 500 * 1024 * 1024 },
        { fid: "f_batch", n: "[Group] Show [01-12][1080p].mkv", s: 500 * 1024 * 1024 },
        { fid: "f_junk", n: "ad.url", s: 100 },
        { cid: "d1", n: "sub1" },
        { cid: "d2", n: "sub2" },
        { cid: "d3", n: "sub3" },
        { cid: "d4", n: "sub4" },
        { cid: "d5", n: "sub5" },
        { cid: "d6", n: "sub6_ignored" },
      ],
      d1: [{ fid: "f3", n: "[Group] Show - 15 [1080p].mkv", s: 500 * 1024 * 1024 }],
      d2: [],
      d3: [],
      d4: [],
      d5: [{ fid: "f4", n: "[Group] Show - 16 [1080p].mkv", s: 500 * 1024 * 1024 }],
      d6: [{ fid: "f5", n: "[Group] Show - 17 [1080p].mkv", s: 500 * 1024 * 1024 }],
    };

    const listSpy = vi.spyOn(client, "listFiles").mockImplementation(async (cid: string) => {
      if (cid === "d2") throw new Error("transient error");
      return tree[cid] || [];
    });

    expect(await client.scanSeasonEpisodes("0", 12)).toEqual([]);
    const eps = await client.scanSeasonEpisodes("cid_s2", 12);
    expect(eps).toEqual([1, 2, 3, 4]);
    expect(listSpy).not.toHaveBeenCalledWith("d6");

    // Root error never throws
    listSpy.mockRejectedValueOnce(new Error("fatal error"));
    expect(await client.scanSeasonEpisodes("cid_err", 0)).toEqual([]);
  });

  it("applies episodeOffset during organizeSeasonDir without shifting explicit SxxExx files", async () => {
    const client = new U115Client("cookie=1");
    const files = [
      { fid: "fid_13", n: "[Group] Frieren - 13 [1080p].mkv", s: 600 * 1024 * 1024 },
      { fid: "fid_s2e2", n: "葬送的芙莉莲 S02E02.mkv", s: 600 * 1024 * 1024 },
      { fid: "fid_15", n: "葬送的芙莉莲 S02E15.mkv", s: 600 * 1024 * 1024 },
    ];
    const renamed: Array<{ fid: string; newName: string }> = [];

    vi.spyOn(client, "getOfflineTasks").mockResolvedValue([]);
    vi.spyOn(client, "listFilesStrict").mockImplementation(async () => [...files]);
    vi.spyOn(client, "renameFile").mockImplementation(async (fid: string, newName: string) => {
      renamed.push({ fid, newName });
      const target = files.find((f) => f.fid === fid);
      if (target) target.n = newName;
      return true;
    });

    const res = await client.organizeSeasonDir(
      "Frieren",
      2,
      "cid_season2",
      "cid_root",
      "葬送的芙莉莲",
      12
    );

    expect(res.renamed).toBe(1);
    expect(renamed).toEqual([{ fid: "fid_13", newName: "葬送的芙莉莲 S02E01.mkv" }]);
  });
});

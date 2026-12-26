import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AnimeDeletePlan,
  areDeletePlansEqual,
  buildAnimeSeasonPath,
  buildDeletePlanRequestKey,
  findSubscriptionForCatalogItem,
  formatSeasonFolderName,
  mergeSortedUniqueEpisodes,
  reconcilePendingOrganizeAfterScan,
  resolveAnimeDeletePlan,
  resolveSubscriptionTarget,
} from "../src/services/libraryRules";
import type { U115Client } from "../src/services/u115";
import type { AnimeSubscription, PendingOrganizeItem } from "../src/types";

function makeSub(overrides: Partial<AnimeSubscription> = {}): AnimeSubscription {
  return {
    id: "sub_1",
    animeName: "Example",
    officialTitle: "Example",
    season: 1,
    targetCid: "2001",
    targetPath: "/Anime/Example/Season 1",
    downloadedEpisodes: [],
    source: "auto",
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    lastCheckedAt: "2026-01-02T00:00:00.000Z",
    ...overrides,
  };
}

function makePlan(overrides: Partial<AnimeDeletePlan> = {}): AnimeDeletePlan {
  return {
    officialTitle: "Example",
    season: 2,
    folderCid: "2002",
    folderPath: "/Anime/Example/Season 2",
    folderScope: "season",
    taskHashes: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
    taskSummaries: [
      { hash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", name: "[Sub] Example S02E01.mkv" },
    ],
    subscriptionIds: ["sub_2"],
    subscriptions: [
      {
        id: "sub_2",
        officialTitle: "Example",
        season: 2,
        targetCid: "2002",
        targetPath: "/Anime/Example/Season 2",
        status: "active",
      },
    ],
    ...overrides,
  };
}

describe("libraryRules shared domain helpers", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe("formatSeasonFolderName & buildAnimeSeasonPath (R7 / A1)", () => {
    it("formats season folders as 'Season N' without zero-padding", () => {
      expect(formatSeasonFolderName(1)).toBe("Season 1");
      expect(formatSeasonFolderName(2)).toBe("Season 2");
      expect(formatSeasonFolderName(2)).not.toBe("Season 02");
      expect(formatSeasonFolderName(12)).toBe("Season 12");
    });

    it("builds canonical season paths across root '/', custom root, trailing slashes, and illegal characters", () => {
      expect(buildAnimeSeasonPath("/", "葬送的芙莉莲", 2)).toBe("/葬送的芙莉莲/Season 2");
      expect(buildAnimeSeasonPath(undefined, "葬送的芙莉莲", 1)).toBe("/葬送的芙莉莲/Season 1");
      expect(buildAnimeSeasonPath("/Anime", "葬送的芙莉莲", 2)).toBe("/Anime/葬送的芙莉莲/Season 2");
      expect(buildAnimeSeasonPath("/Anime///", "葬送的芙莉莲", 3)).toBe("/Anime/葬送的芙莉莲/Season 3");
      expect(buildAnimeSeasonPath("/Anime/", 'Re:Zero / Start? * <Life>:"|...', 2)).toBe(
        "/Anime/Re Zero Start Life/Season 2"
      );
    });
  });

  describe("mergeSortedUniqueEpisodes (A1)", () => {
    it("deduplicates, ignores undefined and non-positive/NaN/infinite values, and sorts numerically ascending", () => {
      const merged = mergeSortedUniqueEpisodes(
        undefined,
        [10, 2, 0, -1, Number.NaN, Number.POSITIVE_INFINITY],
        [2, 1, 12, Number.NEGATIVE_INFINITY, -99],
        [],
        [3, 10]
      );
      expect(merged).toEqual([1, 2, 3, 10, 12]);
    });
  });

  describe("resolveSubscriptionTarget (R3)", () => {
    const sub1 = makeSub({
      id: "sub_s1",
      animeName: "Example",
      officialTitle: "Example",
      japaneseName: "サンプル",
      season: 1,
      targetCid: "2001",
    });
    const sub2 = makeSub({
      id: "sub_s2",
      animeName: "Example",
      officialTitle: "Example",
      japaneseName: "サンプル",
      season: 2,
      targetCid: "2002",
    });
    const allSubs = [sub1, sub2];

    it("returns ONLY the explicitly referenced subscriptionId even when another subscription shares animeName", () => {
      const res = resolveSubscriptionTarget(allSubs, {
        subscriptionId: "sub_s2",
        animeName: "Example",
      });
      expect(res).toEqual({ ok: true, subscriptions: [sub2] });

      const byJapaneseName = resolveSubscriptionTarget(allSubs, {
        subscriptionId: "sub_s1",
        animeName: "サンプル",
        season: 1,
      });
      expect(byJapaneseName).toEqual({ ok: true, subscriptions: [sub1] });
    });

    it("returns NOT_FOUND for a stale or missing subscriptionId and NEVER falls back to animeName", () => {
      const res = resolveSubscriptionTarget(allSubs, {
        subscriptionId: "sub_stale",
        animeName: "Example",
        season: 2,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toBe("NOT_FOUND");
      }
    });

    it("returns SUBSCRIPTION_MISMATCH when animeName or season disagrees with explicit subscriptionId", () => {
      const badTitle = resolveSubscriptionTarget(allSubs, {
        subscriptionId: "sub_s2",
        animeName: "Different Show",
      });
      expect(badTitle.ok).toBe(false);
      if (!badTitle.ok) {
        expect(badTitle.error).toBe("SUBSCRIPTION_MISMATCH");
      }

      const badSeason = resolveSubscriptionTarget(allSubs, {
        subscriptionId: "sub_s2",
        animeName: "Example",
        season: 1,
      });
      expect(badSeason.ok).toBe(false);
      if (!badSeason.ok) {
        expect(badSeason.error).toBe("SUBSCRIPTION_MISMATCH");
      }
    });

    it("matches by animeName + optional season when subscriptionId is omitted, and rejects empty target", () => {
      const both = resolveSubscriptionTarget(allSubs, { animeName: "example" });
      expect(both).toEqual({ ok: true, subscriptions: [sub1, sub2] });

      const onlyS2 = resolveSubscriptionTarget(allSubs, { animeName: "Example", season: 2 });
      expect(onlyS2).toEqual({ ok: true, subscriptions: [sub2] });

      const none = resolveSubscriptionTarget(allSubs, { animeName: "Unknown" });
      expect(none).toEqual({ ok: true, subscriptions: [] });

      const invalid = resolveSubscriptionTarget(allSubs, {});
      expect(invalid.ok).toBe(false);
      if (!invalid.ok) {
        expect(invalid.error).toBe("INVALID_ARGUMENT");
      }
    });
  });

  describe("findSubscriptionForCatalogItem (R6)", () => {
    it("prefers exact subjectId match over title fallback", () => {
      const subById = makeSub({
        id: "sub_200",
        animeName: "Alias Name",
        officialTitle: "Alias Name",
        season: 2,
        subjectId: 200,
      });
      const subByTitle = makeSub({
        id: "sub_legacy",
        animeName: "Example",
        officialTitle: "Example",
        season: 2,
        subjectId: undefined,
      });

      const found = findSubscriptionForCatalogItem([subByTitle, subById], {
        subjectId: 200,
        season: 2,
        titles: ["Example"],
      });
      expect(found?.id).toBe("sub_200");
    });

    it("excludes subscriptions with conflicting known subjectIds from title fallback", () => {
      const trackedS2 = makeSub({
        id: "sub_s2",
        animeName: "Example",
        officialTitle: "Example",
        season: 2,
        subjectId: 200,
      });

      // S3 catalog item shares title "Example" but has conflicting subjectId 300
      const s3Lookup = findSubscriptionForCatalogItem([trackedS2], {
        subjectId: 300,
        season: 3,
        titles: ["Example"],
      });
      expect(s3Lookup).toBeUndefined();

      // Even if season were omitted or identical, conflicting subjectId must NEVER match
      const sameSeasonConflict = findSubscriptionForCatalogItem([trackedS2], {
        subjectId: 300,
        season: 2,
        titles: ["Example"],
      });
      expect(sameSeasonConflict).toBeUndefined();

      const noSeasonConflict = findSubscriptionForCatalogItem([trackedS2], {
        subjectId: 300,
        titles: ["Example"],
      });
      expect(noSeasonConflict).toBeUndefined();
    });

    it("matches a legacy subscription without subjectId when season matches and returns undefined when ambiguous", () => {
      const legacyS1 = makeSub({
        id: "sub_legacy_s1",
        animeName: "Example",
        officialTitle: "Example",
        season: 1,
        subjectId: undefined,
      });
      const legacyS2 = makeSub({
        id: "sub_legacy_s2",
        animeName: "Example",
        officialTitle: "Example",
        season: 2,
        subjectId: undefined,
      });

      expect(
        findSubscriptionForCatalogItem([legacyS1], {
          subjectId: 500,
          season: 1,
          titles: ["Example"],
        })?.id
      ).toBe("sub_legacy_s1");

      expect(
        findSubscriptionForCatalogItem([legacyS1], {
          subjectId: 500,
          season: 2,
          titles: ["Example"],
        })
      ).toBeUndefined();

      // Multiple legacy subscriptions sharing title without season -> ambiguous -> undefined
      expect(
        findSubscriptionForCatalogItem([legacyS1, legacyS2], {
          subjectId: 500,
          titles: ["Example"],
        })
      ).toBeUndefined();

      // Disambiguated by explicit season -> matches the right legacy record
      expect(
        findSubscriptionForCatalogItem([legacyS1, legacyS2], {
          subjectId: 500,
          season: 2,
          titles: ["Example"],
        })?.id
      ).toBe("sub_legacy_s2");
    });
  });

  describe("reconcilePendingOrganizeAfterScan (R4)", () => {
    const h1 = "1111111111111111111111111111111111111111";
    const h2 = "2222222222222222222222222222222222222222";
    const h3 = "3333333333333333333333333333333333333333";

    const mixedQueue: PendingOrganizeItem[] = [
      {
        episode: 1,
        hash: h1,
        rawTitle: "ep1",
        pushedAt: "2026-12-25T00:00:00.000Z",
        attempts: 0,
      },
      {
        episode: 2,
        hash: h2,
        rawTitle: "ep2",
        pushedAt: "2026-12-25T01:00:00.000Z",
        attempts: 0,
      },
      {
        episode: 3,
        hash: h3,
        rawTitle: "ep3",
        pushedAt: "2026-12-24T00:00:00.000Z",
        attempts: 2,
        failed: true,
        lastError: "115 download failed",
      },
    ];

    it("removes ONLY verified completed+scanned items from a mixed queue", () => {
      const remaining = reconcilePendingOrganizeAfterScan(mixedQueue, {
        scanSucceeded: true,
        scannedEpisodes: [1, 3],
        offlineTasks: [
          { info_hash: h1, status: 2, percentDone: 100 },
          { info_hash: h2, status: 1, percentDone: 10 },
          { info_hash: h3, status: -1, percentDone: 0 },
        ],
      });

      expect(remaining.map((item) => item.episode)).toEqual([2, 3]);
      expect(remaining.find((item) => item.episode === 3)?.failed).toBe(true);
    });

    it("preserves an actively downloading item even if its episode number appears in scannedEpisodes", () => {
      const remaining = reconcilePendingOrganizeAfterScan(mixedQueue, {
        scanSucceeded: true,
        scannedEpisodes: [1, 2],
        offlineTasks: [
          { info_hash: h1, status: 2, percentDone: 100 },
          { info_hash: h2, status: 1, percentDone: 10 },
        ],
      });

      expect(remaining.map((item) => item.episode)).toEqual([2, 3]);
    });

    it("preserves ALL pending items untouched when scanSucceeded is false", () => {
      const remaining = reconcilePendingOrganizeAfterScan(mixedQueue, {
        scanSucceeded: false,
        scannedEpisodes: null,
        offlineTasks: [{ info_hash: h1, status: 2, percentDone: 100 }],
      });

      expect(remaining).toEqual(mixedQueue);
      expect(remaining).not.toBe(mixedQueue);
    });
  });

  describe("areDeletePlansEqual & buildDeletePlanRequestKey (R1)", () => {
    it("produces deterministic escaped lowercase request keys", () => {
      expect(
        buildDeletePlanRequestKey({
          subscriptionId: " Sub_2 ",
          animeName: "Example|Show%1",
          season: 2,
        })
      ).toBe("sub_2|example%7cshow%251|2");

      expect(
        buildDeletePlanRequestKey({
          animeName: "Example",
          season: 2,
        })
      ).toBe("|example|2");
    });

    it("compares taskHashes and subscriptionIds order-insensitively and detects any target drift", () => {
      const base = makePlan({
        taskHashes: [
          "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
          "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        ],
        subscriptionIds: ["sub_2", "sub_1"],
      });

      const reordered = makePlan({
        taskHashes: [
          "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
          "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        ],
        subscriptionIds: ["sub_1", "sub_2"],
      });
      expect(areDeletePlansEqual(base, reordered)).toBe(true);

      // Drift in folderCid
      expect(areDeletePlansEqual(base, makePlan({ ...reordered, folderCid: "9999" }))).toBe(false);
      expect(areDeletePlansEqual(base, makePlan({ ...reordered, folderCid: null }))).toBe(false);

      // Drift in folderScope
      expect(areDeletePlansEqual(base, makePlan({ ...reordered, folderScope: "series" }))).toBe(
        false
      );

      // Drift in taskHashes
      expect(
        areDeletePlansEqual(
          base,
          makePlan({
            ...reordered,
            taskHashes: [
              ...reordered.taskHashes,
              "cccccccccccccccccccccccccccccccccccccccc",
            ],
          })
        )
      ).toBe(false);

      // Drift in subscriptionIds
      expect(
        areDeletePlansEqual(
          base,
          makePlan({
            ...reordered,
            subscriptionIds: ["sub_1"],
          })
        )
      ).toBe(false);
    });
  });

  describe("resolveAnimeDeletePlan safety guards (R1)", () => {
    it("never falls back to parent series folder when requested season folder is missing and rejects ambiguous multi-season drive folders", async () => {
      global.fetch = vi.fn(async () => ({
        ok: true,
        json: async () => ({ data: [] }),
      })) as unknown as typeof fetch;

      const s1Hash = "1111111111111111111111111111111111111111";
      const mockClient = {
        listFilesStrict: vi.fn(async (cid: string) => {
          if (cid === "1000") return [{ cid: "2000", n: "Example" }];
          if (cid === "2000") return [{ cid: "2001", n: "Season 1" }];
          return [];
        }),
        getOfflineTasks: vi.fn(async () => [
          { info_hash: s1Hash, name: "[Sub] Example S01E01.mkv", status: 2 },
        ]),
      } as unknown as U115Client;

      const missingSeasonRes = await resolveAnimeDeletePlan({
        animeName: "Example",
        season: 2,
        allSubs: [],
        rootCid: "1000",
        rootPath: "/Anime",
        client: mockClient,
      });

      expect(missingSeasonRes.ok).toBe(true);
      if (missingSeasonRes.ok) {
        expect(missingSeasonRes.plan.folderCid).toBeNull();
        expect(missingSeasonRes.plan.folderScope).toBe("none");
        expect(missingSeasonRes.plan.taskHashes).toEqual([]);
      }

      // Now simulate both Season 1 and Season 2 existing without explicit season -> AMBIGUOUS_TARGET
      const ambiguousClient = {
        listFilesStrict: vi.fn(async (cid: string) => {
          if (cid === "1000") return [{ cid: "2000", n: "Example" }];
          if (cid === "2000") {
            return [
              { cid: "2001", n: "Season 1" },
              { cid: "2002", n: "Season 2" },
            ];
          }
          return [];
        }),
        getOfflineTasks: vi.fn(async () => []),
      } as unknown as U115Client;

      const ambiguousRes = await resolveAnimeDeletePlan({
        animeName: "Example",
        allSubs: [],
        rootCid: "1000",
        rootPath: "/Anime",
        client: ambiguousClient,
      });
      expect(ambiguousRes.ok).toBe(false);
      if (!ambiguousRes.ok) {
        expect(ambiguousRes.error).toBe("AMBIGUOUS_TARGET");
      }
    });
  });
});

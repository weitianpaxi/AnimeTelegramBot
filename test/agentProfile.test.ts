import { describe, expect, it, vi } from "vitest";
import { KV_KEYS } from "../src/config/constants";
import {
  AgentProfileService,
  DEFAULT_AGENT_PROFILE,
  evaluateAnimeCandidate,
  rankClustersForProfile,
} from "../src/services/agentProfile";
import type {
  AgentTasteProfile,
  AnimeRelease,
  AnimeReleaseGroupCluster,
} from "../src/types";

function createMockKv() {
  const store = new Map<string, string>();
  const kv = {
    get: vi.fn(async (key: string, type?: string) => {
      const val = store.get(key);
      if (val === undefined) return null;
      return type === "json" ? JSON.parse(val) : val;
    }),
    put: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    delete: vi.fn(async (key: string) => {
      store.delete(key);
    }),
  } as unknown as KVNamespace;

  return { kv, store };
}

function makeRelease(overrides: Partial<AnimeRelease> = {}): AnimeRelease {
  return {
    rawTitle: "[喵萌奶茶屋] 葬送的芙莉莲 - 01 [1080p][简日双语]",
    magnet: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
    group: "喵萌奶茶屋",
    episodes: [1],
    isBatch: false,
    quality: "1080p",
    lang: "简日双语",
    langTag: "CHS_JP",
    size: 700 * 1024 * 1024,
    sizeFormatted: "700 MB",
    ...overrides,
  };
}

function makeCluster(
  overrides: Partial<AnimeReleaseGroupCluster> = {},
  releaseOverrides: Partial<AnimeRelease> = {}
): AnimeReleaseGroupCluster {
  const releases =
    overrides.releases !== undefined ? overrides.releases : [makeRelease(releaseOverrides)];
  return {
    clusterId: "c0",
    groupName: releases[0]?.group ?? "未知字幕组",
    quality: releases[0]?.quality ?? "1080p",
    lang: releases[0]?.lang ?? "简日双语",
    isBatch: false,
    episodeCount: releases.length,
    totalSizeBytes: releases[0]?.size,
    totalSizeFormatted: releases[0]?.sizeFormatted ?? "未知大小",
    releases,
    ...overrides,
  };
}

describe("AgentProfileService", () => {
  it("returns a cloned default profile when KV is empty without mutating DEFAULT_AGENT_PROFILE", async () => {
    const { kv } = createMockKv();
    const service = new AgentProfileService(kv);

    const profile = await service.getProfile();
    expect(profile).toEqual(DEFAULT_AGENT_PROFILE);
    expect(profile.preferredQuality).toBe("1080p");
    expect(profile.preferredLang).toBe("CHS_JP");
    expect(profile.autoSubscribePolicy).toBe("ask_first");
    expect(profile.minScore).toBeUndefined();
    expect(profile.notes).toBeUndefined();

    profile.favoriteGenres.push("奇幻");
    profile.dislikedGenres.push("后宫");
    profile.preferredSubgroups.push("喵萌奶茶屋");
    profile.blockedSubgroups.push("BadGroup");
    profile.preferredQuality = "4K";

    expect(DEFAULT_AGENT_PROFILE.favoriteGenres).toEqual([]);
    expect(DEFAULT_AGENT_PROFILE.dislikedGenres).toEqual([]);
    expect(DEFAULT_AGENT_PROFILE.preferredSubgroups).toEqual([]);
    expect(DEFAULT_AGENT_PROFILE.blockedSubgroups).toEqual([]);
    expect(DEFAULT_AGENT_PROFILE.preferredQuality).toBe("1080p");
  });

  it("falls back to cloned default profile when KV read throws or contains non-object JSON", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { kv, store } = createMockKv();
      const service = new AgentProfileService(kv);

      store.set(KV_KEYS.AGENT_PROFILE, JSON.stringify("invalid"));
      expect(await service.getProfile()).toEqual(DEFAULT_AGENT_PROFILE);

      vi.mocked(kv.get).mockRejectedValueOnce(new Error("KV unavailable"));
      const fallback = await service.getProfile();
      expect(fallback).toEqual(DEFAULT_AGENT_PROFILE);
      fallback.favoriteGenres.push("科幻");
      expect(DEFAULT_AGENT_PROFILE.favoriteGenres).toEqual([]);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("saves, reloads, merges partial updates, and trims & case-insensitively deduplicates string lists", async () => {
    const { kv, store } = createMockKv();
    const service = new AgentProfileService(kv);

    const first = await service.updateProfile({
      favoriteGenres: ["  Sci-Fi ", "奇幻", "sci-fi", "", "   ", "悬疑", "奇幻 "],
      dislikedGenres: ["Mecha", "mecha", " 肉番 "],
      preferredSubgroups: ["LoliHouse", "  lolihouse ", "喵萌奶茶屋"],
      blockedSubgroups: [" BadSub ", "badsub", ""],
      minScore: 7.5,
      preferredQuality: "4K",
      preferredLang: "CHS",
      autoSubscribePolicy: "auto_high_confidence",
      notes: "  喜欢慢热剧情  ",
    });

    expect(first.favoriteGenres).toEqual(["Sci-Fi", "奇幻", "悬疑"]);
    expect(first.dislikedGenres).toEqual(["Mecha", "肉番"]);
    expect(first.preferredSubgroups).toEqual(["LoliHouse", "喵萌奶茶屋"]);
    expect(first.blockedSubgroups).toEqual(["BadSub"]);
    expect(first.minScore).toBe(7.5);
    expect(first.preferredQuality).toBe("4K");
    expect(first.preferredLang).toBe("CHS");
    expect(first.autoSubscribePolicy).toBe("auto_high_confidence");
    expect(first.notes).toBe("喜欢慢热剧情");
    expect(Number.isNaN(Date.parse(first.updatedAt))).toBe(false);
    expect(kv.put).toHaveBeenCalledWith(KV_KEYS.AGENT_PROFILE, JSON.stringify(first));
    expect(store.has(KV_KEYS.AGENT_PROFILE)).toBe(true);

    // Partial update preserves untouched fields
    const second = await service.updateProfile({
      preferredSubgroups: ["澄空学园", " 澄空学园 "],
    });
    expect(second.preferredSubgroups).toEqual(["澄空学园"]);
    expect(second.favoriteGenres).toEqual(["Sci-Fi", "奇幻", "悬疑"]);
    expect(second.dislikedGenres).toEqual(["Mecha", "肉番"]);
    expect(second.blockedSubgroups).toEqual(["BadSub"]);
    expect(second.minScore).toBe(7.5);
    expect(second.preferredQuality).toBe("4K");
    expect(second.preferredLang).toBe("CHS");
    expect(second.autoSubscribePolicy).toBe("auto_high_confidence");
    expect(second.notes).toBe("喜欢慢热剧情");

    const reloaded = await service.getProfile();
    expect(reloaded).toEqual(second);
  });

  it("clamps minScore to [0, 10], clears minScore/notes with null, and rejects invalid enums", async () => {
    const { kv, store } = createMockKv();
    const service = new AgentProfileService(kv);

    const low = await service.updateProfile({ minScore: -3.4 });
    expect(low.minScore).toBe(0);

    const high = await service.updateProfile({ minScore: 12.8 });
    expect(high.minScore).toBe(10);

    const rounded = await service.updateProfile({ minScore: 7.36 });
    expect(rounded.minScore).toBe(7.4);

    // Non-finite minScore is ignored and keeps previous valid value
    const ignoredNonFinite = await service.updateProfile({ minScore: Number.NaN });
    expect(ignoredNonFinite.minScore).toBe(7.4);

    await service.updateProfile({ notes: "保留备注" });
    const cleared = await service.updateProfile({ minScore: null, notes: null });
    expect(cleared.minScore).toBeUndefined();
    expect(cleared.notes).toBeUndefined();

    // Whitespace-only notes also clears existing notes
    await service.updateProfile({ notes: "temp" });
    const clearedByEmpty = await service.updateProfile({ notes: "   " });
    expect(clearedByEmpty.notes).toBeUndefined();

    // Invalid enum values passed to updateProfile are rejected (previous valid values kept)
    await service.updateProfile({
      preferredQuality: "4K",
      preferredLang: "CHT",
      autoSubscribePolicy: "auto_high_confidence",
    });
    const afterInvalidPatch = await service.updateProfile({
      preferredQuality: "8K" as any,
      preferredLang: "ENG" as any,
      autoSubscribePolicy: "always" as any,
    });
    expect(afterInvalidPatch.preferredQuality).toBe("4K");
    expect(afterInvalidPatch.preferredLang).toBe("CHT");
    expect(afterInvalidPatch.autoSubscribePolicy).toBe("auto_high_confidence");

    // Corrupted enum values read from KV fall back to defaults safely
    store.set(
      KV_KEYS.AGENT_PROFILE,
      JSON.stringify({
        favoriteGenres: ["治愈", "治愈"],
        minScore: 99,
        preferredQuality: "144p",
        preferredLang: "JP_ONLY",
        autoSubscribePolicy: "yolo",
        notes: "  valid note  ",
      })
    );
    const normalized = await service.getProfile();
    expect(normalized.favoriteGenres).toEqual(["治愈"]);
    expect(normalized.minScore).toBe(10);
    expect(normalized.preferredQuality).toBe("1080p");
    expect(normalized.preferredLang).toBe("CHS_JP");
    expect(normalized.autoSubscribePolicy).toBe("ask_first");
    expect(normalized.notes).toBe("valid note");
  });
});

describe("evaluateAnimeCandidate", () => {
  const baseProfile: AgentTasteProfile = {
    ...DEFAULT_AGENT_PROFILE,
    favoriteGenres: ["奇幻", "Sci-Fi"],
    dislikedGenres: ["后宫", "Mecha"],
    minScore: 7.5,
  };

  it("returns strong_match when favorite genre matches and score passes minScore", () => {
    const result = evaluateAnimeCandidate(
      {
        officialTitle: "葬送的芙莉莲",
        tags: ["奇幻", "冒险"],
        score: 8.8,
      },
      baseProfile
    );

    expect(result.verdict).toBe("strong_match");
    expect(result.passesMinScore).toBe(true);
    expect(result.matchedFavorites).toEqual(["奇幻"]);
    expect(result.matchedDislikes).toEqual([]);
    expect(result.fitScore).toBe(85);
    expect(result.reasons.some((r) => r.includes("达到门槛 7.5"))).toBe(true);
    expect(result.reasons.some((r) => r.includes("命中偏好标签: 奇幻"))).toBe(true);
  });

  it("returns strong_match when score >= 7.8 with no dislikes even without favorite genre match", () => {
    const result = evaluateAnimeCandidate(
      {
        officialTitle: "金牌得主",
        tags: ["运动", "励志"],
        score: 7.8,
      },
      { ...DEFAULT_AGENT_PROFILE, minScore: 7.0 }
    );

    expect(result.verdict).toBe("strong_match");
    expect(result.passesMinScore).toBe(true);
    expect(result.matchedFavorites).toEqual([]);
    expect(result.matchedDislikes).toEqual([]);
    expect(result.fitScore).toBe(65);
  });

  it("returns possible_match for neutral tags, score slightly below threshold, or missing score", () => {
    // Neutral tags, no minScore, moderate score
    const neutral = evaluateAnimeCandidate(
      { officialTitle: "普通新番", score: 7.2 },
      { ...DEFAULT_AGENT_PROFILE }
    );
    expect(neutral.verdict).toBe("possible_match");
    expect(neutral.passesMinScore).toBe(true);
    expect(neutral.fitScore).toBe(58);

    // Score slightly below threshold (within 0.5 boundary: 7.0 >= 7.5 - 0.5)
    const slightlyBelow = evaluateAnimeCandidate(
      { officialTitle: "略低新番", tags: ["奇幻"], score: 7.0 },
      baseProfile
    );
    expect(slightlyBelow.verdict).toBe("possible_match");
    expect(slightlyBelow.passesMinScore).toBe(false);
    expect(slightlyBelow.matchedFavorites).toEqual(["奇幻"]);
    expect(slightlyBelow.reasons.some((r) => r.includes("低于门槛 7.5"))).toBe(true);

    // Missing score with minScore set
    const missingScore = evaluateAnimeCandidate(
      { officialTitle: "未开分新作", tags: ["日常"] },
      baseProfile
    );
    expect(missingScore.verdict).toBe("possible_match");
    expect(missingScore.passesMinScore).toBe(true);
    expect(missingScore.reasons.some((r) => r.includes("暂无评分"))).toBe(true);
  });

  it("returns mismatch when dislikedGenres matches (even with high score and favorite match) or score < minScore - 0.5", () => {
    // Disliked tag matched in summary (case-insensitive)
    const disliked = evaluateAnimeCandidate(
      {
        officialTitle: "高分机战番",
        tags: ["sci-fi"],
        summary: "Classic MECHA battles in space",
        score: 9.0,
      },
      baseProfile
    );
    expect(disliked.verdict).toBe("mismatch");
    expect(disliked.matchedFavorites).toEqual(["Sci-Fi"]);
    expect(disliked.matchedDislikes).toEqual(["Mecha"]);
    expect(disliked.reasons.some((r) => r.includes("命中避雷标签: Mecha"))).toBe(true);

    // Score well below minScore (6.9 < 7.5 - 0.5 = 7.0)
    const lowScore = evaluateAnimeCandidate(
      {
        officialTitle: "低分番",
        tags: ["奇幻"],
        score: 6.9,
      },
      baseProfile
    );
    expect(lowScore.verdict).toBe("mismatch");
    expect(lowScore.passesMinScore).toBe(false);
    expect(lowScore.reasons.some((r) => r.includes("低于门槛 7.5"))).toBe(true);
  });
});

describe("rankClustersForProfile", () => {
  it("boosts preferredSubgroups to rank ahead and populates reason", () => {
    const profile: AgentTasteProfile = {
      ...DEFAULT_AGENT_PROFILE,
      preferredSubgroups: ["LoliHouse"],
      blockedSubgroups: [],
    };

    const miao = makeCluster(
      { clusterId: "c_miao", groupName: "喵萌奶茶屋", quality: "1080p", lang: "简日双语", episodeCount: 2 },
      { group: "喵萌奶茶屋", quality: "1080p", langTag: "CHS_JP" }
    );
    const loli = makeCluster(
      { clusterId: "c_loli", groupName: "LoliHouse", quality: "1080p", lang: "简体中文", episodeCount: 1 },
      { group: "LoliHouse", quality: "1080p", langTag: "CHS" }
    );

    const ranked = rankClustersForProfile([miao, loli], profile);
    expect(ranked.map((r) => r.cluster.clusterId)).toEqual(["c_loli", "c_miao"]);
    expect(ranked[0].blocked).toBe(false);
    expect(ranked[0].score).toBeGreaterThan(ranked[1].score);
    expect(ranked[0].reasons.some((r) => r.includes("匹配偏好字幕组: LoliHouse (+150)"))).toBe(true);
  });

  it("demotes blockedSubgroups to the end with blocked=true and reason even if otherwise preferred/batch", () => {
    const profile: AgentTasteProfile = {
      ...DEFAULT_AGENT_PROFILE,
      preferredSubgroups: ["BadGroup"],
      blockedSubgroups: ["badgroup"],
    };

    const blockedCluster = makeCluster(
      {
        clusterId: "c_blocked",
        groupName: "BadGroup",
        quality: "1080p",
        lang: "简日双语",
        isBatch: true,
        episodeCount: 24,
      },
      { group: "BadGroup", quality: "1080p", langTag: "CHS_JP", isBatch: true }
    );
    const normalCluster = makeCluster(
      { clusterId: "c_normal", groupName: "UnknownGroup", quality: "720p", lang: "繁体中文", episodeCount: 1 },
      { group: "UnknownGroup", quality: "720p", langTag: "CHT" }
    );

    const ranked = rankClustersForProfile([blockedCluster, normalCluster], profile);
    expect(ranked.map((r) => r.cluster.clusterId)).toEqual(["c_normal", "c_blocked"]);
    expect(ranked[0].blocked).toBe(false);
    expect(ranked[1].blocked).toBe(true);
    expect(ranked[1].reasons.some((r) => r.includes("命中屏蔽字幕组: badgroup (-500)"))).toBe(true);
  });

  it("aligns ranking with profile preferredQuality and preferredLang", () => {
    const profile: AgentTasteProfile = {
      ...DEFAULT_AGENT_PROFILE,
      preferredQuality: "4K",
      preferredLang: "CHT",
      preferredSubgroups: [],
      blockedSubgroups: [],
    };

    const cluster1080ChsJp = makeCluster(
      { clusterId: "c_1080", groupName: "AlphaGroup", quality: "1080p", lang: "简日双语", episodeCount: 1 },
      { group: "AlphaGroup", quality: "1080p", langTag: "CHS_JP", rawTitle: "[AlphaGroup] Show 01 [1080p][CHS_JP]" }
    );
    const cluster4kCht = makeCluster(
      { clusterId: "c_4k_cht", groupName: "AlphaGroup", quality: "4K", lang: "繁体中文", episodeCount: 1 },
      { group: "AlphaGroup", quality: "4K", langTag: "CHT", rawTitle: "[AlphaGroup] Show 01 [2160p][CHT]" }
    );

    const ranked = rankClustersForProfile([cluster1080ChsJp, cluster4kCht], profile);
    expect(ranked[0].cluster.clusterId).toBe("c_4k_cht");
    expect(ranked[0].score).toBeGreaterThan(ranked[1].score);
    // 4K(95) + CHT(20) + qualityPref(80) + langPref(60) + coverage(2) = 257
    expect(ranked[0].score).toBe(257);
    // 1080p(100) + CHS_JP(50) + coverage(2) = 152
    expect(ranked[1].score).toBe(152);
  });

  it("applies batch and episode coverage bonuses and handles empty releases safely", () => {
    const profile: AgentTasteProfile = {
      ...DEFAULT_AGENT_PROFILE,
      preferredQuality: "any",
      preferredLang: "any",
    };

    const emptyCluster = makeCluster({
      clusterId: "c_empty",
      groupName: "EmptyGroup",
      releases: [],
      isBatch: true,
      episodeCount: 20,
    });

    const ranked = rankClustersForProfile([emptyCluster], profile);
    // No release => base score 0; batch (+20); coverage min(20*2, 30) = 30 => total 50
    expect(ranked[0].score).toBe(50);
    expect(ranked[0].blocked).toBe(false);
    expect(ranked[0].reasons).toContain("包含合集/批量包 (+20)");
    expect(ranked[0].reasons).toContain("集数覆盖 20 集 (+30)");
  });
});

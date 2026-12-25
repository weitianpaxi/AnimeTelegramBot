import { describe, expect, it } from "vitest";
import { ReleaseClusterService } from "../src/services/cluster";
import { AnimeRelease } from "../src/types/anime";
import { renderClusterSelectionCard, renderEpisodePicker } from "../src/handlers/card";
import { SearchSessionData } from "../src/types/cluster";

describe("ReleaseClusterService", () => {
  it("should group flat releases into distinct clusters by group, quality and lang", () => {
    const releases: AnimeRelease[] = [
      {
        rawTitle: "【喵萌奶茶屋】[葬送的芙莉莲][01][1080p][简日双语]",
        magnet: "magnet:?xt=urn:btih:11111",
        group: "喵萌奶茶屋",
        episodes: [1],
        isBatch: false,
        quality: "1080p",
        lang: "简日双语",
        size: 500 * 1024 * 1024,
      },
      {
        rawTitle: "【喵萌奶茶屋】[葬送的芙莉莲][02][1080p][简日双语]",
        magnet: "magnet:?xt=urn:btih:22222",
        group: "喵萌奶茶屋",
        episodes: [2],
        isBatch: false,
        quality: "1080p",
        lang: "简日双语",
        size: 500 * 1024 * 1024,
      },
      {
        rawTitle: "【LoliHouse】葬送的芙莉莲 01-28 [WebRip 1080p HEVC-10bit AAC SRTx2] [合集]",
        magnet: "magnet:?xt=urn:btih:33333",
        group: "LoliHouse",
        episodes: Array.from({ length: 28 }, (_, i) => i + 1),
        isBatch: true,
        quality: "1080p",
        lang: "简繁内封",
        size: 14 * 1024 * 1024 * 1024,
      },
      {
        rawTitle: "【Lilith-Raws】葬送的芙莉莲 01 [2160p 4K]",
        magnet: "magnet:?xt=urn:btih:44444",
        group: "Lilith-Raws",
        episodes: [1],
        isBatch: false,
        quality: "2160p",
        lang: "简繁",
        size: 1500 * 1024 * 1024,
      },
    ];

    const clusters = ReleaseClusterService.clusterReleases(releases);

    expect(clusters.length).toBe(3);
    const loliCluster = clusters.find((c) => c.groupName === "LoliHouse");
    expect(loliCluster).toBeDefined();
    expect(loliCluster?.isBatch).toBe(true);
    expect(loliCluster?.episodeCount).toBe(28);

    const miaoCluster = clusters.find((c) => c.groupName === "喵萌奶茶屋");
    expect(miaoCluster).toBeDefined();
    expect(miaoCluster?.episodeCount).toBe(2);

    const lilithCluster = clusters.find((c) => c.groupName === "Lilith-Raws");
    expect(lilithCluster).toBeDefined();
    expect(lilithCluster?.quality).toBe("2160p");
  });

  it("should render cluster selection card and episode picker without errors", () => {
    const mockSession: SearchSessionData = {
      sessionId: "s_test_123",
      animeName: "芙莉莲",
      officialTitle: "葬送的芙莉莲",
      season: 1,
      createdAt: Date.now(),
      clusters: [
        {
          clusterId: "c0",
          groupName: "喵萌奶茶屋",
          quality: "1080p",
          lang: "简日双语",
          isBatch: false,
          episodeCount: 2,
          totalSizeFormatted: "1.0 GB",
          releases: [
            {
              rawTitle: "【喵萌奶茶屋】[葬送的芙莉莲][01][1080p]",
              magnet: "magnet:?xt=urn:btih:111",
              group: "喵萌奶茶屋",
              episodes: [1],
              isBatch: false,
              quality: "1080p",
              lang: "简日双语",
            },
            {
              rawTitle: "【喵萌奶茶屋】[葬送的芙莉莲][02][1080p]",
              magnet: "magnet:?xt=urn:btih:222",
              group: "喵萌奶茶屋",
              episodes: [2],
              isBatch: false,
              quality: "1080p",
              lang: "简日双语",
            },
          ],
        },
      ],
    };

    const card = renderClusterSelectionCard(mockSession);
    expect(card.text).toContain("葬送的芙莉莲");
    expect(card.text).toContain("喵萌奶茶屋");
    expect(card.inline_keyboard.length).toBeGreaterThan(0);

    const epPicker = renderEpisodePicker(mockSession, "c0");
    expect(epPicker.text).toContain("自定义选集下载");
    expect(epPicker.inline_keyboard.length).toBeGreaterThan(0);
  });

  it("should preserve unnumbered movie/OVA releases and prefer higher vN versions within a cluster", () => {
    const releases: AnimeRelease[] = [
      {
        rawTitle: "【喵萌奶茶屋】[某剧场版][1080p][简日双语]",
        magnet: "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        group: "喵萌奶茶屋",
        episodes: [],
        isBatch: false,
        quality: "1080p",
        lang: "CHS",
        size: 3 * 1024 * 1024 * 1024,
      },
      {
        rawTitle: "【LoliHouse】[某番][01][1080p][CHS]",
        magnet: "magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        group: "LoliHouse",
        episodes: [1],
        isBatch: false,
        quality: "1080p",
        lang: "CHS",
        size: 500 * 1024 * 1024,
      },
      {
        rawTitle: "【LoliHouse】[某番][01v2][1080p][CHS]",
        magnet: "magnet:?xt=urn:btih:cccccccccccccccccccccccccccccccccccccccc",
        group: "LoliHouse",
        episodes: [1],
        isBatch: false,
        quality: "1080p",
        lang: "CHS",
        size: 520 * 1024 * 1024,
      },
    ];

    const clusters = ReleaseClusterService.clusterReleases(releases);
    const movieCluster = clusters.find((c) => c.groupName === "喵萌奶茶屋");
    expect(movieCluster?.releases).toHaveLength(1);
    expect(movieCluster?.episodeCount).toBe(1);

    const loliCluster = clusters.find((c) => c.groupName === "LoliHouse");
    expect(loliCluster?.releases).toHaveLength(1);
    expect(loliCluster?.releases[0].magnet).toBe(
      "magnet:?xt=urn:btih:cccccccccccccccccccccccccccccccccccccccc"
    );
  });

  it("should score releases using quality, langTag, version, known group, and user preferences", () => {
    const baseRelease: AnimeRelease = {
      rawTitle: "[Unknown] Test Anime - 01 [1080p][CHS]",
      magnet: "magnet:?xt=urn:btih:1111111111111111111111111111111111111111",
      group: "Unknown",
      episodes: [1],
      isBatch: false,
      quality: "1080p",
      lang: "CHS",
    };
    const v2Release: AnimeRelease = {
      ...baseRelease,
      rawTitle: "[Unknown] Test Anime - 01v2 [1080p][CHS]",
      magnet: "magnet:?xt=urn:btih:2222222222222222222222222222222222222222",
    };
    const chsJpRelease: AnimeRelease = {
      ...baseRelease,
      rawTitle: "[喵萌奶茶屋] Test Anime - 01 [1080p][简日双语]",
      group: "喵萌奶茶屋",
      lang: "CHS",
      langTag: "CHS_JP",
    };
    const chsChtRelease: AnimeRelease = {
      ...baseRelease,
      rawTitle: "[LoliHouse] Test Anime - 01 [1080p][简繁内封]",
      group: "LoliHouse",
      lang: "CHS",
      langTag: "CHS_CHT",
    };
    const cht4kRelease: AnimeRelease = {
      ...baseRelease,
      rawTitle: "[Unknown] Test Anime - 01 [2160p][繁日双语]",
      quality: "2160p",
      lang: "CHT",
      langTag: "CHT",
    };
    const hd720Release: AnimeRelease = {
      ...baseRelease,
      rawTitle: "[Unknown] Test Anime - 01 [720p][CHS]",
      quality: "720p",
    };

    // Base scores: 1080p (100) + CHS (40) = 140
    expect(ReleaseClusterService.scoreRelease(baseRelease)).toBe(140);
    // v2 bonus: +8
    expect(ReleaseClusterService.scoreRelease(v2Release)).toBe(148);
    expect(ReleaseClusterService.scoreRelease(v2Release)).toBeGreaterThan(
      ReleaseClusterService.scoreRelease(baseRelease)
    );
    // 1080p (100) + CHS_JP (50) + known group (40) = 190
    expect(ReleaseClusterService.scoreRelease(chsJpRelease)).toBe(190);
    // 1080p (100) + CHS_CHT (45) + known group (40) = 185
    expect(ReleaseClusterService.scoreRelease(chsChtRelease)).toBe(185);
    // 4K (95) + CHT (20) = 115
    expect(ReleaseClusterService.scoreRelease(cht4kRelease)).toBe(115);
    // 720p (60) + CHS (40) = 100
    expect(ReleaseClusterService.scoreRelease(hd720Release)).toBe(100);

    // Locked subgroup (+200) beats sticky lastSubgroup (+120); lastSubgroup ignored when subgroup is set
    expect(
      ReleaseClusterService.scoreRelease(chsJpRelease, {
        subgroup: "喵萌",
        lastSubgroup: "喵萌",
      })
    ).toBe(390);
    expect(
      ReleaseClusterService.scoreRelease(chsChtRelease, {
        lastSubgroup: "lolihouse",
      })
    ).toBe(305);
    expect(
      ReleaseClusterService.scoreRelease(chsChtRelease, {
        subgroup: "喵萌",
        lastSubgroup: "lolihouse",
      })
    ).toBe(185);

    // Preferred quality (+80) and preferred lang (+60)
    expect(
      ReleaseClusterService.scoreRelease(cht4kRelease, {
        preferredQuality: "4K",
        preferredLang: "CHT",
      })
    ).toBe(115 + 80 + 60);
    // CHS matches CHS, CHS_JP, CHS_CHT
    expect(ReleaseClusterService.scoreRelease(chsJpRelease, { preferredLang: "CHS" })).toBe(250);
    expect(ReleaseClusterService.scoreRelease(chsChtRelease, { preferredLang: "CHS" })).toBe(245);
    // CHT matches CHT and CHS_CHT, NOT CHS_JP
    expect(ReleaseClusterService.scoreRelease(chsChtRelease, { preferredLang: "CHT" })).toBe(245);
    expect(ReleaseClusterService.scoreRelease(chsJpRelease, { preferredLang: "CHT" })).toBe(190);
    // Exact CHS_JP / CHS_CHT match only exact tag
    expect(ReleaseClusterService.scoreRelease(chsJpRelease, { preferredLang: "CHS_JP" })).toBe(250);
    expect(ReleaseClusterService.scoreRelease(chsChtRelease, { preferredLang: "CHS_JP" })).toBe(185);
    expect(ReleaseClusterService.scoreRelease(chsChtRelease, { preferredLang: "CHS_CHT" })).toBe(245);
    expect(ReleaseClusterService.scoreRelease(baseRelease, { preferredLang: "CHS_CHT" })).toBe(140);
  });

  it("should format raw/empty lang codes into Chinese labels while preserving descriptive lang strings", () => {
    const releases: AnimeRelease[] = [
      {
        rawTitle: "【LoliHouse】[测试][01][1080p][简繁内封]",
        magnet: "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        group: "LoliHouse",
        episodes: [1],
        isBatch: false,
        quality: "1080p",
        lang: "CHS",
      },
      {
        rawTitle: "【LoliHouse】[测试][01][1080p][简日双语]",
        magnet: "magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        group: "LoliHouse",
        episodes: [1],
        isBatch: false,
        quality: "1080p",
        lang: "",
      },
      {
        rawTitle: "【桜都字幕组】[测试][01][1080p][繁日双语]",
        magnet: "magnet:?xt=urn:btih:cccccccccccccccccccccccccccccccccccccccc",
        group: "桜都字幕组",
        episodes: [1],
        isBatch: false,
        quality: "1080p",
        lang: "CHT",
      },
      {
        rawTitle: "【喵萌奶茶屋】[测试][01][1080p][简繁]",
        magnet: "magnet:?xt=urn:btih:dddddddddddddddddddddddddddddddddddddddd",
        group: "喵萌奶茶屋",
        episodes: [1],
        isBatch: false,
        quality: "1080p",
        lang: "简繁",
      },
    ];

    const clusters = ReleaseClusterService.clusterReleases(releases);
    expect(clusters.find((c) => c.lang === "简繁内封")).toBeDefined();
    expect(clusters.find((c) => c.lang === "简日双语")).toBeDefined();
    expect(clusters.find((c) => c.lang === "繁体")).toBeDefined();
    expect(clusters.find((c) => c.lang === "简繁")).toBeDefined();

    // Cluster ordering should score 简日双语 (CHS_JP, 50) higher than 简繁内封 (CHS_CHT, 45) for the same group/quality
    const loliClusters = clusters.filter((c) => c.groupName === "LoliHouse");
    expect(loliClusters).toHaveLength(2);
    expect(loliClusters[0].lang).toBe("简日双语");
    expect(loliClusters[1].lang).toBe("简繁内封");
  });
});

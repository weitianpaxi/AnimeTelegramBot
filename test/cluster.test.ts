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
});

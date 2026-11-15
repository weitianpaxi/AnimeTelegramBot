import { describe, expect, it, vi, afterEach } from "vitest";
import { searchAnimeResources } from "../src/services/aggregator";
import { MikanProvider } from "../src/services/providers/mikan";
import { DMHYProvider } from "../src/services/dmhy";
import { AnimeRelease } from "../src/types";

function makeRelease(overrides: Partial<AnimeRelease> = {}): AnimeRelease {
  return {
    rawTitle: "[Group] Anime - 01 [1080p]",
    magnet: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
    group: "Group",
    episodes: [1],
    isBatch: false,
    quality: "1080p",
    lang: "CHS",
    ...overrides,
  };
}

describe("Aggregator Service", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("queries BOTH Mikan and DMHY in auto mode and merges/deduplicates by magnet", async () => {
    const sharedMagnet = "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const mikanOnlyMagnet = "magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const dmhyOnlyMagnet = "magnet:?xt=urn:btih:cccccccccccccccccccccccccccccccccccccccc";

    const mikanSpy = vi
      .spyOn(MikanProvider.prototype, "search")
      .mockResolvedValue([
        makeRelease({ magnet: sharedMagnet, source: "mikan", size: 500 * 1024 * 1024, sizeFormatted: "500.0 MB" }),
        makeRelease({ magnet: mikanOnlyMagnet, episodes: [2], source: "mikan" }),
      ]);

    const dmhySpy = vi
      .spyOn(DMHYProvider.prototype, "search")
      .mockResolvedValue([
        makeRelease({ magnet: sharedMagnet.toUpperCase(), source: "dmhy" }),
        makeRelease({ magnet: dmhyOnlyMagnet, episodes: [3], source: "dmhy" }),
      ]);

    const res = await searchAnimeResources({
      name: "葬送的芙莉莲",
      source: "auto",
    });

    expect(mikanSpy).toHaveBeenCalledTimes(1);
    expect(dmhySpy).toHaveBeenCalledTimes(1);
    expect(res.releases).toHaveLength(3);
    expect(res.releases.map((r) => r.magnet.toLowerCase())).toEqual([
      sharedMagnet,
      mikanOnlyMagnet,
      dmhyOnlyMagnet,
    ]);
    // Keeps Mikan's richer metadata (with size) for the shared magnet
    expect(res.releases[0].size).toBe(500 * 1024 * 1024);
    expect(res.sourceKey).toBe("auto");
    expect(res.sourceUsed).toBe("蜜柑计划 + 动漫花园");
  });

  it("does not short-circuit before querying japaneseName even when primary Chinese name returns >= 5 results", async () => {
    const primaryReleases = Array.from({ length: 6 }, (_, idx) =>
      makeRelease({
        episodes: [idx + 1],
        magnet: `magnet:?xt=urn:btih:${String(idx + 1).repeat(40)}`,
        source: "mikan",
      })
    );
    const japaneseRelease = makeRelease({
      episodes: [7],
      magnet: "magnet:?xt=urn:btih:ffffffffffffffffffffffffffffffffffffffff",
      source: "mikan",
    });

    const mikanSpy = vi
      .spyOn(MikanProvider.prototype, "search")
      .mockImplementation(async (term: string) => {
        if (term === "中文作品名") return primaryReleases;
        if (term === "日本語タイトル") return [japaneseRelease];
        return [];
      });

    const dmhySpy = vi.spyOn(DMHYProvider.prototype, "search").mockResolvedValue([]);

    const res = await searchAnimeResources({
      name: "中文作品名",
      japaneseName: "日本語タイトル",
      rawQuery: "中文作品名",
      source: "auto",
    });

    expect(mikanSpy).toHaveBeenCalledWith("中文作品名", "");
    expect(mikanSpy).toHaveBeenCalledWith("日本語タイトル", "");
    expect(dmhySpy).toHaveBeenCalledWith("中文作品名", "");
    expect(dmhySpy).toHaveBeenCalledWith("日本語タイトル", "");
    expect(res.releases).toHaveLength(7);
    expect(res.releases.some((r) => r.episodes.includes(7))).toBe(true);
  });

  it("returns surviving provider results if the other provider rejects", async () => {
    vi.spyOn(MikanProvider.prototype, "search").mockRejectedValue(new Error("Mikan timeout"));
    vi.spyOn(DMHYProvider.prototype, "search").mockResolvedValue([
      makeRelease({
        magnet: "magnet:?xt=urn:btih:dddddddddddddddddddddddddddddddddddddddd",
        source: "dmhy",
      }),
    ]);

    const res = await searchAnimeResources({
      name: "Test Anime",
      source: "auto",
    });

    expect(res.releases).toHaveLength(1);
    expect(res.sourceKey).toBe("dmhy");
  });

  it("respects explicit mikan and dmhy source modes", async () => {
    const mikanSpy = vi.spyOn(MikanProvider.prototype, "search").mockResolvedValue([
      makeRelease({ source: "mikan" }),
    ]);
    const dmhySpy = vi.spyOn(DMHYProvider.prototype, "search").mockResolvedValue([
      makeRelease({ source: "dmhy" }),
    ]);

    const mikanOnly = await searchAnimeResources({ name: "Test", source: "mikan" });
    expect(mikanOnly.sourceKey).toBe("mikan");
    expect(mikanSpy).toHaveBeenCalledTimes(1);
    expect(dmhySpy).not.toHaveBeenCalled();

    vi.clearAllMocks();

    const dmhyOnly = await searchAnimeResources({ name: "Test", source: "dmhy" });
    expect(dmhyOnly.sourceKey).toBe("dmhy");
    expect(dmhySpy).toHaveBeenCalledTimes(1);
    expect(mikanSpy).not.toHaveBeenCalled();
  });
});

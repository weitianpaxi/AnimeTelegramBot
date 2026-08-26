import { describe, expect, it } from "vitest";
import { AnimeRelease } from "../src/types/anime";

describe("Subscription Scheduler Diff Logic", () => {
  it("should extract only newly aired episodes and filter out already downloaded ones", () => {
    const downloadedEpisodes = [1, 2];

    const releases: AnimeRelease[] = [
      {
        rawTitle: "[Mikan] 葬送的芙莉莲 - 01 [1080p].mkv",
        magnet: "magnet:?xt=urn:btih:11111",
        group: "喵萌奶茶屋",
        episodes: [1],
        isBatch: false,
        quality: "1080p",
        lang: "CHS",
      },
      {
        rawTitle: "[Mikan] 葬送的芙莉莲 - 02 [1080p].mkv",
        magnet: "magnet:?xt=urn:btih:22222",
        group: "喵萌奶茶屋",
        episodes: [2],
        isBatch: false,
        quality: "1080p",
        lang: "CHS",
      },
      {
        rawTitle: "[Mikan] 葬送的芙莉莲 - 03 [1080p].mkv",
        magnet: "magnet:?xt=urn:btih:33333",
        group: "喵萌奶茶屋",
        episodes: [3],
        isBatch: false,
        quality: "1080p",
        lang: "CHS",
      },
      {
        rawTitle: "[Mikan] 葬送的芙莉莲 - 03 [720p].mp4",
        magnet: "magnet:?xt=urn:btih:44444",
        group: "喵萌奶茶屋",
        episodes: [3],
        isBatch: false,
        quality: "720p",
        lang: "CHS",
      },
    ];

    const newEpisodesMap = new Map<number, AnimeRelease>();

    for (const item of releases) {
      if (item.isBatch || !item.episodes || item.episodes.length === 0) continue;
      const ep = item.episodes[0];
      if (downloadedEpisodes.includes(ep)) continue;

      if (!newEpisodesMap.has(ep)) {
        newEpisodesMap.set(ep, item);
      }
    }

    const newEpisodes = Array.from(newEpisodesMap.values()).sort(
      (a, b) => (a.episodes[0] || 0) - (b.episodes[0] || 0)
    );

    expect(newEpisodes.length).toBe(1);
    expect(newEpisodes[0].episodes[0]).toBe(3);
    expect(newEpisodes[0].magnet).toBe("magnet:?xt=urn:btih:33333");
  });
});

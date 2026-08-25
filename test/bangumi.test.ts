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

  it("should return null for empty search keyword", async () => {
    const res = await BangumiService.matchAnime("");
    expect(res).toBeNull();
  });
});

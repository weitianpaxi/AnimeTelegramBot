import { describe, expect, it, vi } from "vitest";
import { MikanProvider, formatBytes, parseMikanRssXml } from "../src/services/providers/mikan";

describe("Mikan Project RSS Parser", () => {
  const sampleMikanXml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:torrent="https://mikanani.me/0.1/">
  <channel>
    <title>Mikan Project - Search</title>
    <item>
      <guid isPermaLink="false">[LoliHouse] 猫与龙 / Neko to Ryuu - 01 [WebRip 1080p HEVC-10bit AAC][简繁内封字幕]</guid>
      <link>https://mikanani.me/Home/Episode/cf5635dde61796e8afbdacfb23e346b2f488dd43</link>
      <title>[LoliHouse] 猫与龙 / Neko to Ryuu - 01 [WebRip 1080p HEVC-10bit AAC][简繁内封字幕]</title>
      <description>[LoliHouse] 猫与龙 / Neko to Ryuu - 01 [WebRip 1080p HEVC-10bit AAC][简繁内封字幕][683.53 MB]</description>
      <torrent xmlns="https://mikanani.me/0.1/">
        <link>https://mikanani.me/Home/Episode/cf5635dde61796e8afbdacfb23e346b2f488dd43</link>
        <contentLength>716733184</contentLength>
        <pubDate>2026-06-29T20:49:27.558</pubDate>
      </torrent>
      <enclosure type="application/x-bittorrent" length="716733184" url="https://mikanani.me/Download/20260629/cf5635dde61796e8afbdacfb23e346b2f488dd43.torrent" />
    </item>
    <item>
      <guid isPermaLink="false">[LoliHouse] 猫与龙 / Neko to Ryuu - 02 [WebRip 1080p HEVC-10bit AAC][简繁内封字幕]</guid>
      <link>https://mikanani.me/Home/Episode/5f99c5943ef1c2adbff40da042d4f9fff34458ac</link>
      <title>[LoliHouse] 猫与龙 / Neko to Ryuu - 02 [WebRip 1080p HEVC-10bit AAC][简繁内封字幕]</title>
      <description>[LoliHouse] 猫与龙 / Neko to Ryuu - 02 [WebRip 1080p HEVC-10bit AAC][简繁内封字幕][713.51 MB]</description>
      <torrent xmlns="https://mikanani.me/0.1/">
        <link>https://mikanani.me/Home/Episode/5f99c5943ef1c2adbff40da042d4f9fff34458ac</link>
        <contentLength>748169472</contentLength>
        <pubDate>2026-07-05T14:48:35.393</pubDate>
      </torrent>
      <enclosure type="application/x-bittorrent" length="748169472" url="https://mikanani.me/Download/20260705/5f99c5943ef1c2adbff40da042d4f9fff34458ac.torrent" />
    </item>
  </channel>
</rss>`;

  it("should correctly parse items and extract exact SHA1 magnets from Mikan RSS", () => {
    const items = parseMikanRssXml(sampleMikanXml);
    expect(items).toHaveLength(2);

    expect(items[0].episodes).toEqual([1]);
    expect(items[0].magnet).toBe("magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd43");
    expect(items[0].size).toBe(716733184);
    expect(items[0].sizeFormatted).toBe("683.5 MB");
    expect(items[0].source).toBe("mikan");

    expect(items[1].episodes).toEqual([2]);
    expect(items[1].magnet).toBe("magnet:?xt=urn:btih:5f99c5943ef1c2adbff40da042d4f9fff34458ac");
  });

  it("should format bytes properly", () => {
    expect(formatBytes(0)).toBe("");
    expect(formatBytes(1024 * 1024 * 500)).toBe("500.0 MB");
    expect(formatBytes(1024 * 1024 * 1024 * 2.5)).toBe("2.50 GB");
  });

  it("should filter by subgroup in Mikan", () => {
    const items = parseMikanRssXml(sampleMikanXml, "LoliHouse");
    expect(items).toHaveLength(2);

    const nonExistent = parseMikanRssXml(sampleMikanXml, "喵萌奶茶屋");
    expect(nonExistent).toHaveLength(0);
  });

  it("should keep all subgroups, qualities, batches, and single episodes deduped only by magnet", () => {
    const multiXml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:torrent="https://mikanani.me/0.1/">
  <channel>
    <item>
      <link>https://mikanani.me/Home/Episode/1111111111111111111111111111111111111111</link>
      <title>[LoliHouse] 猫与龙 - 01 [1080p][简繁内封]</title>
    </item>
    <item>
      <link>https://mikanani.me/Home/Episode/2222222222222222222222222222222222222222</link>
      <title>[LoliHouse] 猫与龙 - 01-12 [1080p][合集]</title>
    </item>
    <item>
      <link>https://mikanani.me/Home/Episode/3333333333333333333333333333333333333333</link>
      <title>[喵萌奶茶屋] 猫与龙 - 01 [4K 2160p][繁日双语]</title>
    </item>
    <item>
      <link>https://mikanani.me/Home/Episode/1111111111111111111111111111111111111111</link>
      <title>[LoliHouse] 猫与龙 - 01 [1080p][简繁内封] dup</title>
    </item>
  </channel>
</rss>`;

    const items = parseMikanRssXml(multiXml);
    expect(items).toHaveLength(3);
    expect(items.some((i) => !i.isBatch && i.group === "LoliHouse")).toBe(true);
    expect(items.some((i) => i.isBatch && i.episodes.length === 12)).toBe(true);
    expect(items.some((i) => i.group === "喵萌奶茶屋" && i.quality === "4K" && i.lang === "CHT")).toBe(true);
  });

  it("should pass an AbortSignal timeout when fetching Mikan RSS", async () => {
    const originalFetch = global.fetch;
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => sampleMikanXml,
    });
    global.fetch = mockFetch as any;

    try {
      const provider = new MikanProvider();
      const results = await provider.search("猫与龙");
      expect(results).toHaveLength(2);
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining("mikanani.me"),
        expect.objectContaining({
          signal: expect.any(AbortSignal),
        })
      );
    } finally {
      global.fetch = originalFetch;
    }
  });
});

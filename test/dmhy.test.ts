import { describe, expect, it, vi } from "vitest";
import { parseDmhyRssXml, searchDMHY } from "../src/services/dmhy";

describe("DMHY RSS Parser & Deduplication", () => {
  const sampleXml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0">
  <channel>
    <title>DMHY RSS</title>
    <item>
      <title><![CDATA[【喵萌奶茶屋】[葬送的芙莉莲][01][1080p][简日双语]]]></title>
      <enclosure url="magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd41&amp;dn=ep1" length="1024" type="application/x-bittorrent" />
    </item>
    <item>
      <title><![CDATA[【喵萌奶茶屋】[葬送的芙莉莲][02][1080p][简日双语]]]></title>
      <enclosure url="magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd42&amp;dn=ep2" length="1024" type="application/x-bittorrent" />
    </item>
    <item>
      <title><![CDATA[【喵萌奶茶屋】[葬送的芙莉莲][01v2][1080p][简日双语]]]></title>
      <enclosure url="magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd49&amp;dn=ep1v2" length="1024" type="application/x-bittorrent" />
    </item>
    <item>
      <title><![CDATA[【喵萌奶茶屋】[葬送的芙莉莲][01][1080p][简日双语] (duplicate magnet)]]></title>
      <enclosure url="magnet:?xt=urn:btih:CF5635DDE61796E8AFBDACFB23E346B2F488DD41" length="1024" type="application/x-bittorrent" />
    </item>
    <item>
      <title><![CDATA[【千夏字幕组】[葬送的芙莉莲][01][1080p][繁日双语]]]></title>
      <enclosure url="magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd99" length="1024" type="application/x-bittorrent" />
    </item>
  </channel>
</rss>`;

  const sampleBatchXml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0">
  <channel>
    <title>DMHY RSS</title>
    <item>
      <title><![CDATA[【喵萌奶茶屋】[葬送的芙莉莲][01][1080p][简日双语]]]></title>
      <enclosure url="magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd41" length="1024" type="application/x-bittorrent" />
    </item>
    <item>
      <title><![CDATA[【喵萌奶茶屋】[葬送的芙莉莲][01-28全集][1080p][简日双语][合集]]]></title>
      <enclosure url="magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd28" length="1024" type="application/x-bittorrent" />
    </item>
  </channel>
</rss>`;

  it("should parse items, filter by subgroup, and deduplicate only by exact magnet", () => {
    const filtered = parseDmhyRssXml(sampleXml, "喵萌奶茶屋");

    // Keeps ep01, ep02, ep01v2 while deduping identical magnet
    expect(filtered.length).toBe(3);
    expect(filtered.map((r) => r.magnet)).toEqual([
      "magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd41",
      "magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd42",
      "magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd49",
    ]);

    // When subgroup is empty, keeps releases across all subgroups (喵萌奶茶屋 + 千夏字幕组)
    const allGroups = parseDmhyRssXml(sampleXml, "");
    expect(allGroups.length).toBe(4);
    expect(allGroups.some((r) => r.group === "千夏字幕组")).toBe(true);
  });

  it("should retain both batch and single episode releases without premature truncation", () => {
    const results = parseDmhyRssXml(sampleBatchXml, "喵萌奶茶屋");

    expect(results.length).toBe(2);
    expect(results.some((r) => !r.isBatch && r.episodes.includes(1))).toBe(true);
    const batch = results.find((r) => r.isBatch);
    expect(batch).toBeDefined();
    expect(batch?.episodes.length).toBe(28);
    expect(batch?.magnet).toBe("magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd28");
  });

  it("should pass an AbortSignal timeout when fetching DMHY RSS", async () => {
    const originalFetch = global.fetch;
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => sampleXml,
    });
    global.fetch = mockFetch as any;

    try {
      const results = await searchDMHY("葬送的芙莉莲");
      expect(results.length).toBe(4);
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining("share.dmhy.org"),
        expect.objectContaining({
          signal: expect.any(AbortSignal),
        })
      );
    } finally {
      global.fetch = originalFetch;
    }
  });
});

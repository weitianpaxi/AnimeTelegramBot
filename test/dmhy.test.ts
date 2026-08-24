import { describe, expect, it } from "vitest";
import { parseDmhyRssXml } from "../src/services/dmhy";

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

  it("should parse items, filter by subgroup, and deduplicate episodes", () => {
    const results = parseDmhyRssXml(sampleXml, "喵萌奶茶屋");

    expect(results.length).toBe(2);
    expect(results[0].episodes).toEqual([1]);
    expect(results[0].magnet).toBe("magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd41");
    expect(results[1].episodes).toEqual([2]);
    expect(results[1].magnet).toBe("magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd42");
  });

  it("should prioritize batch releases over single episodes when available", () => {
    const results = parseDmhyRssXml(sampleBatchXml, "喵萌奶茶屋");

    expect(results.length).toBe(1);
    expect(results[0].isBatch).toBe(true);
    expect(results[0].episodes.length).toBe(28);
    expect(results[0].magnet).toBe("magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd28");
  });
});

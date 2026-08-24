import { describe, expect, it } from "vitest";
import { parseTitle, cleanXmlString, cleanMagnet, base32ToHex } from "../src/utils/parser";

describe("Title Parser Utility", () => {
  it("should clean CDATA and HTML entities properly", () => {
    const raw = "<![CDATA[【喵萌奶茶屋】&amp;【千夏字幕组】&lt;测试&gt;]]>";
    expect(cleanXmlString(raw)).toBe("【喵萌奶茶屋】&【千夏字幕组】<测试>");
  });

  it("should convert 32-character Base32 hashes to 40-character Hex hashes", () => {
    const rawMagnet =
      "magnet:?xt=urn:btih:Z5LDLXPGC6LORL55VT5SHY2GWL2IRXKD&amp;dn=&amp;tr=http%3A%2F%2F104.143.10.186%3A8000%2Fannounce";
    const cleaned = cleanMagnet(rawMagnet);

    // Z5LDLXPGC6LORL55VT5SHY2GWL2IRXKD is Base32 -> cf5635dde61796e8afbdacfb23e346b2f488dd43 (40 Hex chars)
    expect(cleaned).toBe("magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd43");
    expect(cleaned.length).toBe("magnet:?xt=urn:btih:".length + 40);
  });

  it("should preserve standard 40-character Hex hashes", () => {
    const rawMagnet = "magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd43";
    expect(cleanMagnet(rawMagnet)).toBe("magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd43");
  });

  it("should extract subtitle group and 1080p quality from standard bracket format", () => {
    const title =
      "【喵萌奶茶屋】★01月新番★[葬送的芙莉莲 / Sousou no Frieren][28][1080p][简日双语][招募翻译校对]";
    const result = parseTitle(title);

    expect(result.group).toBe("喵萌奶茶屋");
    expect(result.quality).toBe("1080p");
    expect(result.lang).toBe("CHS");
    expect(result.isBatch).toBe(false);
    expect(result.episodes).toEqual([28]);
  });

  it("should extract 4K / 2160p resolution properly", () => {
    const title = "[Lilith-Raws] 鬼灭之刃 柱训练篇 - 08 [4K 2160p WEB-DL].mp4";
    const result = parseTitle(title);

    expect(result.group).toBe("Lilith-Raws");
    expect(result.quality).toBe("4K");
    expect(result.episodes).toEqual([8]);
    expect(result.isBatch).toBe(false);
  });

  it("should detect CHT traditional Chinese language", () => {
    const title = "【桜都字幕组】敗犬女主也太多了！ / Make Heroine ga Oosugiru! [01][1080p][繁日双语]";
    const result = parseTitle(title);

    expect(result.group).toBe("桜都字幕组");
    expect(result.lang).toBe("CHT");
    expect(result.episodes).toEqual([1]);
  });

  it("should correctly identify batch episode releases", () => {
    const title = "【千夏字幕组】[我心里危险的东西 第二季][01-13][1080p_HEVC][简繁内封][合集]";
    const result = parseTitle(title);

    expect(result.group).toBe("千夏字幕组");
    expect(result.isBatch).toBe(true);
    expect(result.episodes.length).toBe(13);
    expect(result.episodes[0]).toBe(1);
    expect(result.episodes[12]).toBe(13);
  });

  it("should parse EP prefix formats", () => {
    const title = "[NC-Raws] 无职转生 第二季 EP12 (B-Global 1920x1080 HEVC AAC MKV)";
    const result = parseTitle(title);

    expect(result.group).toBe("NC-Raws");
    expect(result.episodes).toEqual([12]);
    expect(result.isBatch).toBe(false);
  });

  it("should parse 第XX话 formats", () => {
    const title = "【爱恋字幕社】[间谍过家家 / SPY×FAMILY][第25话][1080P][MP4][简日双语]";
    const result = parseTitle(title);

    expect(result.group).toBe("爱恋字幕社");
    expect(result.episodes).toEqual([25]);
  });
});

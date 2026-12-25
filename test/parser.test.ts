import { describe, expect, it } from "vitest";
import {
  parseTitle,
  cleanXmlString,
  cleanMagnet,
  base32ToHex,
  evaluateFile,
  detectSubtitleLangTag,
  formatLangLabel,
  normalizeQuality,
  extractReleaseVersion,
} from "../src/utils/parser";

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

  it("should correctly classify junk non-media files", () => {
    expect(evaluateFile("最新发布页.url", 100)).toBe("junk");
    expect(evaluateFile("声明.txt", 500)).toBe("junk");
    expect(evaluateFile("index.html", 2000)).toBe("junk");
    expect(evaluateFile("download.torrent", 15000)).toBe("junk");
    expect(evaluateFile("setup.exe", 1024 * 1024)).toBe("junk");
    expect(evaluateFile("cover.jpg", 200 * 1024)).toBe("junk");
    expect(evaluateFile("preview.png", 300 * 1024)).toBe("junk");
  });

  it("should preserve valid subtitle files with size > 0", () => {
    expect(evaluateFile("[喵萌] 芙莉莲 01.ass", 80 * 1024)).toBe("keep_sub");
    expect(evaluateFile("movie.chs.srt", 45 * 1024)).toBe("keep_sub");
    expect(evaluateFile("empty.srt", 0)).toBe("junk");
  });

  it("should filter out small video files below 10MB as junk", () => {
    // 2 MB video ad
    expect(evaluateFile("promo.mp4", 2 * 1024 * 1024)).toBe("junk");
    // 8 MB dummy video
    expect(evaluateFile("episode.mkv", 8 * 1024 * 1024)).toBe("junk");
    // 15 MB clean anime CM without ad keywords -> keep
    expect(evaluateFile("Frieren_CM1.mp4", 15 * 1024 * 1024)).toBe("keep_video");
    // 500 MB normal anime episode -> keep
    expect(evaluateFile("[喵萌] 芙莉莲 01.mkv", 500 * 1024 * 1024)).toBe("keep_video");
  });

  it("should filter out suspicious sample videos with Traditional and Simplified Chinese ad keywords", () => {
    // Simplified Chinese ad keywords in 15MB video
    expect(evaluateFile("最新发布页_宣传.mp4", 15 * 1024 * 1024)).toBe("junk");
    expect(evaluateFile("解压密码_点击观看.mp4", 20 * 1024 * 1024)).toBe("junk");
    expect(evaluateFile("澳门赌场_福利.mp4", 18 * 1024 * 1024)).toBe("junk");

    // Traditional Chinese ad keywords in 15MB video
    expect(evaluateFile("最新發布頁_宣傳.mp4", 15 * 1024 * 1024)).toBe("junk");
    expect(evaluateFile("解壓密碼_點擊觀看.mp4", 20 * 1024 * 1024)).toBe("junk");
    expect(evaluateFile("澳門賭場_福利_儲值.mp4", 18 * 1024 * 1024)).toBe("junk");
    expect(evaluateFile("官方網址_推廣_註冊.mkv", 12 * 1024 * 1024)).toBe("junk");
    expect(evaluateFile("免費觀看_領券.mp4", 22 * 1024 * 1024)).toBe("junk");

    // English ad keywords
    expect(evaluateFile("sample.mp4", 15 * 1024 * 1024)).toBe("junk");
    expect(evaluateFile("movie_promo.mkv", 25 * 1024 * 1024)).toBe("junk");
  });

  it("should extract dn parameter from magnet uri", async () => {
    const { extractMagnetDn } = await import("../src/utils/parser");
    const m = "magnet:?xt=urn:btih:cc72a03add8668a39139bae6d0af0ed4d8577908&dn=[javdb.com]cjod-342-C.torrent";
    expect(extractMagnetDn(m)).toBe("[javdb.com]cjod-342-C.torrent");

    const mEncoded = "magnet:?xt=urn:btih:123&dn=%E6%B5%8B%E8%AF%95%E8%A7%86%E9%A2%91.mp4";
    expect(extractMagnetDn(mEncoded)).toBe("测试视频.mp4");

    expect(extractMagnetDn("magnet:?xt=urn:btih:123")).toBeUndefined();
  });

  it("should validate 40-char Hex SHA1 hashes in cleanMagnet and reject invalid magnets", () => {
    expect(cleanMagnet("magnet:?xt=urn:btih:short")).toBe("");
    expect(cleanMagnet(`magnet:?xt=urn:btih:${"Z".repeat(40)}`)).toBe("");
    expect(cleanMagnet(`magnet:?xt=urn:btih:${"1".repeat(32)}`)).toBe(""); // invalid Base32 chars
    expect(cleanMagnet("magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd4")).toBe(""); // 39 chars
    expect(cleanMagnet("magnet:?dn=nohash")).toBe("");
    expect(cleanMagnet("not-a-magnet-at-all")).toBe("");
    expect(cleanMagnet("")).toBe("");
  });

  it("should not misclassify Title X - YY, Steins;Gate 0 - 01, or dates [02-12] as batch releases", () => {
    const t1 = parseTitle("[SubGroup] Overlord 2 - 05 [1080p]");
    expect(t1.isBatch).toBe(false);
    expect(t1.episodes).toEqual([5]);

    const t1Bare = parseTitle("Title 2 - 05");
    expect(t1Bare.isBatch).toBe(false);
    expect(t1Bare.episodes).toEqual([5]);

    const tPart = parseTitle("[SubGroup] Title Part 2 - 05 [1080p]");
    expect(tPart.isBatch).toBe(false);
    expect(tPart.episodes).toEqual([5]);

    const tSeason = parseTitle("[SubGroup] Title Season 2 - 05 [1080p]");
    expect(tSeason.isBatch).toBe(false);
    expect(tSeason.episodes).toEqual([5]);

    const tSteins = parseTitle("Steins;Gate 0 - 01");
    expect(tSteins.isBatch).toBe(false);
    expect(tSteins.episodes).toEqual([1]);

    const tSteinsBracket = parseTitle("[Group] Steins;Gate 0 - 01 [1080p AAC 2.0]");
    expect(tSteinsBracket.isBatch).toBe(false);
    expect(tSteinsBracket.episodes).toEqual([1]);

    const tDateOnly = parseTitle("[Group] Some Anime [02-12] [1080p]");
    expect(tDateOnly.isBatch).toBe(false);
    expect(tDateOnly.episodes).toEqual([]);

    const tDateWithEp = parseTitle("[Group] Some Anime - 05 [02-12] [1080p]");
    expect(tDateWithEp.isBatch).toBe(false);
    expect(tDateWithEp.episodes).toEqual([5]);

    const tFullDate = parseTitle("[Group] Some Anime [2024-02-12] - 07 [1080p]");
    expect(tFullDate.isBatch).toBe(false);
    expect(tFullDate.episodes).toEqual([7]);

    const tFinal = parseTitle("[Group] Attack on Titan The Final Season - 01 [1080p]");
    expect(tFinal.isBatch).toBe(false);
    expect(tFinal.episodes).toEqual([1]);
  });

  it("should ignore technical tags such as AAC 2.0, DDP 5.1, and 10 bit during episode extraction", () => {
    const techOnly = parseTitle("[Group] Anime Movie [WebRip 1080p HEVC 10 bit DDP 5.1 AAC 2.0]");
    expect(techOnly.isBatch).toBe(false);
    expect(techOnly.episodes).toEqual([]);

    const techWithEp = parseTitle("[Group] Anime Title - 03 [1080p x265 10-bit DDP 5.1 AAC 2.0]");
    expect(techWithEp.isBatch).toBe(false);
    expect(techWithEp.episodes).toEqual([3]);

    const sxxexx = parseTitle("葬送的芙莉莲 S02E09 [1080p DDP 5.1].mkv");
    expect(sxxexx.isBatch).toBe(false);
    expect(sxxexx.episodes).toEqual([9]);

    const genuineBatch = parseTitle("[Group] Anime Title [13-24][1080p][AAC 2.0]");
    expect(genuineBatch.isBatch).toBe(true);
    expect(genuineBatch.episodes.length).toBe(12);
    expect(genuineBatch.episodes[0]).toBe(13);
    expect(genuineBatch.episodes[11]).toBe(24);
  });

  it("should detect fine-grained subtitle langTag and preserve backward-compatible lang in parseTitle", () => {
    expect(detectSubtitleLangTag("[LoliHouse] 某番 - 01 [1080p][简繁内封]")).toBe("CHS_CHT");
    expect(detectSubtitleLangTag("[LoliHouse] 某番 - 01 [1080p][简繁日内封]")).toBe("CHS_CHT");
    expect(detectSubtitleLangTag("[LoliHouse] 某番 - 01 [1080p][CHS_CHT]")).toBe("CHS_CHT");
    expect(detectSubtitleLangTag("[LoliHouse] 某番 - 01 [1080p][双语内封]")).toBe("CHS_CHT");
    expect(detectSubtitleLangTag("[喵萌奶茶屋] 某番 - 01 [1080p][简日双语]")).toBe("CHS_JP");
    expect(detectSubtitleLangTag("[喵萌奶茶屋] 某番 - 01 [1080p][JPSC]")).toBe("CHS_JP");
    expect(detectSubtitleLangTag("[桜都字幕组] 某番 - 01 [1080p][繁日双语]")).toBe("CHT");
    expect(detectSubtitleLangTag("[桜都字幕组] 某番 - 01 [1080p][JPTC]")).toBe("CHT");
    expect(detectSubtitleLangTag("[Group] 某番 - 01 [1080p][CHS]")).toBe("CHS");
    expect(detectSubtitleLangTag("[Group] 某番 - 01 [1080p][CHT]")).toBe("CHT");
    expect(detectSubtitleLangTag("[Group] 某番 - 01 [1080p][双语]")).toBe("CHS_JP");
    expect(detectSubtitleLangTag("[Group] 某番 - 01 [1080p]", "简繁内封")).toBe("CHS_CHT");

    const chsCht = parseTitle("[LoliHouse] 某番 - 01 [1080p][简繁内封]");
    expect(chsCht.lang).toBe("CHS");
    expect(chsCht.langTag).toBe("CHS_CHT");

    const chsChtJp = parseTitle("[LoliHouse] 某番 - 01 [1080p][简繁日内封]");
    expect(chsChtJp.lang).toBe("CHS");
    expect(chsChtJp.langTag).toBe("CHS_CHT");

    const chsJp = parseTitle("[喵萌奶茶屋] 某番 - 01 [1080p][简日双语]");
    expect(chsJp.lang).toBe("CHS");
    expect(chsJp.langTag).toBe("CHS_JP");

    const chtJp = parseTitle("[桜都字幕组] 某番 - 01 [1080p][繁日双语]");
    expect(chtJp.lang).toBe("CHT");
    expect(chtJp.langTag).toBe("CHT");
  });

  it("should format lang labels, normalize quality buckets, and extract release versions", () => {
    expect(formatLangLabel("CHS_JP")).toBe("简日双语");
    expect(formatLangLabel("CHS_CHT")).toBe("简繁内封");
    expect(formatLangLabel("CHS")).toBe("简体");
    expect(formatLangLabel("CHT")).toBe("繁体");
    expect(formatLangLabel("any")).toBe("不限");
    expect(formatLangLabel("  简繁  ")).toBe("简繁");
    expect(formatLangLabel("")).toBe("");
    expect(formatLangLabel(undefined)).toBe("");

    expect(normalizeQuality("2160p")).toBe("4K");
    expect(normalizeQuality("4K")).toBe("4K");
    expect(normalizeQuality("1080P")).toBe("1080p");
    expect(normalizeQuality("720p")).toBe("720p");
    expect(normalizeQuality("480p")).toBe("other");
    expect(normalizeQuality(undefined)).toBe("other");

    expect(extractReleaseVersion("[Group] Title - 01 [1080p]")).toBe(1);
    expect(extractReleaseVersion("[Group] Title - 01v2 [1080p]")).toBe(2);
    expect(extractReleaseVersion("[Group] Title - 12V3 [1080p]")).toBe(3);
  });
});

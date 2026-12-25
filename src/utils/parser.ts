import { AnimeRelease, ParsedTitleInfo, SubtitleLangTag } from "../types/anime";

/**
 * Formats byte size into human readable string (e.g. 500 MB, 1.4 GB).
 */
export function formatBytes(bytes?: number): string {
  if (!bytes || isNaN(bytes) || bytes <= 0) return "";
  const kb = bytes / 1024;
  const mb = kb / 1024;
  if (mb < 1024) {
    return `${mb.toFixed(1)} MB`;
  }
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

/**
 * Unescapes common HTML entities in XML RSS feeds.
 */
export function cleanXmlString(str: string): string {
  if (!str) return "";
  return str
    .replace(/<!\[CDATA\[(.*?)\]\]>/gi, "$1")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&apos;/gi, "'")
    .trim();
}

/**
 * Converts a Base32 encoded string (32 chars) to a 40-character Hex SHA1 string.
 */
export function base32ToHex(base32: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  let hex = "";

  const clean = base32.toUpperCase();
  for (let i = 0; i < clean.length; i++) {
    const val = alphabet.indexOf(clean.charAt(i));
    if (val === -1) continue;
    value = (value << 5) | val;
    bits += 5;
    if (bits >= 8) {
      const byte = (value >>> (bits - 8)) & 0xff;
      hex += byte.toString(16).padStart(2, "0");
      bits -= 8;
    }
  }
  return hex.toLowerCase();
}

/**
 * Cleans and normalizes magnet and resource URLs.
 * Converts 32-character Base32 hashes to standard 40-character Hex SHA1 hashes (required by 115 offline API).
 */
export function cleanMagnet(raw: string): string {
  if (!raw) return "";
  const unescaped = cleanXmlString(raw).trim();
  if (!unescaped) return "";

  if (unescaped.toLowerCase().startsWith("magnet:")) {
    const btihMatch = unescaped.match(/xt=urn:btih:([^&?#\s]+)/i);
    if (!btihMatch || !btihMatch[1]) {
      return "";
    }
    let hash = btihMatch[1].trim().replace(/=+$/, "");
    // If hash is 32-character Base32, convert to 40-character Hex
    if (hash.length === 32 && /^[a-z2-7]+$/i.test(hash)) {
      hash = base32ToHex(hash);
    }
    if (!/^[a-f0-9]{40}$/i.test(hash)) {
      return "";
    }
    return `magnet:?xt=urn:btih:${hash.toLowerCase()}`;
  }

  if (/^(https?|ftp|ed2k|thunder):\/\//i.test(unescaped)) {
    return unescaped;
  }

  return "";
}

/**
 * Extracts display name (dn parameter) from magnet URI if present.
 */
export function extractMagnetDn(raw: string): string | undefined {
  if (!raw) return undefined;
  const match = raw.match(/[?&]dn=([^&?#\s]+)/i);
  if (match && match[1]) {
    try {
      return decodeURIComponent(match[1].replace(/\+/g, " ")).trim();
    } catch {
      return match[1].trim();
    }
  }
  return undefined;
}

/**
 * Strips technical metadata (resolution, codec, audio channels, bit depth, dates/years,
 * season/part markers, and leading fansub group tag) prior to episode extraction.
 */
function stripTechnicalAndDateTags(
  title: string,
  groupMatch: RegExpMatchArray | null
): string {
  let s =
    groupMatch && !/^\d{1,3}(?:v\d)?$/i.test(groupMatch[1].trim())
      ? title.slice(groupMatch[0].length)
      : title;

  // 1. Dates and years (YYYY-MM-DD, YY-MM-DD, MM-DD-YYYY, YYYY-MM, YYYYMMDD, CJK dates, years)
  s = s.replace(
    /(?<![\d.])(?:(?:19|20)?\d{2}[-./](?:0?[1-9]|1[0-2])[-./](?:0?[1-9]|[12]\d|3[01])|(?:0?[1-9]|1[0-2])[-./](?:0?[1-9]|[12]\d|3[01])[-./](?:19|20)\d{2})(?![\d.])/g,
    " "
  );
  s = s.replace(/(?<![\d.])(?:19|20)\d{2}[-./](?:0?[1-9]|1[0-2])(?![\d.])/g, " ");
  s = s.replace(
    /(?<![a-zA-Z0-9])(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?![a-zA-Z0-9])/g,
    " "
  );
  s = s.replace(/(?:\d{4}年)?\d{1,2}月(?:新番)?(?:\d{1,2}日)?/g, " ");
  s = s.replace(/(?<![a-zA-Z0-9])(?:19|20)\d{2}年?(?![a-zA-Z0-9])/g, " ");

  // 2. Season / Part / Cour / Vol markers (preserve SxxExx)
  s = s.replace(/(?<![a-zA-Z0-9])(?:Season|Part|Cour)\s*\d{1,2}(?![a-zA-Z0-9])/gi, " ");
  s = s.replace(/(?<![a-zA-Z0-9])\d{1,2}(?:st|nd|rd|th)\s*Season(?![a-zA-Z0-9])/gi, " ");
  s = s.replace(/(?<![a-zA-Z0-9])S\d{1,2}(?![eE\d])/gi, " ");
  s = s.replace(/第\s*\d{1,2}\s*[季期部]/g, " ");
  s = s.replace(/(?<![a-zA-Z0-9])Vol\.?\s*\d{1,2}(?!\s*[-~～]\s*\d)(?![a-zA-Z0-9])/gi, " ");

  // 3. File sizes
  s = s.replace(
    /(?<![a-zA-Z0-9])\d+(?:\.\d+)?\s*(?:MB|GB|KB|MiB|GiB|KiB)(?![a-zA-Z0-9])/gi,
    " "
  );

  // 4. Resolutions & dimensions
  s = s.replace(/(?<![a-zA-Z0-9])\d{3,4}\s*[x×*]\s*\d{3,4}(?![a-zA-Z0-9])/gi, " ");
  s = s.replace(/(?<![a-zA-Z0-9])(?:2160|1440|1080|720|576|480|360)[piP](?![a-zA-Z0-9])/g, " ");
  s = s.replace(/(?<![a-zA-Z0-9])[248][kK](?![a-zA-Z0-9])/g, " ");

  // 5. Video codecs, bit depth, HDR, frame rates
  s = s.replace(
    /(?<![a-zA-Z0-9])(?:x264|x265|h\.?264|h\.?265|hevc|avc|av1|vp9|xvid|divx)(?![a-zA-Z0-9])/gi,
    " "
  );
  s = s.replace(/(?<![a-zA-Z0-9])(?:8|10|12)[\s\-_]*bits?(?![a-zA-Z0-9])/gi, " ");
  s = s.replace(/(?<![a-zA-Z0-9])(?:hi10p?|ma10p?|hdr10\+?|hdr|dovi|sdr)(?![a-zA-Z0-9])/gi, " ");
  s = s.replace(/(?<![a-zA-Z0-9])\d+(?:\.\d+)?\s*fps(?![a-zA-Z0-9])/gi, " ");

  // 6. Audio codecs, channel layouts, subtitle multipliers
  s = s.replace(
    /(?<![a-zA-Z0-9])(?:aac|ac3|eac3|e-ac-3|ddp|dd\+|dd|dts(?:-hd)?|flac|opus|mp3|alac|pcm|lpcm|truehd|atmos)(?:[\s\-_]*(?:\d+(?:\.\d+)?(?:ch)?|x\d+))?(?![a-zA-Z0-9])/gi,
    " "
  );
  s = s.replace(/(?<![\d.])(?:[1257]\.[01](?:ch)?|\dch)(?![a-zA-Z0-9.])/gi, " ");
  s = s.replace(/(?<![a-zA-Z0-9])(?:srt|ass|ssa|sub)x\d+(?![a-zA-Z0-9])/gi, " ");

  // 7. Release source & container tags (preserve trailing .ext)
  s = s.replace(
    /(?<![a-zA-Z0-9.])(?:web-?dl|web-?rip|bd-?rip|dvd-?rip|blu-?ray|hdtv|remux|raws?|mkv|mp4)(?![a-zA-Z0-9])/gi,
    " "
  );

  // 8. Collapse empty / punctuation-only brackets left after tag stripping
  s = s.replace(/[\[\(（【]\s*[-_,./+\s]*[\]\)）】]/g, " ");

  return s;
}

function matchLangTag(text: string): SubtitleLangTag | null {
  if (!text) return null;
  if (
    /简繁|繁简|CHS[\s&_/+~-]*CHT|CHT[\s&_/+~-]*CHS|GB[\s&_/+~-]*BIG5|BIG5[\s&_/+~-]*GB|简繁内封|简繁日|双语内封/i.test(
      text
    )
  ) {
    return "CHS_CHT";
  }
  if (/简日|中日|CHS[\s&_/+~-]*JP|GB[\s&_/+~-]*JP|JPSC/i.test(text)) {
    return "CHS_JP";
  }
  // Check 繁日 / JPTC before generic 双语 so [繁日双语] resolves to CHT
  if (/繁日|CHT|BIG5|繁体|繁中|HK|TW|JPTC/i.test(text)) {
    return "CHT";
  }
  if (/双语/i.test(text)) {
    return "CHS_JP";
  }
  return null;
}

/**
 * Detects fine-grained subtitle language tag from release title (with optional fallback language string).
 */
export function detectSubtitleLangTag(rawTitle: string, fallbackLang?: string): SubtitleLangTag {
  const titleMatch = matchLangTag(rawTitle || "");
  if (titleMatch) return titleMatch;

  if (/\bCHS\b|简体|简中|\bGB\b/i.test(rawTitle || "")) {
    return "CHS";
  }

  const fallbackMatch = matchLangTag(fallbackLang || "");
  if (fallbackMatch) return fallbackMatch;

  return "CHS";
}

/**
 * Formats a SubtitleLangTag or preference string into a concise Chinese label.
 */
export function formatLangLabel(langTagOrStr?: string): string {
  const trimmed = (langTagOrStr || "").trim();
  if (!trimmed) return "";
  const upper = trimmed.toUpperCase();
  if (upper === "CHS_JP") return "简日双语";
  if (upper === "CHS_CHT") return "简繁内封";
  if (upper === "CHS") return "简体";
  if (upper === "CHT") return "繁体";
  if (upper === "ANY") return "不限";
  return trimmed;
}

/**
 * Normalizes a quality string into canonical buckets.
 */
export function normalizeQuality(quality?: string): "4K" | "1080p" | "720p" | "other" {
  const q = (quality || "").trim();
  if (/2160p|4k/i.test(q)) return "4K";
  if (/1080p/i.test(q)) return "1080p";
  if (/720p/i.test(q)) return "720p";
  return "other";
}

/**
 * Extracts release revision number (e.g. 01v2 -> 2). Defaults to 1.
 */
export function extractReleaseVersion(rawTitle: string): number {
  const match = (rawTitle || "").match(/\d{1,3}v(\d+)/i);
  return match ? parseInt(match[1], 10) : 1;
}

/**
 * Parses anime release title to extract subtitle group, quality, language, and episode numbers.
 */
export function parseTitle(rawTitle: string): ParsedTitleInfo {
  const title = cleanXmlString(rawTitle);

  // Extract Subtitle Group: e.g. 【喵萌奶茶屋】 or [Lilith-Raws]
  let group = "";
  const groupMatch = title.match(/^[【\[〔]([^】\]〕]+)[】\]〕]/);
  if (groupMatch) {
    group = groupMatch[1].trim();
  }

  // Extract Resolution / Quality
  let quality = "1080p";
  if (/2160[piP]?|4[kK]|3840x2160/i.test(title)) {
    quality = "4K";
  } else if (/720[piP]?|1280x720/i.test(title)) {
    quality = "720p";
  } else if (/1080[piP]?|1920x1080/i.test(title)) {
    quality = "1080p";
  }

  // Extract Language: langTag (fine-grained) + lang (backward-compatible CHS vs CHT)
  const langTag = detectSubtitleLangTag(title);
  const lang = langTag === "CHT" ? "CHT" : "CHS";

  let isBatch = false;
  const episodes: number[] = [];

  const stripped = stripTechnicalAndDateTags(title, groupMatch);
  let strippedForSingle = stripped;

  const hasTitleBatchKeyword =
    /(全集|合集|全\d+话|全\d+話|(?<![a-zA-Z])Complete(?![a-zA-Z])|(?<![a-zA-Z])Fin(?![a-zA-Z])|(?<![a-zA-Z])Batch(?![a-zA-Z]))/i.test(
      stripped
    );

  // 1. Check for batch episode patterns (e.g. 01-12, 01~24, 01～24, 01-24v2, [01-28全集])
  const batchCandidateRegex =
    /(?:^|[\[\s(（]|(?:第|EP|Ep|ep)\s*|(?<![a-zA-Z])E)(\d{1,3})\s*([-~～])\s*(\d{1,3})(?:v\d)?(\s*(?:话|話|集|全集|合集|END|Fin))?(?=$|[\]\s)）.\-_])/g;

  for (const m of stripped.matchAll(batchCandidateRegex)) {
    const fullMatch = m[0];
    const rawStart = m[1];
    const conn = m[2];
    const rawEnd = m[3];
    const suffix = (m[4] || "").trim();
    const start = parseInt(rawStart, 10);
    const end = parseInt(rawEnd, 10);

    if (!(start < end && end - start < 100)) {
      continue;
    }

    const offset = m.index ?? 0;
    const startIdxInMatch = fullMatch.indexOf(rawStart);
    const prefixSlice = fullMatch.slice(0, startIdxInMatch);
    const hasExplicitMarker =
      suffix.length > 0 || /(?:第|EP|E)\s*$/i.test(prefixSlice);
    const hasSpacesAroundDash = /\s[-~～]\s/.test(fullMatch);
    const isTilde = conn === "~" || conn === "～";

    // Prevent "Steins;Gate 0 - 01" or "0 - 01" from triggering batch mode
    if (
      start === 0 &&
      (end <= 1 || (!hasExplicitMarker && !hasTitleBatchKeyword && !isTilde))
    ) {
      continue;
    }

    // Prevent "Title 2 - 05" / "X - YY" where X is a single digit before " - YY" or unpadded X with padded 0Y
    if (
      rawStart.length === 1 &&
      conn === "-" &&
      !hasExplicitMarker &&
      !hasTitleBatchKeyword &&
      (hasSpacesAroundDash || /^0\d/.test(rawEnd))
    ) {
      continue;
    }

    // Prevent MM-DD dates like "[02-12]" from triggering batch mode
    if (
      conn === "-" &&
      !hasExplicitMarker &&
      !hasTitleBatchKeyword &&
      start >= 2 &&
      start <= 12 &&
      end <= 31
    ) {
      strippedForSingle =
        strippedForSingle.slice(0, offset + startIdxInMatch) +
        " ".repeat(fullMatch.length - startIdxInMatch) +
        strippedForSingle.slice(offset + fullMatch.length);
      continue;
    }

    if (
      conn === "-" &&
      !hasExplicitMarker &&
      !hasTitleBatchKeyword &&
      start === 1 &&
      end <= 31
    ) {
      const surrounding =
        stripped.slice(0, offset) + " " + stripped.slice(offset + fullMatch.length);
      const hasExplicitSingleEp =
        /(?:^|\s)-\s*\d{1,3}(?:v\d)?(?:\s|$|\[)|(?:第\s*\d{1,3}\s*(?:话|話|集)|(?<![a-zA-Z])(?:EP|Episode)\s*\d{1,3})/i.test(
          surrounding
        );
      if (hasExplicitSingleEp) {
        strippedForSingle =
          strippedForSingle.slice(0, offset + startIdxInMatch) +
          " ".repeat(fullMatch.length - startIdxInMatch) +
          strippedForSingle.slice(offset + fullMatch.length);
        continue;
      }
    }

    isBatch = true;
    for (let i = start; i <= end; i++) {
      episodes.push(i);
    }
    break;
  }

  // 2. Check for keywords indicating batch/complete series if not matched above
  if (!isBatch && hasTitleBatchKeyword) {
    isBatch = true;
  }

  // 3. If not a batch, attempt to match single episode number
  if (!isBatch) {
    // Priority 1: S01E05 / 第01话 / EP12 / E01
    const explicitMatch =
      strippedForSingle.match(/S\d{1,2}E(\d{1,3})(?:v\d)?(?![a-zA-Z0-9])/i) ||
      strippedForSingle.match(
        /(?<![a-zA-Z0-9])(?:第\s*(\d{1,3})\s*(?:话|話|集)|(?:Episode|EP|Ep|ep)\s*\.?\s*(\d{1,3})(?:v\d)?)(?![a-zA-Z0-9])/i
      ) ||
      strippedForSingle.match(/(?<![a-zA-Z])E(\d{1,3})(?:v\d)?(?![a-zA-Z0-9])/i);

    // Priority 2: " - 05" / "- 01"
    const dashMatch = strippedForSingle.match(
      /(?:^|\s)-\s*(\d{1,3})(?:v\d)?(?:\s*(?:话|話|集|END|完))?(?=$|[\s\[\](（.)）,_\-])/i
    );

    // Priority 3: "[01]" / "(05)" / "[28]"
    const bracketMatch = strippedForSingle.match(
      /[\[\(（【]\s*(\d{1,3})(?:v\d)?(?:\s*(?:话|話|集|END|完))?\s*[\]\)）】]/i
    );

    // Priority 4: "Title 01.mkv" or zero-padded trailing "Title 05 [lang]"
    const extMatch = strippedForSingle.match(
      /(?:^|[\s._\-])(\d{1,3})(?:v\d)?(?:\s*(?:END|完))?\.(?:mp4|mkv|avi|mov|wmv|flv|webm|m4v|ts|rmvb|ass|srt|ssa|vtt)$/i
    );
    const bareZeroPaddedMatch = strippedForSingle.match(
      /(?:^|[\s._])(\d{2,3})(?:v\d)?(?:\s*(?:END|完))?(?=$|[\s\[])/i
    );

    const matchedStr =
      explicitMatch?.[1] ||
      explicitMatch?.[2] ||
      dashMatch?.[1] ||
      bracketMatch?.[1] ||
      extMatch?.[1] ||
      bareZeroPaddedMatch?.[1];

    if (matchedStr) {
      const epNum = parseInt(matchedStr, 10);
      if (!isNaN(epNum)) {
        episodes.push(epNum);
      }
    }
  }

  return {
    rawTitle: title,
    group,
    quality,
    lang,
    langTag,
    isBatch,
    episodes,
  };
}

// 1. Video extension whitelist
export const ALLOWED_VIDEO_EXTS = new Set([
  ".mp4",
  ".mkv",
  ".avi",
  ".mov",
  ".wmv",
  ".flv",
  ".webm",
  ".ts",
  ".m2ts",
  ".iso",
  ".rmvb",
  ".m4v",
]);

// 2. Subtitle extension whitelist
export const ALLOWED_SUBTITLE_EXTS = new Set([
  ".srt",
  ".ass",
  ".ssa",
  ".sub",
  ".vtt",
  ".idx",
]);

// 3. Minimum valid video size (10 MB = 10 * 1024 * 1024 bytes)
export const MIN_VALID_VIDEO_SIZE = 10 * 1024 * 1024;

// 4. Upper bound for suspicious small sample video files (30 MB)
export const SAMPLE_SUSPICIOUS_VIDEO_SIZE = 30 * 1024 * 1024;

// 5. Traditional & Simplified Chinese + English/Pinyin ad filename regex
export const AD_FILENAME_REGEX =
  /(?:^|[._\-\s\[【(])(sample|promo|preview|trailer|teaser|ad|advertisement|thz|thz\.la|sis001|t66y|18p2p|javbus|sehuatang|91porn|fuli|bocai|aomen|广告|廣告|宣传|宣傳|招募|发布页|發布頁|發佈頁|最新地址|防封|解压密码|解壓密碼|点击观看|點擊觀看|加群|代充|福利|体验|體驗|首发|首發|扫码|掃碼|发卡|發卡|菠菜|博彩|澳门|澳門|赌场|賭場|充值|儲值|引流|免费观看|免費觀看|优惠|優惠|推广|推廣|注册|註冊|领券|領券|永久地址|官方网址|官方網址)(?:[._\-\s\]】)]|$)/i;

export type FileEvaluationResult = "keep_video" | "keep_sub" | "junk";

/**
 * Evaluates whether a file should be preserved (video/subtitle) or deleted as junk/ad.
 */
export function evaluateFile(fileName: string, sizeBytes?: number): FileEvaluationResult {
  const cleanName = cleanXmlString(fileName).trim();
  const match = cleanName.toLowerCase().match(/\.([a-z0-9]+)$/);
  if (!match) return "junk";

  const ext = `.${match[1]}`;
  const size = typeof sizeBytes === "number" && !isNaN(sizeBytes) ? sizeBytes : 0;

  // 1. Subtitles: keep if non-empty (size > 0 or size not provided)
  if (ALLOWED_SUBTITLE_EXTS.has(ext)) {
    return sizeBytes !== undefined && size === 0 ? "junk" : "keep_sub";
  }

  // 2. Videos: check size and ad heuristics
  if (ALLOWED_VIDEO_EXTS.has(ext)) {
    // If size is provided and less than 10 MB, it is a junk/ad placeholder
    if (sizeBytes !== undefined && size < MIN_VALID_VIDEO_SIZE) {
      return "junk";
    }
    // If size is between 10 MB and 30 MB and matches ad keywords, it is an ad/sample
    if (sizeBytes !== undefined && size < SAMPLE_SUSPICIOUS_VIDEO_SIZE && AD_FILENAME_REGEX.test(cleanName)) {
      return "junk";
    }
    // If size is not provided but matches obvious ad keywords
    if (sizeBytes === undefined && AD_FILENAME_REGEX.test(cleanName)) {
      return "junk";
    }
    return "keep_video";
  }

  // 3. All other extensions are junk
  return "junk";
}

/**
 * Filters parsed releases by optional subgroup keyword and deduplicates by exact magnet hash.
 */
export function filterAndDedupeReleases(
  items: AnimeRelease[],
  subgroup: string = ""
): AnimeRelease[] {
  let filtered = items;
  if (subgroup) {
    const lowerSub = subgroup.toLowerCase();
    filtered = items.filter(
      (it) =>
        it.rawTitle.toLowerCase().includes(lowerSub) ||
        it.group.toLowerCase().includes(lowerSub)
    );
  }

  const seenMagnets = new Set<string>();
  const result: AnimeRelease[] = [];
  for (const item of filtered) {
    const key = item.magnet.toLowerCase();
    if (!key || seenMagnets.has(key)) continue;
    seenMagnets.add(key);
    result.push(item);
  }
  return result;
}


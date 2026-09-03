import { ParsedTitleInfo } from "../types/anime";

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

  if (unescaped.toLowerCase().startsWith("magnet:")) {
    const btihMatch = unescaped.match(/xt=urn:btih:([^&?#\s]+)/i);
    if (btihMatch && btihMatch[1]) {
      let hash = btihMatch[1].trim().replace(/=+$/, "");
      // If hash is 32-character Base32, convert to 40-character Hex
      if (hash.length === 32 && /^[a-z2-7]+$/i.test(hash)) {
        hash = base32ToHex(hash);
      }
      return `magnet:?xt=urn:btih:${hash.toLowerCase()}`;
    }
  }

  return unescaped;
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

  // Extract Language: CHT vs CHS
  const lang = /繁日|CHT|BIG5|繁体|繁中|HK|TW/i.test(title) ? "CHT" : "CHS";

  let isBatch = false;
  const episodes: number[] = [];

  // 1. Check for batch episode patterns (e.g. 01-12, 01~24, 01～24, 01-24v2, [01-28全集])
  const batchMatch = title.match(
    /[\[\s(（]?(\d{1,3})\s*[-~～]\s*(\d{1,3})(?:v\d)?(?:\s*(?:话|話|集|全集|合集|END|Fin))?[\]\s)）]?/
  );
  if (batchMatch) {
    const start = parseInt(batchMatch[1], 10);
    const end = parseInt(batchMatch[2], 10);
    if (start < end && end - start < 100) {
      isBatch = true;
      for (let i = start; i <= end; i++) {
        episodes.push(i);
      }
    }
  }

  // 2. Check for keywords indicating batch/complete series if not matched above
  if (!isBatch && /(全集|合集|全\d+话|全\d+話|Complete|Fin)/i.test(title)) {
    isBatch = true;
  }

  // 3. If not a batch, attempt to match single episode number
  if (!isBatch) {
    // Matches: [01], 第01话/集, EP01, E01, - 01, [01v2]
    const singleMatch =
      title.match(/(?:第|EP|E|Ep|ep)\s*(\d{1,3})\s*(?:话|話|集|v\d)?/i) ||
      title.match(/[\[\s\-_](\d{1,3})(?:v\d)?[\]\s._](?:END|完)?(?:\.mp4|\.mkv|\.avi|\[|$)/i) ||
      title.match(/(?:^|\s)-?\s*(\d{1,3})(?:v\d)?\s*(?:\[|\.|\s|$)/);

    if (singleMatch && singleMatch[1]) {
      const epNum = parseInt(singleMatch[1], 10);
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


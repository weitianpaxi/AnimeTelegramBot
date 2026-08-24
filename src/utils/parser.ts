import { ParsedTitleInfo } from "../types/anime";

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
 * Cleans and normalizes magnet and resource URLs.
 * Eliminates invalid HTML entities (&amp;) and extracts clean BTIH hash.
 */
export function cleanMagnet(raw: string): string {
  if (!raw) return "";
  const unescaped = cleanXmlString(raw).trim();

  // If it's a magnet link, extract the clean BTIH hash to prevent URL encoding / tracker errors
  if (unescaped.toLowerCase().startsWith("magnet:")) {
    const btihMatch = unescaped.match(/xt=urn:btih:([^&?#\s]+)/i);
    if (btihMatch && btihMatch[1]) {
      return `magnet:?xt=urn:btih:${btihMatch[1]}`;
    }
  }

  return unescaped;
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

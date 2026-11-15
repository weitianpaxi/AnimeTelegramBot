import { API_ENDPOINTS, DEFAULT_USER_AGENT } from "../config/constants";
import { AnimeProvider, AnimeRelease } from "../types";
import {
  cleanMagnet,
  cleanXmlString,
  filterAndDedupeReleases,
  parseTitle,
} from "../utils/parser";

export class DMHYProvider implements AnimeProvider {
  readonly name = "dmhy";
  readonly displayName = "动漫花园 (DMHY)";

  async search(animeName: string, subgroup: string = ""): Promise<AnimeRelease[]> {
    return searchDMHY(animeName, subgroup);
  }
}

/**
 * Searches DMHY via RSS XML and parses/deduplicates anime releases.
 */
export async function searchDMHY(
  animeName: string,
  subgroup: string = ""
): Promise<AnimeRelease[]> {
  const query = `${animeName} ${subgroup}`.trim();
  const rssUrl = `${API_ENDPOINTS.DMHY_RSS}?keyword=${encodeURIComponent(query)}`;

  console.log(`[DMHY Search] Requesting RSS URL: ${rssUrl}`);

  try {
    const res = await fetch(rssUrl, {
      headers: {
        "User-Agent": DEFAULT_USER_AGENT,
        Accept: "application/rss+xml, application/xml, text/xml, */*",
      },
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      console.error(`[DMHY Search] RSS HTTP error ${res.status}: ${res.statusText}`);
      return [];
    }

    const text = await res.text();
    const parsed = parseDmhyRssXml(text, subgroup);
    console.log(`[DMHY Search] Query: "${query}", Parsed results count: ${parsed.length}`);
    return parsed;
  } catch (err) {
    console.error("[DMHY Search] Error querying DMHY:", err);
    return [];
  }
}

/**
 * Parses RSS XML text and applies filtering and episode deduplication.
 */
export function parseDmhyRssXml(
  xmlText: string,
  subgroup: string = ""
): AnimeRelease[] {
  const items: AnimeRelease[] = [];
  const itemBlocks = xmlText.match(/<item>[\s\S]*?<\/item>/gi) || [];

  for (const block of itemBlocks) {
    const titleMatch =
      block.match(/<title><!\[CDATA\[([\s\S]*?)\]\]><\/title>/i) ||
      block.match(/<title>([\s\S]*?)<\/title>/i);

    const magnetMatch =
      block.match(/url="(magnet:\?xt=[^"]+)"/i) ||
      block.match(/<enclosure[^>]+url="([^"]+)"/i) ||
      block.match(/href="(magnet:\?xt=[^"]+)"/i);

    const rawTitle = titleMatch ? titleMatch[1] : "";
    const rawMagnet = magnetMatch ? magnetMatch[1] : "";

    const title = cleanXmlString(rawTitle);
    const magnet = cleanMagnet(rawMagnet);

    if (magnet && title) {
      const parsed = parseTitle(title);
      items.push({
        ...parsed,
        magnet,
        source: "dmhy",
      });
    }
  }

  return filterAndDedupeReleases(items, subgroup);
}

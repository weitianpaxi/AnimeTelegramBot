import { API_ENDPOINTS, DEFAULT_USER_AGENT } from "../config/constants";
import { AnimeRelease } from "../types";
import { parseTitle } from "../utils/parser";

/**
 * Searches DMHY via RSS XML and parses/deduplicates anime releases.
 */
export async function searchDMHY(
  animeName: string,
  subgroup: string = ""
): Promise<AnimeRelease[]> {
  const query = `${animeName} ${subgroup}`.trim();
  const rssUrl = `${API_ENDPOINTS.DMHY_RSS}?keyword=${encodeURIComponent(query)}`;

  try {
    const res = await fetch(rssUrl, {
      headers: {
        "User-Agent": DEFAULT_USER_AGENT,
        Accept: "application/rss+xml, application/xml, text/xml, */*",
      },
    });

    if (!res.ok) {
      console.error(`DMHY RSS returned HTTP ${res.status}: ${res.statusText}`);
      return [];
    }

    const text = await res.text();
    return parseDmhyRssXml(text, subgroup);
  } catch (err) {
    console.error("Error searching DMHY:", err);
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

    const title = titleMatch ? (titleMatch[1] || "").trim() : "";
    const magnet = magnetMatch ? (magnetMatch[1] || "").trim() : "";

    if (magnet && title) {
      const parsed = parseTitle(title);
      items.push({
        ...parsed,
        magnet,
      });
    }
  }

  // Filter by subgroup keyword if provided
  let filtered = items;
  if (subgroup) {
    const lowerSub = subgroup.toLowerCase();
    filtered = items.filter(
      (it) =>
        it.rawTitle.toLowerCase().includes(lowerSub) ||
        it.group.toLowerCase().includes(lowerSub)
    );
  }

  if (filtered.length === 0) {
    return [];
  }

  // Priority 1: Check for batch packages
  const batches = filtered.filter((it) => it.isBatch && it.episodes.length > 0);
  if (batches.length > 0) {
    // Pick the batch package with the most episodes
    batches.sort((a, b) => b.episodes.length - a.episodes.length);
    return [batches[0]];
  }

  // Priority 2: Collect single episodes and deduplicate
  const epMap = new Map<number, AnimeRelease>();
  const unnumberedItems: AnimeRelease[] = [];

  for (const it of filtered) {
    if (it.episodes.length > 0) {
      const ep = it.episodes[0];
      if (!epMap.has(ep)) {
        epMap.set(ep, it);
      }
    } else {
      unnumberedItems.push(it);
    }
  }

  if (epMap.size > 0) {
    const sortedEps = Array.from(epMap.keys()).sort((a, b) => a - b);
    return sortedEps.map((ep) => epMap.get(ep)!);
  }

  // If no numbered episodes found, return filtered items (deduped by magnet)
  const seenMagnets = new Set<string>();
  const result: AnimeRelease[] = [];
  for (const it of filtered) {
    if (!seenMagnets.has(it.magnet)) {
      seenMagnets.add(it.magnet);
      result.push(it);
    }
  }

  return result;
}

import { API_ENDPOINTS, DEFAULT_USER_AGENT } from "../config/constants";
import { AnimeProvider, AnimeRelease } from "../types";
import { parseTitle, cleanXmlString, cleanMagnet } from "../utils/parser";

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
    console.log(`[DMHY Parse] Prioritizing batch release: "${batches[0].rawTitle}" (${batches[0].episodes.length} eps)`);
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
    const deduplicated = sortedEps.map((ep) => epMap.get(ep)!);
    console.log(`[DMHY Parse] Found single episodes: ${sortedEps.join(", ")}`);
    return deduplicated;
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

  console.log(`[DMHY Parse] Returning ${result.length} unnumbered releases`);
  return result;
}

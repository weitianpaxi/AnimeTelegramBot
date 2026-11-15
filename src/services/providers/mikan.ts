import { API_ENDPOINTS, DEFAULT_USER_AGENT } from "../../config/constants";
import { AnimeProvider, AnimeRelease } from "../../types";
import {
  cleanMagnet,
  cleanXmlString,
  filterAndDedupeReleases,
  formatBytes,
  parseTitle,
} from "../../utils/parser";

export { formatBytes };

export class MikanProvider implements AnimeProvider {
  readonly name = "mikan";
  readonly displayName = "蜜柑计划 (Mikan)";

  async search(animeName: string, subgroup: string = ""): Promise<AnimeRelease[]> {
    const query = `${animeName} ${subgroup}`.trim();
    const rssUrl = `${API_ENDPOINTS.MIKAN_SEARCH_RSS}?searchstr=${encodeURIComponent(query)}`;

    console.log(`[Mikan Search] Requesting RSS URL: ${rssUrl}`);

    try {
      const res = await fetch(rssUrl, {
        headers: {
          "User-Agent": DEFAULT_USER_AGENT,
          Accept: "application/rss+xml, application/xml, text/xml, */*",
        },
        signal: AbortSignal.timeout(8000),
      });

      if (!res.ok) {
        console.error(`[Mikan Search] HTTP ${res.status}: ${res.statusText}`);
        return [];
      }

      const text = await res.text();
      const parsed = parseMikanRssXml(text, subgroup);
      console.log(`[Mikan Search] Query: "${query}", Parsed results count: ${parsed.length}`);
      return parsed;
    } catch (err) {
      console.error("[Mikan Search] Error querying Mikan:", err);
      return [];
    }
  }
}

/**
 * Parses Mikan RSS XML text and extracts structured release items.
 */
export function parseMikanRssXml(
  xmlText: string,
  subgroup: string = ""
): AnimeRelease[] {
  const items: AnimeRelease[] = [];
  const itemBlocks = xmlText.match(/<item>[\s\S]*?<\/item>/gi) || [];

  for (const block of itemBlocks) {
    const titleMatch =
      block.match(/<title><!\[CDATA\[([\s\S]*?)\]\]><\/title>/i) ||
      block.match(/<title>([\s\S]*?)<\/title>/i);

    // Mikan provides hash in link URL (https://mikanani.me/Home/Episode/{hash}) or torrent enclosure
    const linkHashMatch = block.match(
      /<link>https?:\/\/mikanani\.me\/Home\/Episode\/([a-zA-Z0-9]+)<\/link>/i
    );
    const enclosureTorrentMatch = block.match(
      /<enclosure[^>]+url="https?:\/\/mikanani\.me\/Download\/[^/]+\/([a-zA-Z0-9]+)\.torrent"/i
    );
    const magnetMatch = block.match(/url="(magnet:\?xt=[^"]+)"/i);

    let magnet = "";
    if (magnetMatch) {
      magnet = cleanMagnet(magnetMatch[1]);
    } else if (linkHashMatch) {
      magnet = cleanMagnet(`magnet:?xt=urn:btih:${linkHashMatch[1]}`);
    } else if (enclosureTorrentMatch) {
      magnet = cleanMagnet(`magnet:?xt=urn:btih:${enclosureTorrentMatch[1]}`);
    }

    const lengthMatch =
      block.match(/<contentLength>(\d+)<\/contentLength>/i) ||
      block.match(/<enclosure[^>]+length="(\d+)"/i);

    const pubDateMatch =
      block.match(/<pubDate>([^<]+)<\/pubDate>/i) ||
      block.match(/<torrent:pubDate>([^<]+)<\/torrent:pubDate>/i);

    const rawTitle = titleMatch ? titleMatch[1] : "";
    const title = cleanXmlString(rawTitle);
    const size = lengthMatch ? parseInt(lengthMatch[1], 10) : undefined;
    const pubDate = pubDateMatch ? cleanXmlString(pubDateMatch[1]) : undefined;

    if (magnet && title) {
      const parsed = parseTitle(title);
      items.push({
        ...parsed,
        magnet,
        size,
        sizeFormatted: formatBytes(size),
        pubDate,
        source: "mikan",
      });
    }
  }

  return filterAndDedupeReleases(items, subgroup);
}

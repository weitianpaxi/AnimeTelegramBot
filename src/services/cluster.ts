import { AnimeRelease, AnimeReleaseGroupCluster } from "../types";
import { formatBytes } from "../utils/parser";

export class ReleaseClusterService {
  /**
   * Clusters a flat list of releases into grouped versions by Subtitle Group, Quality, and Language.
   */
  static clusterReleases(releases: AnimeRelease[]): AnimeReleaseGroupCluster[] {
    if (!releases || releases.length === 0) return [];

    const map = new Map<string, AnimeRelease[]>();

    for (const rel of releases) {
      const group = rel.group || "未知字幕组";
      const quality = rel.quality || "1080p";
      const lang = rel.lang || "简日双语";
      const key = `${group}___${quality}___${lang}`;

      const existing = map.get(key) || [];
      existing.push(rel);
      map.set(key, existing);
    }

    const clusters: AnimeReleaseGroupCluster[] = [];
    let clusterIdx = 0;

    for (const [key, groupReleases] of map.entries()) {
      const [groupName, quality, lang] = key.split("___");

      // Check if there is a batch pack
      const hasBatch = groupReleases.some((r) => r.isBatch);

      // Collect unique episode numbers
      const epSet = new Set<number>();
      let totalBytes = 0;
      let hasBytes = false;

      // Filter and deduplicate releases within cluster
      let finalReleases: AnimeRelease[] = [];

      if (hasBatch) {
        // Prioritize batch release(s), deduped by magnet
        const seen = new Set<string>();
        const batchRel = groupReleases.filter((r) => {
          if (!r.isBatch) return false;
          const key = r.magnet.toLowerCase();
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        finalReleases = batchRel;
        batchRel.forEach((r) => {
          r.episodes.forEach((ep) => epSet.add(ep));
          if (r.size) {
            totalBytes += r.size;
            hasBytes = true;
          }
        });
      } else {
        // Deduplicate single episodes: 1 per episode number (prefer higher version like v2 over v1)
        const singleMap = new Map<number, AnimeRelease>();
        const unnumbered: AnimeRelease[] = [];
        const seenUnnumbered = new Set<string>();

        for (const r of groupReleases) {
          if (r.episodes.length > 0) {
            const ep = r.episodes[0];
            epSet.add(ep);
            const existing = singleMap.get(ep);
            if (!existing || this.extractReleaseVersion(r.rawTitle) > this.extractReleaseVersion(existing.rawTitle)) {
              singleMap.set(ep, r);
            }
          } else {
            const key = r.magnet.toLowerCase();
            if (!seenUnnumbered.has(key)) {
              seenUnnumbered.add(key);
              unnumbered.push(r);
            }
          }
        }
        finalReleases =
          singleMap.size > 0
            ? Array.from(singleMap.values()).sort(
                (a, b) => (a.episodes[0] || 0) - (b.episodes[0] || 0)
              )
            : unnumbered;
        finalReleases.forEach((r) => {
          if (r.size) {
            totalBytes += r.size;
            hasBytes = true;
          }
        });
      }

      const episodeCount = epSet.size > 0 ? epSet.size : finalReleases.length;
      const totalSizeFormatted = hasBytes && totalBytes > 0 ? formatBytes(totalBytes) : "未知大小";

      clusters.push({
        clusterId: `c${clusterIdx++}`,
        groupName,
        quality,
        lang,
        isBatch: hasBatch,
        episodeCount,
        totalSizeBytes: hasBytes ? totalBytes : undefined,
        totalSizeFormatted,
        releases: finalReleases,
      });
    }

    // Sort clusters by quality, language, and popularity score
    return clusters.sort((a, b) => this.calculateScore(b) - this.calculateScore(a));
  }

  private static calculateScore(c: AnimeReleaseGroupCluster): number {
    let score = 0;

    // Quality weight
    if (/2160p|4k/i.test(c.quality)) score += 95;
    else if (/1080p/i.test(c.quality)) score += 100;
    else if (/720p/i.test(c.quality)) score += 60;
    else score += 50;

    // Language weight
    if (/简日|双语/i.test(c.lang)) score += 50;
    else if (/简繁|内封/i.test(c.lang)) score += 45;
    else if (/简|\bCHS\b/i.test(c.lang)) score += 40;
    else if (/繁|\bCHT\b/i.test(c.lang)) score += 20;

    // Batch pack bonus
    if (c.isBatch) score += 30;

    // Popular known groups bonus
    const knownGroups = [
      "喵萌奶茶屋",
      "lolihouse",
      "爱恋字幕社",
      "极影字幕社",
      "动漫国字幕组",
      "天使动漫",
      "悠哈璃羽字幕社",
      "诸神字幕组",
      "幻樱字幕组",
      "澄空学园",
      "lilith-raws",
      "nekomooe",
      "sweetub",
    ];
    if (knownGroups.some((g) => c.groupName.toLowerCase().includes(g))) {
      score += 40;
    }

    // Episode count weight
    score += Math.min(c.episodeCount * 2, 40);

    return score;
  }

  private static extractReleaseVersion(rawTitle: string): number {
    const match = rawTitle.match(/\d{1,3}v(\d+)/i);
    return match ? parseInt(match[1], 10) : 1;
  }
}

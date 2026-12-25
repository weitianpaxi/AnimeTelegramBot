import {
  AnimeRelease,
  AnimeReleaseGroupCluster,
  LangPreference,
  QualityPreference,
  SubtitleLangTag,
} from "../types";
import {
  detectSubtitleLangTag,
  extractReleaseVersion,
  formatBytes,
  formatLangLabel,
  normalizeQuality,
} from "../utils/parser";

function matchesLangPreference(langTag: SubtitleLangTag, pref: LangPreference): boolean {
  if (pref === "CHS_JP") return langTag === "CHS_JP";
  if (pref === "CHS_CHT") return langTag === "CHS_CHT";
  if (pref === "CHS") return langTag === "CHS" || langTag === "CHS_JP" || langTag === "CHS_CHT";
  if (pref === "CHT") return langTag === "CHT" || langTag === "CHS_CHT";
  return false;
}

export class ReleaseClusterService {
  private static readonly KNOWN_GROUPS = [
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

  /**
   * Scores an individual release using quality, subtitle language tag, known subgroup reputation,
   * release version (v2 > v1), and optional user preferences.
   */
  static scoreRelease(
    rel: AnimeRelease,
    prefs?: {
      subgroup?: string;
      lastSubgroup?: string;
      preferredQuality?: QualityPreference;
      preferredLang?: LangPreference;
    }
  ): number {
    let score = 0;

    // Base quality score
    const q = normalizeQuality(rel.quality);
    if (q === "1080p") score += 100;
    else if (q === "4K") score += 95;
    else if (q === "720p") score += 60;
    else score += 50;

    // Base language score
    const langTag = rel.langTag ?? detectSubtitleLangTag(rel.rawTitle, rel.lang);
    if (langTag === "CHS_JP") score += 50;
    else if (langTag === "CHS_CHT") score += 45;
    else if (langTag === "CHS") score += 40;
    else if (langTag === "CHT") score += 20;

    // Known subgroup bonus
    const groupLower = (rel.group || "").toLowerCase();
    if (this.KNOWN_GROUPS.some((g) => groupLower.includes(g))) {
      score += 40;
    }

    // Release version bonus (v2 > v1, etc.)
    score += (extractReleaseVersion(rel.rawTitle) - 1) * 8;

    // Preference alignment bonuses
    if (prefs) {
      const titleLower = (rel.rawTitle || "").toLowerCase();
      const lockedSub = prefs.subgroup?.trim().toLowerCase();
      const lastSub = prefs.lastSubgroup?.trim().toLowerCase();

      if (lockedSub && (groupLower.includes(lockedSub) || titleLower.includes(lockedSub))) {
        score += 200;
      } else if (
        !lockedSub &&
        lastSub &&
        (groupLower.includes(lastSub) || titleLower.includes(lastSub))
      ) {
        score += 120;
      }

      if (prefs.preferredQuality && prefs.preferredQuality !== "any" && q === prefs.preferredQuality) {
        score += 80;
      }

      if (
        prefs.preferredLang &&
        prefs.preferredLang !== "any" &&
        matchesLangPreference(langTag, prefs.preferredLang)
      ) {
        score += 60;
      }
    }

    return score;
  }

  /**
   * Clusters a flat list of releases into grouped versions by Subtitle Group, Quality, and Language.
   */
  static clusterReleases(releases: AnimeRelease[]): AnimeReleaseGroupCluster[] {
    if (!releases || releases.length === 0) return [];

    const map = new Map<string, AnimeRelease[]>();

    for (const rel of releases) {
      const group = rel.group || "未知字幕组";
      const quality = rel.quality || "1080p";
      const rawLang = (rel.lang || "").trim();
      const isRawOrEmpty = !rawLang || /^(CHS|CHT|CHS_JP|CHS_CHT)$/i.test(rawLang);
      const lang = isRawOrEmpty
        ? formatLangLabel(rel.langTag ?? detectSubtitleLangTag(rel.rawTitle, rel.lang))
        : rawLang;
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
          const magnetKey = r.magnet.toLowerCase();
          if (seen.has(magnetKey)) return false;
          seen.add(magnetKey);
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
            if (!existing || extractReleaseVersion(r.rawTitle) > extractReleaseVersion(existing.rawTitle)) {
              singleMap.set(ep, r);
            }
          } else {
            const magnetKey = r.magnet.toLowerCase();
            if (!seenUnnumbered.has(magnetKey)) {
              seenUnnumbered.add(magnetKey);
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
    const q = normalizeQuality(c.quality);
    if (q === "4K") score += 95;
    else if (q === "1080p") score += 100;
    else if (q === "720p") score += 60;
    else score += 50;

    // Language weight aligned with scoreRelease
    const firstRel = c.releases[0];
    const langTag = firstRel?.langTag ?? detectSubtitleLangTag(firstRel?.rawTitle || "", c.lang);
    if (langTag === "CHS_JP") score += 50;
    else if (langTag === "CHS_CHT") score += 45;
    else if (langTag === "CHS") score += 40;
    else if (langTag === "CHT") score += 20;

    // Batch pack bonus
    if (c.isBatch) score += 30;

    // Popular known groups bonus
    if (this.KNOWN_GROUPS.some((g) => c.groupName.toLowerCase().includes(g))) {
      score += 40;
    }

    // Episode count weight
    score += Math.min(c.episodeCount * 2, 40);

    return score;
  }
}

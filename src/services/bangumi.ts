import { API_ENDPOINTS, DEFAULT_USER_AGENT } from "../config/constants";
import { BangumiAnimeMeta } from "../types";

export class BangumiService {
  private static userAgent =
    "weitianpaxi/AnimeTelegramBot/1.1 (https://github.com/weitianpaxi/AnimeTelegramBot)";

  /**
   * Matches anime keyword to Bangumi subject and resolves official title & season.
   */
  static async matchAnime(
    keyword: string,
    kv?: KVNamespace
  ): Promise<BangumiAnimeMeta | null> {
    const cleanKeyword = keyword.trim();
    if (!cleanKeyword) return null;

    const cacheKey = `bgm_meta:${cleanKeyword.toLowerCase()}`;

    // 1. Check KV Cache
    if (kv) {
      try {
        const cached = await kv.get<BangumiAnimeMeta>(cacheKey, "json");
        if (cached) {
          console.log(`[Bangumi] Cache hit for "${cleanKeyword}": ${cached.officialTitle} (S${cached.season})`);
          return cached;
        }
      } catch (err) {
        console.warn("[Bangumi] Error reading KV cache:", err);
      }
    }

    // 2. Query Bangumi Search API
    try {
      console.log(`[Bangumi] Querying Bangumi API for "${cleanKeyword}"...`);
      const res = await fetch(API_ENDPOINTS.BANGUMI_SEARCH, {
        method: "POST",
        headers: {
          "User-Agent": this.userAgent,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          keyword: cleanKeyword,
          filter: {
            type: [2], // 2 = Anime
          },
        }),
      });

      if (!res.ok) {
        console.error(`[Bangumi] Search HTTP error ${res.status}: ${res.statusText}`);
        return null;
      }

      const data = (await res.json()) as any;
      const subjects: any[] = data.data || [];

      if (subjects.length === 0) {
        console.log(`[Bangumi] No subjects found for "${cleanKeyword}"`);
        return null;
      }

      // Find the best match: prefer exact match on name_cn or name, or highest rated/matching
      let bestSubject = subjects[0];
      const exactMatch = subjects.find(
        (s) =>
          (s.name_cn && s.name_cn.toLowerCase() === cleanKeyword.toLowerCase()) ||
          (s.name && s.name.toLowerCase() === cleanKeyword.toLowerCase())
      );
      if (exactMatch) {
        bestSubject = exactMatch;
      }

      const name = bestSubject.name || "";
      const nameCn = bestSubject.name_cn || "";
      const officialTitle = nameCn || name || cleanKeyword;
      const date = bestSubject.date || "";
      const year = date ? date.slice(0, 4) : undefined;
      const totalEps = bestSubject.eps || bestSubject.total_episodes || undefined;
      const score = bestSubject.rating?.score || undefined;
      const platform = bestSubject.platform || undefined;

      // 3. Resolve Season number and whether it's a multi-season franchise
      const { season, isMultiSeason } = await this.resolveSeasonInfo(bestSubject.id, name, nameCn);

      const meta: BangumiAnimeMeta = {
        subjectId: bestSubject.id,
        name,
        nameCn,
        officialTitle,
        season,
        isMultiSeason,
        airDate: date,
        year,
        totalEps,
        platform,
        summary: bestSubject.summary || "",
        score,
      };

      console.log(
        `[Bangumi] Resolved "${cleanKeyword}" -> 《${officialTitle}》 (Season ${season}, ${year || "未知年份"}, MultiSeason: ${Boolean(isMultiSeason)})`
      );

      // 4. Save to KV Cache with 7 days TTL
      if (kv) {
        try {
          await kv.put(cacheKey, JSON.stringify(meta), {
            expirationTtl: 604800, // 7 days
          });
        } catch (err) {
          console.warn("[Bangumi] Error writing to KV cache:", err);
        }
      }

      return meta;
    } catch (err) {
      console.error(`[Bangumi] Exception matching anime for "${cleanKeyword}":`, err);
      return null;
    }
  }

  /**
   * Resolves the real Season number and checks if the anime has sequels/prequels.
   */
  static async resolveSeasonInfo(
    subjectId: number,
    name: string = "",
    nameCn: string = ""
  ): Promise<{ season: number; isMultiSeason: boolean }> {
    const fullTitle = `${nameCn} ${name}`;
    let season = 1;
    let isMultiSeason = false;

    // Heuristic: Check explicit season numbers in title
    if (/第二季|第2期|第2季|Season\s*2|2nd\s*Season|\bS2\b/i.test(fullTitle)) {
      season = 2;
      isMultiSeason = true;
    } else if (/第三季|第3期|第3季|Season\s*3|3rd\s*Season|\bS3\b/i.test(fullTitle)) {
      season = 3;
      isMultiSeason = true;
    } else if (
      /第四季|第4期|第4季|Season\s*4|4th\s*Season|\bS4\b|The\s*Final\s*Season|Final\s*Season|最终季/i.test(
        fullTitle
      )
    ) {
      season = 4;
      isMultiSeason = true;
    } else if (/第五季|第5期|第5季|Season\s*5|5th\s*Season|\bS5\b/i.test(fullTitle)) {
      season = 5;
      isMultiSeason = true;
    } else if (/第六季|第6期|第6季|Season\s*6|6th\s*Season|\bS6\b/i.test(fullTitle)) {
      season = 6;
      isMultiSeason = true;
    }

    // Graph Relation Traversal: query relations from Bangumi API
    try {
      const relRes = await fetch(`${API_ENDPOINTS.BANGUMI_SUBJECTS}/${subjectId}/subjects`, {
        headers: { "User-Agent": this.userAgent },
      });

      if (relRes.ok) {
        const relations = (await relRes.json()) as any[];
        if (Array.isArray(relations)) {
          const hasPrequel = relations.some(
            (r) => r.type === 2 && (r.relation === "前传" || r.relation === "主线故事")
          );
          const hasSequel = relations.some(
            (r) => r.type === 2 && (r.relation === "续集" || r.relation === "后传")
          );

          if (hasPrequel || hasSequel || season > 1) {
            isMultiSeason = true;
          }

          if (hasPrequel) {
            const calculatedSeason = await this.resolveSeasonNumber(subjectId, name, nameCn);
            if (calculatedSeason > 1) {
              season = calculatedSeason;
            }
          }
        }
      }
    } catch (err) {
      console.warn(`[Bangumi] Failed to fetch relations for subject ${subjectId}:`, err);
    }

    return { season, isMultiSeason };
  }

  /**
   * Resolves the real Season number (1, 2, 3...) using title regex heuristics and prequel relation depth.
   */
  static async resolveSeasonNumber(
    subjectId: number,
    name: string = "",
    nameCn: string = "",
    visited: Set<number> = new Set()
  ): Promise<number> {
    if (visited.has(subjectId)) {
      return 1;
    }
    visited.add(subjectId);

    const fullTitle = `${nameCn} ${name}`;

    // Heuristic: Check explicit season numbers in title
    if (/第二季|第2期|第2季|Season\s*2|2nd\s*Season|\bS2\b/i.test(fullTitle)) return 2;
    if (/第三季|第3期|第3季|Season\s*3|3rd\s*Season|\bS3\b/i.test(fullTitle)) return 3;
    if (/第四季|第4期|第4季|Season\s*4|4th\s*Season|\bS4\b|The\s*Final\s*Season|Final\s*Season|最终季/i.test(fullTitle)) return 4;
    if (/第五季|第5期|第5季|Season\s*5|5th\s*Season|\bS5\b/i.test(fullTitle)) return 5;
    if (/第六季|第6期|第6季|Season\s*6|6th\s*Season|\bS6\b/i.test(fullTitle)) return 6;

    // Graph Relation Traversal: query relations
    try {
      const relRes = await fetch(`${API_ENDPOINTS.BANGUMI_SUBJECTS}/${subjectId}/subjects`, {
        headers: { "User-Agent": this.userAgent },
      });

      if (relRes.ok) {
        const relations = (await relRes.json()) as any[];
        if (Array.isArray(relations)) {
          // Look for anime prequel (type === 2 && relation === "前传")
          const prequel = relations.find((r) => r.type === 2 && (r.relation === "前传" || r.relation === "主线故事"));
          if (prequel && prequel.id) {
            const prequelSeason = await this.resolveSeasonNumber(
              prequel.id,
              prequel.name,
              prequel.name_cn,
              visited
            );
            return prequelSeason + 1;
          }
        }
      }
    } catch (err) {
      console.warn(`[Bangumi] Failed to fetch relations for subject ${subjectId}:`, err);
    }

    return 1;
  }
}

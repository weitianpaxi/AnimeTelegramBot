import { API_ENDPOINTS, KV_KEYS } from "../config/constants";
import { BangumiAnimeMeta, BangumiCandidate, BangumiEpisodeInfo } from "../types";

export class BangumiService {
  private static userAgent = "115-anime-telegram-bot/1.5";

  private static detectSeasonFromTitle(name: string = "", nameCn: string = ""): number | null {
    const fullTitle = `${nameCn} ${name}`;
    if (/第二季|第2期|第2季|Season\s*2|2nd\s*Season|\bS2\b/i.test(fullTitle)) return 2;
    if (/第三季|第3期|第3季|Season\s*3|3rd\s*Season|\bS3\b/i.test(fullTitle)) return 3;
    if (
      /第四季|第4期|第4季|Season\s*4|4th\s*Season|\bS4\b|The\s*Final\s*Season|Final\s*Season|最终季/i.test(
        fullTitle
      )
    ) {
      return 4;
    }
    if (/第五季|第5期|第5季|Season\s*5|5th\s*Season|\bS5\b/i.test(fullTitle)) return 5;
    if (/第六季|第6期|第6季|Season\s*6|6th\s*Season|\bS6\b/i.test(fullTitle)) return 6;
    return null;
  }

  private static async fetchSubjectRelations(subjectId: number): Promise<any[]> {
    try {
      const relRes = await fetch(`${API_ENDPOINTS.BANGUMI_SUBJECTS}/${subjectId}/subjects`, {
        headers: { "User-Agent": this.userAgent },
        signal: AbortSignal.timeout(8000),
      });
      if (!relRes.ok) return [];
      const relations = (await relRes.json()) as any[];
      return Array.isArray(relations) ? relations : [];
    } catch (err) {
      console.warn(`[Bangumi] Failed to fetch relations for subject ${subjectId}:`, err);
      return [];
    }
  }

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
        signal: AbortSignal.timeout(8000),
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
    const titleSeason = this.detectSeasonFromTitle(name, nameCn);
    if (titleSeason !== null) {
      return { season: titleSeason, isMultiSeason: true };
    }

    let season = 1;
    let isMultiSeason = false;

    const relations = await this.fetchSubjectRelations(subjectId);
    const prequel = relations.find((r) => r.type === 2 && r.relation === "前传");
    const hasSequel = relations.some(
      (r) => r.type === 2 && (r.relation === "续集" || r.relation === "后传")
    );

    if (prequel || hasSequel) {
      isMultiSeason = true;
    }

    if (prequel && prequel.id) {
      const visited = new Set<number>([subjectId]);
      const prequelSeason = await this.resolveSeasonNumber(
        prequel.id,
        prequel.name || "",
        prequel.name_cn || "",
        visited
      );
      season = prequelSeason + 1;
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

    const titleSeason = this.detectSeasonFromTitle(name, nameCn);
    if (titleSeason !== null) {
      return titleSeason;
    }

    const relations = await this.fetchSubjectRelations(subjectId);
    // Only traverse "前传" (not "主线故事", which points from spin-offs/OVAs to main TV series)
    const prequel = relations.find((r) => r.type === 2 && r.relation === "前传");
    if (prequel && prequel.id && !visited.has(prequel.id)) {
      const prequelSeason = await this.resolveSeasonNumber(
        prequel.id,
        prequel.name || "",
        prequel.name_cn || "",
        visited
      );
      return prequelSeason + 1;
    }

    return 1;
  }

  /**
   * Computes weekday (1 = Mon .. 7 = Sun) from a YYYY-MM-DD air date string.
   */
  static computeWeekdayFromDate(airDate?: string): number | undefined {
    if (!airDate) return undefined;
    const match = airDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) return undefined;
    const year = parseInt(match[1], 10);
    const month = parseInt(match[2], 10);
    const day = parseInt(match[3], 10);
    if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
    const d = new Date(Date.UTC(year, month - 1, day));
    if (
      d.getUTCFullYear() !== year ||
      d.getUTCMonth() !== month - 1 ||
      d.getUTCDate() !== day
    ) {
      return undefined;
    }
    const utcDay = d.getUTCDay();
    return utcDay === 0 ? 7 : utcDay;
  }

  /**
   * Searches Bangumi anime subjects and returns ranked candidates for user selection.
   */
  static async searchAnimeCandidates(
    keyword: string,
    _kv?: KVNamespace,
    limit = 5
  ): Promise<BangumiCandidate[]> {
    const cleanKeyword = keyword.trim();
    if (!cleanKeyword || limit <= 0) return [];

    try {
      const res = await fetch(API_ENDPOINTS.BANGUMI_SEARCH, {
        method: "POST",
        headers: {
          "User-Agent": this.userAgent,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({
          keyword: cleanKeyword,
          filter: {
            type: [2],
          },
        }),
      });

      if (!res.ok) {
        console.error(`[Bangumi] Candidate search HTTP error ${res.status}: ${res.statusText}`);
        return [];
      }

      const data = (await res.json()) as any;
      const subjects: any[] = Array.isArray(data?.data) ? data.data : [];
      if (subjects.length === 0) return [];

      const lowerKeyword = cleanKeyword.toLowerCase();
      const exactMatches: any[] = [];
      const otherMatches: any[] = [];
      for (const s of subjects) {
        const isExact =
          (typeof s?.name_cn === "string" && s.name_cn.toLowerCase() === lowerKeyword) ||
          (typeof s?.name === "string" && s.name.toLowerCase() === lowerKeyword);
        if (isExact) exactMatches.push(s);
        else otherMatches.push(s);
      }

      const ranked = [...exactMatches, ...otherMatches].slice(0, limit);
      const candidates: BangumiCandidate[] = [];
      let relationLookups = 0;

      for (const s of ranked) {
        const name = s.name || "";
        const nameCn = s.name_cn || "";
        const officialTitle = nameCn || name || cleanKeyword;
        const airDate = s.date || undefined;
        const year = airDate ? airDate.slice(0, 4) : undefined;
        const totalEps = s.eps || s.total_episodes || undefined;
        const score = s.rating?.score || undefined;
        const platform = s.platform || undefined;

        const titleSeason = this.detectSeasonFromTitle(name, nameCn);
        let season = 1;
        let isMultiSeason = false;
        if (titleSeason !== null) {
          season = titleSeason;
          isMultiSeason = true;
        } else if (relationLookups < 3 && s.id) {
          relationLookups += 1;
          const info = await this.resolveSeasonInfo(s.id, name, nameCn);
          season = info.season;
          isMultiSeason = info.isMultiSeason;
        }

        candidates.push({
          subjectId: s.id,
          name,
          nameCn,
          officialTitle,
          season,
          isMultiSeason,
          airDate,
          year,
          totalEps,
          score,
          platform,
        });
      }

      return candidates;
    } catch (err) {
      console.error(`[Bangumi] Exception searching candidates for "${cleanKeyword}":`, err);
      return [];
    }
  }

  /**
   * Fetches main episodes (type = 0) for a Bangumi subject with 24h KV caching.
   */
  static async getEpisodes(subjectId: number, kv?: KVNamespace): Promise<BangumiEpisodeInfo[]> {
    if (!subjectId || subjectId <= 0) return [];

    const cacheKey = `${KV_KEYS.BGM_EPISODES_PREFIX}${subjectId}`;
    if (kv) {
      try {
        const cached = await kv.get<BangumiEpisodeInfo[]>(cacheKey, "json");
        if (Array.isArray(cached)) {
          return cached;
        }
      } catch (err) {
        console.warn(`[Bangumi] Error reading episode cache for ${subjectId}:`, err);
      }
    }

    try {
      const url = `${API_ENDPOINTS.BANGUMI_EPISODES}?subject_id=${subjectId}&type=0&limit=100`;
      const res = await fetch(url, {
        headers: { "User-Agent": this.userAgent },
        signal: AbortSignal.timeout(8000),
      });

      if (!res.ok) {
        console.error(`[Bangumi] Episodes HTTP error ${res.status} for subject ${subjectId}`);
        return [];
      }

      const data = (await res.json()) as any;
      const rawList: any[] = Array.isArray(data?.data) ? data.data : [];
      const episodes: BangumiEpisodeInfo[] = rawList
        .filter((ep) => ep && ep.type === 0)
        .map((ep) => ({
          id: ep.id,
          type: ep.type,
          sort: typeof ep.sort === "number" ? ep.sort : Number(ep.sort) || 0,
          ep: typeof ep.ep === "number" ? ep.ep : undefined,
          name: ep.name || "",
          nameCn: ep.name_cn || "",
          airdate: ep.airdate || "",
        }))
        .sort((a, b) => a.sort - b.sort);

      if (kv) {
        try {
          await kv.put(cacheKey, JSON.stringify(episodes), {
            expirationTtl: 86400,
          });
        } catch (err) {
          console.warn(`[Bangumi] Error writing episode cache for ${subjectId}:`, err);
        }
      }

      return episodes;
    } catch (err) {
      console.error(`[Bangumi] Exception fetching episodes for subject ${subjectId}:`, err);
      return [];
    }
  }

  /**
   * Computes which main episodes have aired as of `now` in Asia/Shanghai (UTC+8) and the next upcoming episode.
   */
  static computeAiredEpisodes(
    episodes: BangumiEpisodeInfo[],
    now: Date = new Date()
  ): { airedNumbers: number[]; latestAired: number; nextEpisode?: BangumiEpisodeInfo } {
    const shanghai = new Date(now.getTime() + 8 * 3600 * 1000);
    const todayShanghai = `${shanghai.getUTCFullYear()}-${String(shanghai.getUTCMonth() + 1).padStart(2, "0")}-${String(shanghai.getUTCDate()).padStart(2, "0")}`;

    const airedSet = new Set<number>();
    let nextEpisode: BangumiEpisodeInfo | undefined;

    for (const ep of episodes) {
      if (!ep || ep.type !== 0) continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(ep.airdate)) continue;

      if (ep.airdate <= todayShanghai) {
        const num = ep.ep && ep.ep > 0 ? ep.ep : ep.sort;
        if (typeof num === "number" && !isNaN(num) && num > 0) {
          airedSet.add(num);
        }
      } else if (
        !nextEpisode ||
        ep.airdate < nextEpisode.airdate ||
        (ep.airdate === nextEpisode.airdate && ep.sort < nextEpisode.sort)
      ) {
        nextEpisode = ep;
      }
    }

    const airedNumbers = Array.from(airedSet).sort((a, b) => a - b);
    const latestAired = airedNumbers.length > 0 ? airedNumbers[airedNumbers.length - 1] : 0;

    return { airedNumbers, latestAired, nextEpisode };
  }
}

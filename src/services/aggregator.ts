import { AnimeRelease, AnimeProvider, SearchAnimeOptions } from "../types";
import { filterAndDedupeReleases, formatBytes } from "../utils/parser";
import { DMHYProvider } from "./dmhy";
import { MikanProvider } from "./providers/mikan";

const mikanProvider = new MikanProvider();
const dmhyProvider = new DMHYProvider();

export interface AggregateSearchResult {
  releases: AnimeRelease[];
  sourceUsed: string;
  totalSizeFormatted?: string;
  sourceKey: "mikan" | "dmhy" | "auto";
}

/**
 * Searches anime releases across configured providers with intelligent cascading multi-alias terms.
 * Priority order of search terms:
 * 1. Chinese Official Title (name)
 * 2. Japanese Original Title (japaneseName)
 * 3. User Raw Input (rawQuery)
 */
export async function searchAnimeResources(
  options: SearchAnimeOptions
): Promise<AggregateSearchResult> {
  const { name, japaneseName, rawQuery, subgroup = "", source = "auto" } = options;

  // Build ordered, case-insensitively deduplicated list of search keywords
  const searchTerms: string[] = [];
  const seenLower = new Set<string>();
  for (const candidate of [name, japaneseName, rawQuery]) {
    const trimmed = candidate?.trim();
    if (trimmed && !seenLower.has(trimmed.toLowerCase())) {
      seenLower.add(trimmed.toLowerCase());
      searchTerms.push(trimmed);
    }
  }

  // 1. Explicitly requested Mikan
  if (source === "mikan") {
    const releases = await queryProviderWithTerms(mikanProvider, searchTerms, subgroup);
    return {
      releases,
      sourceUsed: mikanProvider.displayName,
      sourceKey: "mikan",
      totalSizeFormatted: calculateTotalSize(releases),
    };
  }

  // 2. Explicitly requested DMHY
  if (source === "dmhy") {
    const releases = await queryProviderWithTerms(dmhyProvider, searchTerms, subgroup);
    return {
      releases,
      sourceUsed: dmhyProvider.displayName,
      sourceKey: "dmhy",
      totalSizeFormatted: calculateTotalSize(releases),
    };
  }

  // 3. Auto aggregation: Query BOTH Mikan and DMHY concurrently and merge/deduplicate by magnet
  console.log(
    `[Aggregator] Auto mode: Searching Mikan & DMHY concurrently with terms: [${searchTerms.join(", ")}]...`
  );
  const [mikanSettled, dmhySettled] = await Promise.allSettled([
    queryProviderWithTerms(mikanProvider, searchTerms, subgroup),
    queryProviderWithTerms(dmhyProvider, searchTerms, subgroup),
  ]);

  const mikanReleases = mikanSettled.status === "fulfilled" ? mikanSettled.value : [];
  const dmhyReleases = dmhySettled.status === "fulfilled" ? dmhySettled.value : [];

  const mergedReleases = filterAndDedupeReleases([...mikanReleases, ...dmhyReleases]);

  let sourceUsed = "蜜柑计划 + 动漫花园";
  let sourceKey: "mikan" | "dmhy" | "auto" = "auto";
  if (mikanReleases.length > 0 && dmhyReleases.length === 0) {
    sourceUsed = mikanProvider.displayName;
    sourceKey = "mikan";
  } else if (dmhyReleases.length > 0 && mikanReleases.length === 0) {
    sourceUsed = dmhyProvider.displayName;
    sourceKey = "dmhy";
  }

  return {
    releases: mergedReleases,
    sourceUsed,
    sourceKey,
    totalSizeFormatted: calculateTotalSize(mergedReleases),
  };
}

/**
 * Queries a provider across all search terms (without prematurely skipping japaneseName)
 * and merges/deduplicates results by magnet.
 */
async function queryProviderWithTerms(
  provider: AnimeProvider,
  terms: string[],
  subgroup: string
): Promise<AnimeRelease[]> {
  if (terms.length === 0) return [];

  const settled = await Promise.allSettled(
    terms.map(async (term) => {
      try {
        return await provider.search(term, subgroup);
      } catch (err) {
        console.warn(`[Aggregator] Search error on ${provider.name} for term "${term}":`, err);
        return [];
      }
    })
  );

  const collected: AnimeRelease[] = [];
  for (const res of settled) {
    if (res.status === "fulfilled") {
      collected.push(...res.value);
    }
  }

  return filterAndDedupeReleases(collected);
}

function calculateTotalSize(releases: AnimeRelease[]): string | undefined {
  let totalBytes = 0;
  let count = 0;
  for (const r of releases) {
    if (r.size && r.size > 0) {
      totalBytes += r.size;
      count++;
    }
  }
  return count > 0 ? formatBytes(totalBytes) : undefined;
}

import { AnimeRelease, AnimeProvider, SearchAnimeOptions, SourceType } from "../types";
import { DMHYProvider } from "./dmhy";
import { MikanProvider, formatBytes } from "./providers/mikan";

const mikanProvider = new MikanProvider();
const dmhyProvider = new DMHYProvider();

export interface AggregateSearchResult {
  releases: AnimeRelease[];
  sourceUsed: string;
  totalSizeFormatted?: string;
  sourceKey: "mikan" | "dmhy";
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

  // Build ordered, deduplicated list of search keywords
  const searchTerms: string[] = [];
  if (name && name.trim()) searchTerms.push(name.trim());
  if (japaneseName && japaneseName.trim() && !searchTerms.includes(japaneseName.trim())) {
    searchTerms.push(japaneseName.trim());
  }
  if (rawQuery && rawQuery.trim() && !searchTerms.includes(rawQuery.trim())) {
    searchTerms.push(rawQuery.trim());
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

  // 3. Auto aggregation: Try Mikan first, fallback to DMHY if no results
  console.log(`[Aggregator] Auto mode: Searching Mikan with terms: [${searchTerms.join(", ")}]...`);
  const mikanReleases = await queryProviderWithTerms(mikanProvider, searchTerms, subgroup);

  if (mikanReleases.length > 0) {
    console.log(`[Aggregator] Mikan found ${mikanReleases.length} releases across keywords.`);
    return {
      releases: mikanReleases,
      sourceUsed: mikanProvider.displayName,
      sourceKey: "mikan",
      totalSizeFormatted: calculateTotalSize(mikanReleases),
    };
  }

  console.log(`[Aggregator] Mikan found 0 releases. Falling back to DMHY with terms: [${searchTerms.join(", ")}]...`);
  const dmhyReleases = await queryProviderWithTerms(dmhyProvider, searchTerms, subgroup);

  return {
    releases: dmhyReleases,
    sourceUsed: dmhyReleases.length > 0 ? "动漫花园 (DMHY，自动回退)" : "蜜柑计划 + 动漫花园",
    sourceKey: "dmhy",
    totalSizeFormatted: calculateTotalSize(dmhyReleases),
  };
}

/**
 * Queries a provider with cascading search terms and merges/deduplicates results.
 */
async function queryProviderWithTerms(
  provider: AnimeProvider,
  terms: string[],
  subgroup: string
): Promise<AnimeRelease[]> {
  const mergedMap = new Map<string, AnimeRelease>();

  for (const term of terms) {
    try {
      const results = await provider.search(term, subgroup);
      for (const item of results) {
        // Deduplicate by magnet
        const key = item.magnet.toLowerCase();
        if (!mergedMap.has(key)) {
          mergedMap.set(key, item);
        }
      }
      // If primary Chinese term returned sufficient results, avoid unnecessary network calls
      if (mergedMap.size >= 5) {
        break;
      }
    } catch (err) {
      console.warn(`[Aggregator] Search error on ${provider.name} for term "${term}":`, err);
    }
  }

  return Array.from(mergedMap.values());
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

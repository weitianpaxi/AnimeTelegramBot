import { AnimeRelease, SourceType } from "../types";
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
 * Searches anime releases across configured providers with intelligent fallback.
 */
export async function searchAnimeResources(options: {
  name: string;
  subgroup?: string;
  source?: SourceType;
}): Promise<AggregateSearchResult> {
  const { name, subgroup = "", source = "auto" } = options;

  // 1. Explicitly requested Mikan
  if (source === "mikan") {
    const releases = await mikanProvider.search(name, subgroup);
    return {
      releases,
      sourceUsed: mikanProvider.displayName,
      sourceKey: "mikan",
      totalSizeFormatted: calculateTotalSize(releases),
    };
  }

  // 2. Explicitly requested DMHY
  if (source === "dmhy") {
    const releases = await dmhyProvider.search(name, subgroup);
    return {
      releases,
      sourceUsed: dmhyProvider.displayName,
      sourceKey: "dmhy",
      totalSizeFormatted: calculateTotalSize(releases),
    };
  }

  // 3. Auto aggregation: Try Mikan first, fallback to DMHY
  console.log(`[Aggregator] Auto mode: Trying primary source Mikan for "${name}"...`);
  const mikanReleases = await mikanProvider.search(name, subgroup);

  if (mikanReleases.length > 0) {
    console.log(`[Aggregator] Mikan found ${mikanReleases.length} releases.`);
    return {
      releases: mikanReleases,
      sourceUsed: mikanProvider.displayName,
      sourceKey: "mikan",
      totalSizeFormatted: calculateTotalSize(mikanReleases),
    };
  }

  console.log(`[Aggregator] Mikan found 0 releases. Falling back to DMHY for "${name}"...`);
  const dmhyReleases = await dmhyProvider.search(name, subgroup);

  return {
    releases: dmhyReleases,
    sourceUsed: dmhyReleases.length > 0 ? "动漫花园 (DMHY，自动回退)" : "蜜柑计划 + 动漫花园",
    sourceKey: "dmhy",
    totalSizeFormatted: calculateTotalSize(dmhyReleases),
  };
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

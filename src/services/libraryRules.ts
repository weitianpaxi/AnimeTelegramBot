import type { AnimeSubscription, PendingOrganizeItem } from "../types";
import { BangumiService } from "./bangumi";
import type { U115Client } from "./u115";
import {
  buildAnimeSeasonPath,
  formatSeasonFolderName,
  sanitizeDriveName,
} from "./u115/fs";
import { extractExplicitSeason, isTaskMatchingAnime } from "./u115/organize";

export { buildAnimeSeasonPath, formatSeasonFolderName };

export type SubscriptionTargetResolution =
  | { ok: true; subscriptions: AnimeSubscription[] }
  | {
      ok: false;
      error: "INVALID_ARGUMENT" | "NOT_FOUND" | "SUBSCRIPTION_MISMATCH";
      message: string;
    };

export interface AnimeDeletePlan {
  officialTitle: string;
  season: number | null;
  folderCid: string | null;
  folderPath: string | null;
  folderScope: "season" | "series" | "none";
  taskHashes: string[];
  taskSummaries: Array<{ hash: string; name: string }>;
  subscriptionIds: string[];
  subscriptions: Array<{
    id: string;
    officialTitle: string;
    season: number;
    targetCid: string;
    targetPath: string;
    status: string;
  }>;
}

export type AnimeDeletePlanResult =
  | { ok: true; plan: AnimeDeletePlan }
  | {
      ok: false;
      error:
        | "INVALID_ARGUMENT"
        | "NOT_FOUND"
        | "SUBSCRIPTION_MISMATCH"
        | "AMBIGUOUS_TARGET"
        | "DRIVE_INSPECTION_FAILED";
      message: string;
    };

/**
 * Deduplicates positive finite episode numbers across lists and returns ascending sorted array.
 */
export function mergeSortedUniqueEpisodes(
  ...lists: Array<number[] | undefined>
): number[] {
  const merged = new Set<number>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const ep of list) {
      if (typeof ep === "number" && Number.isFinite(ep) && ep > 0) {
        merged.add(ep);
      }
    }
  }
  return Array.from(merged).sort((a, b) => a - b);
}

function subscriptionMatchesTitle(sub: AnimeSubscription, lowerName: string): boolean {
  const names = [sub.animeName, sub.officialTitle, sub.japaneseName];
  return names.some((n) => typeof n === "string" && n.trim().toLowerCase() === lowerName);
}

/**
 * Resolves subscription targets with authoritative subscriptionId validation:
 * - When `subscriptionId` is provided, it MUST match an existing subscription and NEVER fall back to `animeName`.
 * - If `animeName` or `season` is also provided alongside `subscriptionId`, they must agree with that subscription.
 */
export function resolveSubscriptionTarget(
  allSubs: AnimeSubscription[],
  target: { subscriptionId?: string; animeName?: string; season?: number }
): SubscriptionTargetResolution {
  const subscriptionId =
    typeof target.subscriptionId === "string" ? target.subscriptionId.trim() : "";
  const animeName = typeof target.animeName === "string" ? target.animeName.trim() : "";
  const season =
    typeof target.season === "number" && Number.isFinite(target.season)
      ? Math.floor(target.season)
      : undefined;

  if (subscriptionId) {
    const sub = allSubs.find((s) => s.id === subscriptionId);
    if (!sub) {
      return {
        ok: false,
        error: "NOT_FOUND",
        message: `未找到订阅 ID: ${subscriptionId}`,
      };
    }

    if (animeName && !subscriptionMatchesTitle(sub, animeName.toLowerCase())) {
      return {
        ok: false,
        error: "SUBSCRIPTION_MISMATCH",
        message: `订阅 ${sub.id}（${sub.officialTitle}）与请求的番剧名 "${animeName}" 不一致`,
      };
    }

    if (season !== undefined && sub.season !== season) {
      return {
        ok: false,
        error: "SUBSCRIPTION_MISMATCH",
        message: `订阅 ${sub.id}（Season ${sub.season}）与请求的 Season ${season} 不一致`,
      };
    }

    return { ok: true, subscriptions: [sub] };
  }

  if (animeName) {
    const lowerName = animeName.toLowerCase();
    const matches: AnimeSubscription[] = [];
    const seenIds = new Set<string>();

    for (const sub of allSubs) {
      if (season !== undefined && sub.season !== season) continue;
      if (!subscriptionMatchesTitle(sub, lowerName)) continue;
      if (!seenIds.has(sub.id)) {
        seenIds.add(sub.id);
        matches.push(sub);
      }
    }

    return { ok: true, subscriptions: matches };
  }

  return {
    ok: false,
    error: "INVALID_ARGUMENT",
    message: "请提供 subscriptionId 或 animeName",
  };
}

/**
 * Matches a catalog/Bangumi item against existing subscriptions safely:
 * - Prefers exact `subjectId` match.
 * - Never matches two items with conflicting known positive `subjectId`s.
 * - Requires season match when `item.season` is provided.
 * - Returns `undefined` when fallback title matching is ambiguous (> 1 candidate).
 */
export function findSubscriptionForCatalogItem(
  subs: AnimeSubscription[],
  item: { subjectId?: number; season?: number; titles: Array<string | undefined> }
): AnimeSubscription | undefined {
  const hasItemSubjectId =
    typeof item.subjectId === "number" && Number.isFinite(item.subjectId) && item.subjectId > 0;
  const itemSubjectId = hasItemSubjectId ? Math.floor(item.subjectId!) : undefined;

  if (itemSubjectId !== undefined) {
    const byId = subs.find((s) => s.subjectId === itemSubjectId);
    if (byId) return byId;
  }

  const normalizedTitles = new Set(
    (item.titles || [])
      .filter((t): t is string => typeof t === "string")
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)
  );
  if (normalizedTitles.size === 0) return undefined;

  const hasSeason = typeof item.season === "number" && Number.isFinite(item.season);
  const expectedSeason = hasSeason ? Math.floor(item.season!) : undefined;

  const candidates = subs.filter((s) => {
    const hasSubSubjectId =
      typeof s.subjectId === "number" && Number.isFinite(s.subjectId) && s.subjectId > 0;
    if (itemSubjectId !== undefined && hasSubSubjectId && s.subjectId !== itemSubjectId) {
      return false;
    }

    if (expectedSeason !== undefined && s.season !== expectedSeason) {
      return false;
    }

    const subTitles = [s.officialTitle, s.animeName, s.japaneseName];
    return subTitles.some(
      (t) => typeof t === "string" && normalizedTitles.has(t.trim().toLowerCase())
    );
  });

  if (candidates.length === 1) {
    return candidates[0];
  }

  return undefined;
}

/**
 * Reconciles `pendingOrganize` items after a strict post-organize episode scan.
 * Preserves ALL items when the scan failed, and only clears an item when it is not failed,
 * its episode was verified in the scanned season folder, and no matching offline task is
 * still failed or actively downloading.
 */
export function reconcilePendingOrganizeAfterScan(
  pending: PendingOrganizeItem[],
  opts: { scanSucceeded: boolean; scannedEpisodes: number[] | null; offlineTasks?: any[] }
): PendingOrganizeItem[] {
  if (!opts.scanSucceeded || !Array.isArray(opts.scannedEpisodes)) {
    return [...pending];
  }

  const scannedSet = new Set<number>(opts.scannedEpisodes);
  const tasks = Array.isArray(opts.offlineTasks) ? opts.offlineTasks : [];
  const taskByHash = new Map<string, any>();

  for (const task of tasks) {
    const hash = String(task?.info_hash || "").trim().toLowerCase();
    if (hash) {
      taskByHash.set(hash, task);
    }
  }

  const findTask = (hash: string): any | undefined => {
    if (!hash) return undefined;
    const direct = taskByHash.get(hash);
    if (direct) return direct;
    return tasks.find((t) => String(t?.url || "").toLowerCase().includes(hash));
  };

  return pending.filter((item) => {
    if (item.failed === true) return true;
    if (!scannedSet.has(item.episode)) return true;

    const itemHash = typeof item.hash === "string" ? item.hash.trim().toLowerCase() : "";
    const task = itemHash ? findTask(itemHash) : undefined;
    if (task) {
      const status = task.status;
      const percentDone = task.percentDone;
      const isTaskFailed = status === -1;
      const isTaskActivelyDownloading =
        status === 0 ||
        status === 1 ||
        (status !== 2 && (typeof percentDone !== "number" || percentDone < 100));
      if (isTaskFailed || isTaskActivelyDownloading) {
        return true;
      }
    }

    return false;
  });
}

function escapeKeyPart(value?: string): string {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase().replace(/%/g, "%25").replace(/\|/g, "%7c");
}

/**
 * Produces a deterministic lowercase request key encoding `subscriptionId|animeName|season`.
 */
export function buildDeletePlanRequestKey(params: {
  subscriptionId?: string;
  animeName?: string;
  season?: number;
}): string {
  const id = escapeKeyPart(params.subscriptionId);
  const name = escapeKeyPart(params.animeName);
  const season =
    typeof params.season === "number" && Number.isFinite(params.season)
      ? String(Math.floor(params.season))
      : "";
  return `${id}|${name}|${season}`;
}

function normalizeSortedStrings(items: string[], lowercase: boolean): string[] {
  const seen = new Set<string>();
  for (const raw of items) {
    if (typeof raw !== "string") continue;
    const val = lowercase ? raw.trim().toLowerCase() : raw.trim();
    if (val) seen.add(val);
  }
  return Array.from(seen).sort();
}

function sameStringArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Checks whether two delete plans target the exact same drive folder, task hashes, and subscriptions.
 */
export function areDeletePlansEqual(a: AnimeDeletePlan, b: AnimeDeletePlan): boolean {
  if ((a.folderCid ?? null) !== (b.folderCid ?? null)) return false;
  if (a.folderScope !== b.folderScope) return false;
  if (
    !sameStringArray(
      normalizeSortedStrings(a.taskHashes || [], true),
      normalizeSortedStrings(b.taskHashes || [], true)
    )
  ) {
    return false;
  }
  if (
    !sameStringArray(
      normalizeSortedStrings(a.subscriptionIds || [], false),
      normalizeSortedStrings(b.subscriptionIds || [], false)
    )
  ) {
    return false;
  }
  return true;
}

function stripExplicitSeasonFromTitle(title: string): string {
  return title
    .replace(/第\s*(?:十[一二三四五六七八九]?|[一二三四五六七八九]|\d{1,2})\s*[季期部]/g, " ")
    .replace(/\bSeason\s*\d{1,2}\b/gi, " ")
    .replace(/\b\d{1,2}(?:st|nd|rd|th)\s*Season\b/gi, " ")
    .replace(/(?:^|[\s\[【(._-])S\d{1,2}(?=$|[\s\]】)._-])/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function joinDrivePath(rootPath: string | undefined, ...segments: string[]): string {
  const safeRoot = (rootPath || "/").trim().replace(/\/+$/, "");
  const cleanSegments = segments
    .map((seg) => seg.trim().replace(/^\/+|\/+$/g, ""))
    .filter(Boolean);
  if (cleanSegments.length === 0) {
    return safeRoot || "/";
  }
  return safeRoot ? `${safeRoot}/${cleanSegments.join("/")}` : `/${cleanSegments.join("/")}`;
}

function buildTitleCandidates(
  rawValues: Array<string | undefined>,
  preferStrippedSeason: boolean
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  const add = (val?: string) => {
    if (!val) return;
    const trimmed = val.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(trimmed);
    }
  };

  for (const raw of rawValues) {
    if (!raw) continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;

    const stripped = stripExplicitSeasonFromTitle(trimmed);
    if (preferStrippedSeason) {
      const base = stripped || trimmed;
      add(base);
      add(sanitizeDriveName(base));
    } else {
      add(trimmed);
      add(sanitizeDriveName(trimmed));
      if (stripped && stripped.toLowerCase() !== trimmed.toLowerCase()) {
        add(stripped);
        add(sanitizeDriveName(stripped));
      }
    }
  }

  return result;
}

/**
 * Resolves a concrete, deterministic deletion plan for an anime target without mutating anything.
 * Enforces authoritative subscriptionId checks, rejects ambiguous multi-season/multi-folder targets,
 * and never falls back to deleting a parent series folder when a specific season folder is missing.
 */
export async function resolveAnimeDeletePlan(params: {
  subscriptionId?: string;
  animeName?: string;
  season?: number;
  allSubs: AnimeSubscription[];
  rootCid: string;
  rootPath?: string;
  client?: U115Client | null;
  kv?: KVNamespace;
}): Promise<AnimeDeletePlanResult> {
  const subscriptionId =
    typeof params.subscriptionId === "string" && params.subscriptionId.trim()
      ? params.subscriptionId.trim()
      : undefined;
  const animeName =
    typeof params.animeName === "string" && params.animeName.trim()
      ? params.animeName.trim()
      : undefined;
  const explicitSeason =
    typeof params.season === "number" && Number.isFinite(params.season) && params.season >= 1
      ? Math.floor(params.season)
      : undefined;

  // 1. Authoritative subscription resolution
  const subResolution = resolveSubscriptionTarget(params.allSubs, {
    subscriptionId,
    animeName,
    season: params.season,
  });
  if (!subResolution.ok) {
    return subResolution;
  }

  const matchedSubs = subResolution.subscriptions;

  // 2. Reject ambiguous multi-subscription matches across distinct seasons or target CIDs
  if (matchedSubs.length > 1) {
    const distinctSeasons = new Set(matchedSubs.map((s) => s.season));
    const distinctValidCids = new Set(
      matchedSubs
        .map((s) => (s.targetCid || "").trim())
        .filter((cid) => cid.length > 0 && cid !== "0")
    );
    if (distinctSeasons.size > 1 || distinctValidCids.size > 1) {
      return {
        ok: false,
        error: "AMBIGUOUS_TARGET",
        message: "匹配到多条不同季度或目录的订阅，请明确指定 subscriptionId 或 season",
      };
    }
  }

  // 3. Determine primary metadata & optional Bangumi alias (never overriding explicit/absent season)
  const primarySub = matchedSubs[0];
  const resolvedSeason =
    explicitSeason ??
    primarySub?.season ??
    (animeName ? extractExplicitSeason(animeName) ?? undefined : undefined);
  const officialTitle = primarySub?.officialTitle || animeName || subscriptionId || "";

  let bgmOfficialTitle: string | undefined;
  let bgmJapaneseName: string | undefined;
  if (!primarySub && animeName) {
    try {
      const bgmMeta = await BangumiService.matchAnime(animeName, params.kv);
      if (bgmMeta) {
        bgmOfficialTitle = bgmMeta.officialTitle || undefined;
        bgmJapaneseName = bgmMeta.name || undefined;
      }
    } catch {
      // Continue with provided animeName
    }
  }

  const rawTitlePool: Array<string | undefined> = [
    animeName,
    officialTitle,
    primarySub?.animeName,
    primarySub?.officialTitle,
    primarySub?.japaneseName,
    bgmOfficialTitle,
    bgmJapaneseName,
  ];
  for (const s of matchedSubs) {
    rawTitlePool.push(s.animeName, s.officialTitle, s.japaneseName);
  }

  const seriesTitleCandidates = buildTitleCandidates(rawTitlePool, true);
  const taskTitleCandidates = buildTitleCandidates(rawTitlePool, false);

  // 4. Resolve exact target folder CID, path, and scope (never allow CID "0")
  let folderCid: string | null = null;
  let folderPath: string | null = null;
  let folderScope: "season" | "series" | "none" = "none";

  const subWithValidCid = matchedSubs.find((s) => {
    const cid = (s.targetCid || "").trim();
    return cid.length > 0 && cid !== "0";
  });
  if (subWithValidCid) {
    folderCid = subWithValidCid.targetCid.trim();
    folderScope = "season";
    folderPath =
      subWithValidCid.targetPath ||
      buildAnimeSeasonPath(params.rootPath, subWithValidCid.officialTitle, subWithValidCid.season);
  } else if (params.client) {
    const rootCid = params.rootCid || "0";
    let rootItems: any[];
    try {
      rootItems = await params.client.listFilesStrict(rootCid);
    } catch (err) {
      return {
        ok: false,
        error: "DRIVE_INSPECTION_FAILED",
        message: `检查 115 番剧根目录失败: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const matchingSeriesFolders = rootItems.filter(
      (it: any) =>
        it &&
        it.cid &&
        String(it.cid) !== String(rootCid) &&
        String(it.cid) !== "0" &&
        !it.fid &&
        isTaskMatchingAnime(String(it.n || ""), seriesTitleCandidates)
    );

    if (matchingSeriesFolders.length > 1) {
      return {
        ok: false,
        error: "AMBIGUOUS_TARGET",
        message: `在 115 根目录中匹配到 ${matchingSeriesFolders.length} 个番剧目录，请明确指定 subscriptionId 或更精确的番剧名`,
      };
    }

    if (matchingSeriesFolders.length === 1) {
      const seriesFolder = matchingSeriesFolders[0];
      const seriesCid = String(seriesFolder.cid);
      const seriesName = String(seriesFolder.n || officialTitle);

      let seriesChildren: any[];
      try {
        seriesChildren = await params.client.listFilesStrict(seriesCid);
      } catch (err) {
        return {
          ok: false,
          error: "DRIVE_INSPECTION_FAILED",
          message: `检查 115 番剧子目录失败: ${err instanceof Error ? err.message : String(err)}`,
        };
      }

      const seasonFolders = seriesChildren
        .filter(
          (it: any) =>
            it &&
            it.cid &&
            String(it.cid) !== seriesCid &&
            String(it.cid) !== "0" &&
            !it.fid
        )
        .map((it: any) => {
          const name = String(it.n || "").trim();
          const match = name.match(/^season\s*0*(\d+)$/i);
          if (!match) return null;
          return {
            cid: String(it.cid),
            name,
            season: parseInt(match[1], 10),
          };
        })
        .filter((entry): entry is { cid: string; name: string; season: number } => entry !== null);

      if (resolvedSeason !== undefined) {
        const matchedSeasons = seasonFolders.filter((sf) => sf.season === resolvedSeason);
        if (matchedSeasons.length > 1) {
          return {
            ok: false,
            error: "AMBIGUOUS_TARGET",
            message: `在《${seriesName}》下匹配到多个 Season ${resolvedSeason} 目录，请手动确认`,
          };
        }
        if (matchedSeasons.length === 1) {
          folderCid = matchedSeasons[0].cid;
          folderScope = "season";
          folderPath = joinDrivePath(params.rootPath, seriesName, matchedSeasons[0].name);
        } else {
          // NEVER fall back to deleting the parent series folder when a specific season was requested
          folderCid = null;
          folderScope = "none";
          folderPath = null;
        }
      } else {
        if (seasonFolders.length > 1) {
          return {
            ok: false,
            error: "AMBIGUOUS_TARGET",
            message: "检测到多个季度目录，请明确指定 season 或 subscriptionId",
          };
        }
        if (seasonFolders.length === 1) {
          folderCid = seasonFolders[0].cid;
          folderScope = "season";
          folderPath = joinDrivePath(params.rootPath, seriesName, seasonFolders[0].name);
        } else if (seriesCid && seriesCid !== "0") {
          folderCid = seriesCid;
          folderScope = "series";
          folderPath = joinDrivePath(params.rootPath, seriesName);
        }
      }
    }
  }

  // 5. Resolve exact matching offline tasks when client is provided
  const taskMap = new Map<string, { hash: string; name: string }>();
  if (params.client) {
    let tasks: any[];
    try {
      tasks = await params.client.getOfflineTasks();
    } catch (err) {
      return {
        ok: false,
        error: "DRIVE_INSPECTION_FAILED",
        message: `查询 115 离线任务列表失败: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    for (const t of tasks) {
      const rawHash = typeof t?.info_hash === "string" ? t.info_hash.trim() : "";
      const normHash = rawHash.toLowerCase();
      if (!normHash) continue;
      const taskName = String(t?.name || "");
      if (!isTaskMatchingAnime(taskName, taskTitleCandidates, resolvedSeason)) continue;
      if (!taskMap.has(normHash)) {
        taskMap.set(normHash, { hash: normHash, name: taskName });
      }
    }
  }

  const taskHashes = Array.from(taskMap.keys()).sort();
  const taskSummaries = taskHashes.map((hash) => taskMap.get(hash)!);
  const subscriptionIds = matchedSubs.map((s) => s.id).sort();
  const subscriptions = matchedSubs.map((s) => ({
    id: s.id,
    officialTitle: s.officialTitle,
    season: s.season,
    targetCid: s.targetCid || "",
    targetPath: s.targetPath || "",
    status: s.status,
  }));

  return {
    ok: true,
    plan: {
      officialTitle,
      season: resolvedSeason ?? null,
      folderCid,
      folderPath,
      folderScope,
      taskHashes,
      taskSummaries,
      subscriptionIds,
      subscriptions,
    },
  };
}

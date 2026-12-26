import { BangumiService } from "../bangumi";
import { ALLOWED_SUBTITLE_EXTS, evaluateFile, parseTitle } from "../../utils/parser";
import { sanitizeDriveName } from "./fs";
import type { U115Client } from "../u115";

const CHINESE_NUMERALS: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

function parseChineseOrArabicInt(token: string): number | null {
  if (/^\d+$/.test(token)) {
    const num = parseInt(token, 10);
    return Number.isFinite(num) ? num : null;
  }
  if (token in CHINESE_NUMERALS) {
    return CHINESE_NUMERALS[token];
  }
  if (token.startsWith("十") && token.length === 2 && token[1] in CHINESE_NUMERALS) {
    return 10 + CHINESE_NUMERALS[token[1]];
  }
  return null;
}

/**
 * Extracts an explicitly specified season number from a release or task title.
 * Returns null if no explicit season indicator is present.
 */
export function extractExplicitSeason(title: string): number | null {
  if (!title) return null;

  const cnMatch = title.match(/第\s*(十[一二三四五六七八九]?|[一二三四五六七八九]|\d{1,2})\s*[季期部]/);
  if (cnMatch && cnMatch[1]) {
    const num = parseChineseOrArabicInt(cnMatch[1]);
    if (num !== null && num >= 1 && num <= 20) {
      return num;
    }
  }

  const seasonWordMatch =
    title.match(/\bSeason\s*(\d{1,2})\b/i) ||
    title.match(/\b(\d{1,2})(?:st|nd|rd|th)\s*Season\b/i);
  if (seasonWordMatch && seasonWordMatch[1]) {
    const num = parseInt(seasonWordMatch[1], 10);
    if (num >= 1 && num <= 20) {
      return num;
    }
  }

  const shortSMatch = title.match(/(?:^|[\s\[【(._-])S(\d{1,2})(?:E\d+|(?=$|[\s\]】)._-]))/i);
  if (shortSMatch && shortSMatch[1]) {
    const num = parseInt(shortSMatch[1], 10);
    if (num >= 1 && num <= 20) {
      return num;
    }
  }

  return null;
}

function hasCjk(str: string): boolean {
  return /[\u4e00-\u9fff\u3040-\u30ff]/.test(str);
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Checks whether an offline task or folder name matches candidate anime names,
 * avoiding false positives on short substrings and mismatched explicit seasons.
 */
export function isTaskMatchingAnime(
  taskName: string,
  candidates: Array<string | undefined>,
  expectedSeason?: number
): boolean {
  const cleanTask = taskName.replace(/\.torrent$/i, "").trim().toLowerCase();
  if (!cleanTask) return false;

  if (expectedSeason !== undefined) {
    const taskSeason = extractExplicitSeason(taskName);
    if (taskSeason !== null && taskSeason !== expectedSeason) {
      return false;
    }
  }

  const taskBase = cleanTask.replace(/\.[a-z0-9]{2,5}$/i, "").trim();

  for (const rawCand of candidates) {
    if (!rawCand) continue;
    const cand = rawCand.trim().toLowerCase();
    if (!cand) continue;

    if (cleanTask === cand || taskBase === cand) {
      return true;
    }

    if (hasCjk(cand)) {
      if (cand.length >= 2 && cleanTask.includes(cand)) {
        return true;
      }
    } else {
      if (cand.length >= 3 && cleanTask.includes(cand)) {
        return true;
      }
      if (cand.length === 2) {
        const boundaryRegex = new RegExp(
          `(?:^|[\\s\\[【(._-])${escapeRegExp(cand)}(?:$|[\\s\\]】)._-])`,
          "i"
        );
        if (boundaryRegex.test(cleanTask)) {
          return true;
        }
      }
    }

    const reverseMinOk = hasCjk(taskBase) ? taskBase.length >= 3 : taskBase.length >= 4;
    if (reverseMinOk && cand.includes(taskBase)) {
      return true;
    }
  }

  return false;
}

function extractSubtitleLangSuffix(fileName: string, ext: string, officialTitle: string): string {
  const stem = fileName.slice(0, fileName.length - ext.length);

  const dotSuffixMatch = stem.match(
    /\.(chs|cht|sc|tc|jp|jpn|ja|en|eng|zh|zh-cn|zh-tw|zh-hans|zh-hant|chs[-_]?jp|cht[-_]?jp|jpsc|jptc|scjp|tcjp|gb|big5)$/i
  );
  if (dotSuffixMatch) {
    return `.${dotSuffixMatch[1].toLowerCase()}`;
  }

  const bracketOrTrailingMatch = stem.match(
    /(?:\[|【|\()(chs|cht|sc|tc|jpsc|jptc|scjp|tcjp|zh-hans|zh-hant|big5|jp|jpn)(?:\]|】|\))|[._-](chs|cht|sc|tc|jpsc|jptc|scjp|tcjp|zh-hans|zh-hant|big5|jp|jpn)$/i
  );
  const token = bracketOrTrailingMatch?.[1] || bracketOrTrailingMatch?.[2];
  if (token) {
    return `.${token.toLowerCase()}`;
  }

  if (!/简日|简中|简体/.test(officialTitle) && /简日|简中|简体/.test(stem)) {
    return ".chs";
  }
  if (!/繁日|繁中|繁体/.test(officialTitle) && /繁日|繁中|繁体/.test(stem)) {
    return ".cht";
  }

  return "";
}

async function flattenDirectory(
  client: U115Client,
  dirCid: string,
  seasonCid: string,
  visited: Set<string>,
  stats: { moved: number }
): Promise<void> {
  if (!dirCid || dirCid === "0" || dirCid === seasonCid || visited.has(dirCid)) {
    return;
  }
  visited.add(dirCid);

  const items = await client.listFilesStrict(dirCid);
  const subDirs: string[] = [];
  const fidsToMove: string[] = [];
  const junkFidsToDelete: string[] = [];

  for (const item of items) {
    if (item.cid && String(item.cid) !== String(dirCid) && !item.fid) {
      subDirs.push(String(item.cid));
    } else if (item.fid) {
      const fileName = String(item.n || "");
      const fileSize = typeof item.s === "number" ? item.s : undefined;
      const evaluation = evaluateFile(fileName, fileSize);
      if (evaluation === "keep_video" || evaluation === "keep_sub") {
        fidsToMove.push(String(item.fid));
      } else {
        junkFidsToDelete.push(String(item.fid));
      }
    }
  }

  for (const subCid of subDirs) {
    await flattenDirectory(client, subCid, seasonCid, visited, stats);
  }

  if (fidsToMove.length > 0) {
    const movedOk = await client.moveFiles(seasonCid, fidsToMove);
    if (movedOk) {
      stats.moved += fidsToMove.length;
    }
  }

  if (junkFidsToDelete.length > 0) {
    await client.deleteFiles(junkFidsToDelete);
  }

  const remaining = await client.listFilesStrict(dirCid);
  if (remaining.length === 0) {
    await client.deleteFiles([dirCid]);
  }
}

export async function findMainVideoFile(
  client: U115Client,
  targetCid: string
): Promise<{
  fid: string;
  name: string;
  pickcode: string;
  size: number;
} | null> {
  const videoFiles: Array<{ fid: string; name: string; pickcode: string; size: number }> = [];

  const scan = async (cid: string) => {
    const items = await client.listFiles(cid);
    for (const item of items) {
      if (item.cid && String(item.cid) !== String(cid) && !item.fid) {
        await scan(String(item.cid));
      } else if (item.fid) {
        const fileName = String(item.n || "");
        const fileSize = typeof item.s === "number" ? item.s : 0;
        const pc = String(item.pc || item.pickcode || "");
        if (evaluateFile(fileName, fileSize) === "keep_video" && pc) {
          videoFiles.push({
            fid: String(item.fid),
            name: fileName,
            pickcode: pc,
            size: fileSize,
          });
        }
      }
    }
  };

  try {
    await scan(targetCid);
  } catch (err) {
    console.error(`[115 findMainVideoFile] Error in CID ${targetCid}:`, err);
  }

  if (videoFiles.length === 0) return null;

  videoFiles.sort((a, b) => b.size - a.size);
  return videoFiles[0];
}

export async function cleanJunkAndEmptyFolders(
  client: U115Client,
  targetCid: string
): Promise<{
  deletedJunkCount: number;
  deletedEmptyDirsCount: number;
  preservedVideosCount: number;
  preservedSubsCount: number;
}> {
  let deletedJunkCount = 0;
  let deletedEmptyDirsCount = 0;
  let preservedVideosCount = 0;
  let preservedSubsCount = 0;

  const hasCustomListFiles =
    Object.prototype.hasOwnProperty.call(client, "listFiles") &&
    !Object.prototype.hasOwnProperty.call(client, "listFilesStrict");
  const readDir = (cid: string): Promise<any[]> =>
    hasCustomListFiles ? client.listFiles(cid) : client.listFilesStrict(cid);

  const processFolder = async (cid: string, isRoot: boolean): Promise<boolean> => {
    const items = await readDir(cid);
    const junkFidsToDelete: string[] = [];
    const subDirCids: string[] = [];

    for (const item of items) {
      if (item.cid && String(item.cid) !== String(cid) && !item.fid) {
        subDirCids.push(String(item.cid));
      } else if (item.fid) {
        const fileName = String(item.n || "");
        const fileSize = typeof item.s === "number" ? item.s : undefined;
        const evaluation = evaluateFile(fileName, fileSize);

        if (evaluation === "junk") {
          junkFidsToDelete.push(String(item.fid));
        } else if (evaluation === "keep_video") {
          preservedVideosCount++;
        } else if (evaluation === "keep_sub") {
          preservedSubsCount++;
        }
      }
    }

    if (junkFidsToDelete.length > 0) {
      console.log(`[115 Clean] Deleting ${junkFidsToDelete.length} junk files in CID: ${cid}`);
      const ok = await client.deleteFiles(junkFidsToDelete);
      if (ok) {
        deletedJunkCount += junkFidsToDelete.length;
      }
    }

    const emptySubDirsToDelete: string[] = [];
    for (const subCid of subDirCids) {
      const isSubEmpty = await processFolder(subCid, false);
      if (isSubEmpty) {
        emptySubDirsToDelete.push(subCid);
      }
    }

    if (emptySubDirsToDelete.length > 0) {
      console.log(`[115 Clean] Pruning ${emptySubDirsToDelete.length} empty subdirectories in CID: ${cid}`);
      const ok = await client.deleteFiles(emptySubDirsToDelete);
      if (ok) {
        deletedEmptyDirsCount += emptySubDirsToDelete.length;
      }
    }

    if (!isRoot) {
      const remaining = await readDir(cid);
      return remaining.length === 0;
    }

    return false;
  };

  try {
    await processFolder(targetCid, true);
  } catch (err) {
    console.error(`[115 Clean] Error cleaning junk & empty folders in CID ${targetCid}:`, err);
  }

  return {
    deletedJunkCount,
    deletedEmptyDirsCount,
    preservedVideosCount,
    preservedSubsCount,
  };
}

export async function scanSeasonEpisodes(
  client: U115Client,
  seasonCid: string,
  episodeOffset: number = 0,
  strict: boolean = false
): Promise<number[]> {
  if (!seasonCid || seasonCid === "0") {
    return [];
  }

  const episodes = new Set<number>();

  const collectFromItems = (items: any[]) => {
    for (const item of items) {
      if (!item || !item.fid) continue;
      const name = String(item.n || "");
      const size = typeof item.s === "number" ? item.s : undefined;
      if (evaluateFile(name, size) !== "keep_video") continue;

      const parsed = parseTitle(name);
      if (parsed.isBatch || parsed.episodes.length === 0) continue;

      const rawEp = parsed.episodes[0];
      if (!Number.isFinite(rawEp) || rawEp <= 0) continue;

      const ep =
        episodeOffset > 0 && !/S\d{1,2}E\d+/i.test(name) && rawEp > episodeOffset
          ? rawEp - episodeOffset
          : rawEp;
      episodes.add(ep);
    }
  };

  if (strict) {
    const items = await client.listFilesStrict(seasonCid);
    collectFromItems(items);

    const subDirs = items
      .filter((item: any) => item && item.cid && String(item.cid) !== String(seasonCid) && !item.fid)
      .slice(0, 5);

    for (const dir of subDirs) {
      const subItems = await client.listFilesStrict(String(dir.cid));
      collectFromItems(subItems);
    }
  } else {
    try {
      const items = await client.listFiles(seasonCid);
      collectFromItems(items);

      const subDirs = items
        .filter((item: any) => item && item.cid && String(item.cid) !== String(seasonCid) && !item.fid)
        .slice(0, 5);

      for (const dir of subDirs) {
        try {
          const subItems = await client.listFiles(String(dir.cid));
          collectFromItems(subItems);
        } catch (err) {
          console.warn(`[115 scanSeasonEpisodes] Error scanning subfolder CID ${dir.cid}:`, err);
        }
      }
    } catch (err) {
      console.warn(`[115 scanSeasonEpisodes] Error scanning CID ${seasonCid}:`, err);
    }
  }

  return Array.from(episodes).sort((a, b) => a - b);
}

export async function organizeSeasonDir(
  client: U115Client,
  animeName: string,
  season: number = 1,
  targetCid?: string,
  rootCid: string = "0",
  explicitOfficialName?: string,
  episodeOffset: number = 0
): Promise<{
  moved: number;
  renamed: number;
  sampleNames: string[];
  officialTitle: string;
  season: number;
  targetCid: string;
}> {
  if (targetCid === "0") {
    throw new Error("Refusing to organize 115 root directory (CID 0)");
  }

  let rawOfficialTitle = explicitOfficialName || animeName;
  let resolvedSeason = season;

  if (!explicitOfficialName) {
    try {
      const bgmMeta = await BangumiService.matchAnime(animeName);
      if (bgmMeta) {
        rawOfficialTitle = bgmMeta.officialTitle;
        if (season === 1 && bgmMeta.season > 1) {
          resolvedSeason = bgmMeta.season;
        }
      }
    } catch {
      // Fallback
    }
  }

  const officialTitle =
    sanitizeDriveName(rawOfficialTitle) || sanitizeDriveName(animeName) || "Anime";

  const seasonCid =
    targetCid || (await client.ensureAnimeDir(officialTitle, resolvedSeason, rootCid));

  if (!seasonCid || seasonCid === "0") {
    throw new Error("Refusing to organize 115 root directory (CID 0)");
  }

  const sStr = String(resolvedSeason).padStart(2, "0");
  const stats = { moved: 0 };
  let renamedCount = 0;
  const sampleNames: string[] = [];
  const visitedDirs = new Set<string>([seasonCid]);

  // Verify seasonCid can be strictly listed before performing any task or folder operations
  const initialSeasonItems = await client.listFilesStrict(seasonCid);
  const seasonSubDirCids = new Set<string>(
    initialSeasonItems
      .filter((it: any) => it.cid && String(it.cid) !== String(seasonCid) && !it.fid)
      .map((it: any) => String(it.cid))
  );
  const seasonFileFids = new Set<string>(
    initialSeasonItems.filter((it: any) => it.fid).map((it: any) => String(it.fid))
  );

  // Step 1: Scan offline task list
  const tasks = await client.getOfflineTasks();
  const matchingTasks = tasks.filter(
    (t) =>
      (t.status === 2 || t.percentDone === 100) &&
      t.file_id &&
      isTaskMatchingAnime(
        String(t.name || ""),
        [animeName, rawOfficialTitle, officialTitle],
        resolvedSeason
      )
  );

  for (const t of matchingTasks) {
    const taskFileId = String(t.file_id);
    if (
      taskFileId === seasonCid ||
      taskFileId === "0" ||
      seasonSubDirCids.has(taskFileId) ||
      seasonFileFids.has(taskFileId)
    ) {
      continue;
    }

    const innerItems = await client.listFiles(taskFileId);
    if (innerItems.length > 0) {
      await flattenDirectory(client, taskFileId, seasonCid, visitedDirs, stats);
    } else {
      const success = await client.moveFiles(seasonCid, [taskFileId]);
      if (success) stats.moved += 1;
    }
  }

  // Step 2: Recursively flatten subfolders inside seasonCid using strict listing
  const seasonItems = await client.listFilesStrict(seasonCid);
  const subDirs = seasonItems.filter(
    (it: any) => it.cid && String(it.cid) !== String(seasonCid) && !it.fid
  );

  for (const dir of subDirs) {
    await flattenDirectory(client, String(dir.cid), seasonCid, visitedDirs, stats);
  }

  // Step 3: Clean junk and rename media/subtitle files to standard format
  const currentFiles = await client.listFilesStrict(seasonCid);
  const junkFidsToDelete: string[] = [];
  const keptFiles: Array<{ file: any; evaluation: "keep_video" | "keep_sub" }> = [];
  const occupiedNames = new Set<string>();

  for (const file of currentFiles) {
    if (!file.fid) continue;
    const oldName = String(file.n || "");
    const fileSize = typeof file.s === "number" ? file.s : undefined;
    const evaluation = evaluateFile(oldName, fileSize);

    if (evaluation === "junk") {
      junkFidsToDelete.push(String(file.fid));
    } else {
      keptFiles.push({ file, evaluation });
      occupiedNames.add(oldName.toLowerCase());
    }
  }

  if (junkFidsToDelete.length > 0) {
    console.log(`[115 Organize] Deleting ${junkFidsToDelete.length} junk files...`);
    await client.deleteFiles(junkFidsToDelete);
  }

  for (const { file, evaluation } of keptFiles) {
    const oldName = String(file.n || "");
    const parsed = parseTitle(oldName);
    const extMatch = oldName.match(/\.([a-zA-Z0-9]+)$/);
    const ext = extMatch ? `.${extMatch[1]}` : ".mkv";
    const isSubtitle = evaluation === "keep_sub" || ALLOWED_SUBTITLE_EXTS.has(ext.toLowerCase());

    if (parsed.episodes.length > 0) {
      let epNum = parsed.episodes[0];
      if (
        episodeOffset > 0 &&
        !/S\d{1,2}E\d+/i.test(oldName) &&
        epNum > episodeOffset
      ) {
        epNum = epNum - episodeOffset;
      }
      const epStr = String(epNum).padStart(2, "0");
      const subLangSuffix = isSubtitle
        ? extractSubtitleLangSuffix(oldName, ext, officialTitle)
        : "";

      const desiredBase = `${officialTitle} S${sStr}E${epStr}${subLangSuffix}`;
      let finalName = `${desiredBase}${ext}`;

      if (
        finalName.toLowerCase() !== oldName.toLowerCase() &&
        occupiedNames.has(finalName.toLowerCase())
      ) {
        let counter = 2;
        while (counter <= 99) {
          const candidate = `${desiredBase} (${counter})${ext}`;
          if (
            candidate.toLowerCase() === oldName.toLowerCase() ||
            !occupiedNames.has(candidate.toLowerCase())
          ) {
            finalName = candidate;
            break;
          }
          counter++;
        }
      }

      if (oldName !== finalName) {
        const success = await client.renameFile(String(file.fid), finalName);
        if (success) {
          occupiedNames.delete(oldName.toLowerCase());
          occupiedNames.add(finalName.toLowerCase());
          renamedCount += 1;
          if (sampleNames.length < 3) {
            sampleNames.push(finalName);
          }
        }
      } else if (sampleNames.length < 3) {
        sampleNames.push(finalName);
      }
    }
  }

  return {
    moved: stats.moved,
    renamed: renamedCount,
    sampleNames,
    officialTitle,
    season: resolvedSeason,
    targetCid: seasonCid,
  };
}

export async function deleteAnimeAndTasks(
  client: U115Client,
  animeName: string,
  rootCid: string = "0",
  explicitCid?: string
): Promise<{ deletedFolder: boolean; deletedTasksCount: number; officialTitle: string }> {
  let rawOfficialTitle = animeName;
  let resolvedSeason: number | undefined = extractExplicitSeason(animeName) ?? undefined;
  try {
    const bgmMeta = await BangumiService.matchAnime(animeName);
    if (bgmMeta) {
      rawOfficialTitle = bgmMeta.officialTitle;
      if (resolvedSeason === undefined) {
        resolvedSeason = bgmMeta.season;
      }
    }
  } catch {}

  const officialTitle =
    sanitizeDriveName(rawOfficialTitle) || sanitizeDriveName(animeName) || animeName;

  const tasks = await client.getOfflineTasks();
  const matchingTasks = tasks.filter((t) =>
    isTaskMatchingAnime(
      String(t.name || ""),
      [animeName, rawOfficialTitle, officialTitle],
      resolvedSeason
    )
  );

  let deletedTasksCount = 0;
  if (matchingTasks.length > 0) {
    const hashes = matchingTasks.map((t) => String(t.info_hash)).filter(Boolean);
    if (hashes.length > 0) {
      const success = await client.deleteOfflineTasks(hashes, true);
      if (success) {
        deletedTasksCount = hashes.length;
      }
    }
  }

  let folderCidToDelete = explicitCid;
  if (!folderCidToDelete) {
    const rootItems = await client.listFilesStrict(rootCid);
    const targetFolder = rootItems.find(
      (it: any) =>
        it.cid &&
        String(it.cid) !== String(rootCid) &&
        !it.fid &&
        isTaskMatchingAnime(String(it.n || ""), [animeName, rawOfficialTitle, officialTitle])
    );
    if (targetFolder) {
      folderCidToDelete = String(targetFolder.cid);
    }
  }

  let deletedFolder = false;
  if (folderCidToDelete && folderCidToDelete !== "0") {
    deletedFolder = await client.deleteFiles([folderCidToDelete]);
    console.log(`[115 DeleteAnime] Deleted folder CID: ${folderCidToDelete} (result: ${deletedFolder})`);
  }

  return {
    deletedFolder,
    deletedTasksCount,
    officialTitle,
  };
}

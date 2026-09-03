import { BangumiService } from "../bangumi";
import { evaluateFile, parseTitle } from "../../utils/parser";
import type { U115Client } from "../u115";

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
      if (item.cid && String(item.cid) !== String(cid)) {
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

  const processFolder = async (cid: string, isRoot: boolean): Promise<boolean> => {
    const items = await client.listFiles(cid);
    const junkFidsToDelete: string[] = [];
    const subDirCids: string[] = [];

    for (const item of items) {
      if (item.cid && String(item.cid) !== String(cid)) {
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
      const remaining = await client.listFiles(cid);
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

export async function organizeSeasonDir(
  client: U115Client,
  animeName: string,
  season: number = 1,
  targetCid?: string,
  rootCid: string = "0",
  explicitOfficialName?: string
): Promise<{ moved: number; renamed: number; sampleNames: string[]; officialTitle: string; season: number }> {
  let officialTitle = explicitOfficialName || animeName;
  let resolvedSeason = season;

  if (!explicitOfficialName) {
    try {
      const bgmMeta = await BangumiService.matchAnime(animeName);
      if (bgmMeta) {
        officialTitle = bgmMeta.officialTitle;
        if (season === 1 && bgmMeta.season > 1) {
          resolvedSeason = bgmMeta.season;
        }
      }
    } catch {
      // Fallback
    }
  }

  const seasonCid = targetCid || (await client.ensureAnimeDir(officialTitle, resolvedSeason, rootCid));
  const sStr = String(resolvedSeason).padStart(2, "0");
  let movedCount = 0;
  let renamedCount = 0;
  const sampleNames: string[] = [];

  // Step 1: Scan offline task list
  const tasks = await client.getOfflineTasks();
  const matchingTasks = tasks.filter(
    (t) =>
      (t.name.toLowerCase().includes(animeName.toLowerCase()) ||
        animeName.toLowerCase().includes(t.name.toLowerCase()) ||
        (officialTitle && t.name.toLowerCase().includes(officialTitle.toLowerCase()))) &&
      (t.status === 2 || t.percentDone === 100) &&
      t.file_id
  );

  const taskFidsToDelete: string[] = [];

  for (const t of matchingTasks) {
    const taskFileId = String(t.file_id);
    if (taskFileId === seasonCid) continue;

    const innerItems = await client.listFiles(taskFileId);
    if (innerItems.length > 0) {
      const mediaFids: string[] = [];
      for (const item of innerItems) {
        if (item.fid) mediaFids.push(String(item.fid));
      }
      if (mediaFids.length > 0) {
        const success = await client.moveFiles(seasonCid, mediaFids);
        if (success) {
          movedCount += mediaFids.length;
          taskFidsToDelete.push(taskFileId);
        }
      } else {
        taskFidsToDelete.push(taskFileId);
      }
    } else {
      const success = await client.moveFiles(seasonCid, [taskFileId]);
      if (success) movedCount += 1;
    }
  }

  if (taskFidsToDelete.length > 0) {
    console.log(`[115 Organize] Deleting ${taskFidsToDelete.length} obsolete task folders...`);
    await client.deleteFiles(taskFidsToDelete);
  }

  // Step 2: Flatten subfolders inside seasonCid
  const seasonItems = await client.listFiles(seasonCid);
  const subDirs = seasonItems.filter((it: any) => it.cid && String(it.cid) !== String(seasonCid));
  const subDirsToDelete: string[] = [];

  for (const dir of subDirs) {
    const dirCid = String(dir.cid);
    const innerFiles = await client.listFiles(dirCid);
    const fidsToMove: string[] = [];
    for (const f of innerFiles) {
      if (f.fid) fidsToMove.push(String(f.fid));
    }
    if (fidsToMove.length > 0) {
      const success = await client.moveFiles(seasonCid, fidsToMove);
      if (success) {
        movedCount += fidsToMove.length;
        subDirsToDelete.push(dirCid);
      }
    } else {
      subDirsToDelete.push(dirCid);
    }
  }

  if (subDirsToDelete.length > 0) {
    console.log(`[115 Organize] Deleting ${subDirsToDelete.length} empty nested subfolders inside Season dir...`);
    await client.deleteFiles(subDirsToDelete);
  }

  // Step 3: Rename files to standard format
  const currentFiles = await client.listFiles(seasonCid);
  const junkFidsToDelete: string[] = [];

  for (const file of currentFiles) {
    if (!file.fid) continue;
    const oldName = file.n;
    const lower = oldName.toLowerCase();

    if (
      lower.endsWith(".url") ||
      lower.endsWith(".torrent") ||
      lower.endsWith(".htm") ||
      lower.endsWith(".html") ||
      (lower.endsWith(".txt") &&
        (lower.includes("thz") ||
          lower.includes("url") ||
          lower.includes("声明") ||
          lower.includes("更多") ||
          lower.includes("发布")))
    ) {
      junkFidsToDelete.push(String(file.fid));
      continue;
    }

    const parsed = parseTitle(oldName);
    const extMatch = oldName.match(/\.([a-zA-Z0-9]+)$/);
    const ext = extMatch ? `.${extMatch[1]}` : ".mkv";

    if (parsed.episodes.length > 0) {
      const epNum = parsed.episodes[0];
      const epStr = String(epNum).padStart(2, "0");
      const standardName = `${officialTitle} S${sStr}E${epStr}${ext}`;

      if (oldName !== standardName) {
        const success = await client.renameFile(String(file.fid), standardName);
        if (success) {
          renamedCount += 1;
          if (sampleNames.length < 3) {
            sampleNames.push(standardName);
          }
        }
      } else if (sampleNames.length < 3) {
        sampleNames.push(standardName);
      }
    }
  }

  if (junkFidsToDelete.length > 0) {
    console.log(`[115 Organize] Deleting ${junkFidsToDelete.length} junk ad files...`);
    await client.deleteFiles(junkFidsToDelete);
  }

  return {
    moved: movedCount,
    renamed: renamedCount,
    sampleNames,
    officialTitle,
    season: resolvedSeason,
  };
}

export async function deleteAnimeAndTasks(
  client: U115Client,
  animeName: string,
  rootCid: string = "0",
  explicitCid?: string
): Promise<{ deletedFolder: boolean; deletedTasksCount: number; officialTitle: string }> {
  let officialTitle = animeName;
  try {
    const bgmMeta = await BangumiService.matchAnime(animeName);
    if (bgmMeta) {
      officialTitle = bgmMeta.officialTitle;
    }
  } catch {}

  const tasks = await client.getOfflineTasks();
  const matchingTasks = tasks.filter(
    (t) =>
      t.name.toLowerCase().includes(animeName.toLowerCase()) ||
      animeName.toLowerCase().includes(t.name.toLowerCase()) ||
      (officialTitle && t.name.toLowerCase().includes(officialTitle.toLowerCase()))
  );

  let deletedTasksCount = 0;
  if (matchingTasks.length > 0) {
    const hashes = matchingTasks.map((t) => String(t.info_hash)).filter(Boolean);
    const success = await client.deleteOfflineTasks(hashes, true);
    if (success) {
      deletedTasksCount = hashes.length;
    }
  }

  let folderCidToDelete = explicitCid;
  if (!folderCidToDelete) {
    const rootItems = await client.listFiles(rootCid);
    const targetFolder = rootItems.find(
      (it: any) =>
        it.cid &&
        (it.n === animeName || it.n === officialTitle || it.n.toLowerCase().includes(animeName.toLowerCase()))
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

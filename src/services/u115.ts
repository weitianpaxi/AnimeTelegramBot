import { API_ENDPOINTS, DEFAULT_USER_AGENT } from "../config/constants";
import {
  LoginSession,
  U115AddDirResponse,
  U115FileListResponse,
  U115NavResponse,
  U115OfflineTaskResponse,
  U115QrLoginResponse,
  U115QrStatusResponse,
  U115QrTokenData,
  U115QrTokenResponse,
  U115UserInfo,
} from "../types";
import { evaluateFile, parseTitle } from "../utils/parser";
import { BangumiService } from "./bangumi";
import { m115Encode, m115Decode } from "../utils/crypto115";

export class U115Client {
  private cookie: string;
  private headers: HeadersInit;

  constructor(cookie: string) {
    this.cookie = cookie;
    this.headers = {
      "User-Agent": DEFAULT_USER_AGENT,
      Origin: "https://115.com",
      Referer: "https://115.com/",
      Cookie: this.cookie,
    };
  }

  /**
   * Request a QR login token from 115.
   */
  static async requestQrToken(): Promise<U115QrTokenData | null> {
    try {
      const res = await fetch(API_ENDPOINTS.U115_QR_TOKEN, {
        headers: { "User-Agent": DEFAULT_USER_AGENT },
      });
      const data = (await res.json()) as U115QrTokenResponse;
      if (data && data.state === 1 && data.data) {
        return data.data;
      }
      return null;
    } catch (err) {
      console.error("[115 QR Token] Error requesting 115 QR token:", err);
      return null;
    }
  }

  /**
   * Generates QR image URL for a given UID.
   */
  static getQrImageUrl(uid: string): string {
    return `${API_ENDPOINTS.U115_QR_IMAGE}?uid=${encodeURIComponent(uid)}`;
  }

  /**
   * Check status of QR code scanning and confirmation on mobile.
   */
  static async getQrStatus(session: LoginSession): Promise<{ status: number; msg?: string }> {
    try {
      const params = new URLSearchParams({
        uid: session.uid,
        time: String(session.time),
        sign: session.sign,
        _: String(Date.now()),
      });

      const res = await fetch(`${API_ENDPOINTS.U115_QR_STATUS}?${params.toString()}`, {
        headers: { "User-Agent": DEFAULT_USER_AGENT },
      });
      const data = (await res.json()) as U115QrStatusResponse;
      if (data && data.data) {
        return {
          status: data.data.status,
          msg: data.data.msg,
        };
      }
      return { status: -1, msg: data?.message || "Unknown error" };
    } catch (err) {
      console.error("[115 QR Status] Error checking QR status:", err);
      return { status: -1, msg: String(err) };
    }
  }

  /**
   * Exchange confirmed QR login for user session cookie.
   */
  static async loginWithQr(uid: string): Promise<{ cookie: string; user_name: string } | null> {
    try {
      const body = new URLSearchParams({
        app: "web",
        account: uid,
      });

      const res = await fetch(API_ENDPOINTS.U115_QR_LOGIN, {
        method: "POST",
        headers: {
          "User-Agent": DEFAULT_USER_AGENT,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
      });

      const data = (await res.json()) as U115QrLoginResponse;
      if (data && data.state === 1 && data.data?.cookie) {
        const cookieStr = Object.entries(data.data.cookie)
          .map(([k, v]) => `${k}=${v}`)
          .join("; ");
        return {
          cookie: cookieStr,
          user_name: data.data.user_name || "115 User",
        };
      }
      return null;
    } catch (err) {
      console.error("[115 QR Login] Error logging in with QR:", err);
      return null;
    }
  }

  /**
   * Validates cookie and fetches current user info.
   */
  async getUserInfo(): Promise<U115UserInfo | null> {
    try {
      const res = await fetch(API_ENDPOINTS.U115_NAV, {
        headers: this.headers,
      });
      const data = (await res.json()) as U115NavResponse;
      return data.state && data.data ? data.data : null;
    } catch (err) {
      console.error("[115 User Info] Error fetching 115 user info:", err);
      return null;
    }
  }

  /**
   * Retrieves subfolder list, current path string, and parent CID for directory browsing.
   */
  async listSubFolders(
    cid: string
  ): Promise<{ folders: Array<{ cid: string; name: string }>; currentPath: string; parentCid: string }> {
    try {
      const params = new URLSearchParams({
        aid: "1",
        cid: String(cid),
        limit: "100",
        show_dir: "1",
      });

      const res = await fetch(`${API_ENDPOINTS.U115_FILES}?${params.toString()}`, {
        headers: this.headers,
      });
      const data = (await res.json()) as any;
      const items = data.state && Array.isArray(data.data) ? data.data : [];

      // Filter subfolders (items with cid that is different from current cid)
      const folders = items
        .filter((it: any) => it.cid && String(it.cid) !== String(cid))
        .map((it: any) => ({
          cid: String(it.cid),
          name: String(it.n),
        }));

      // Calculate path from breadcrumbs
      const pathArr = Array.isArray(data.path) ? data.path : [];
      const pathSegments = pathArr
        .map((p: any) => (p.name === "根目录" ? "" : p.name))
        .filter(Boolean);
      const currentPath = pathSegments.length > 0 ? `/${pathSegments.join("/")}` : "/";

      // Calculate parent CID
      let parentCid = "0";
      if (pathArr.length >= 2) {
        parentCid = String(pathArr[pathArr.length - 2].cid);
      }

      return { folders, currentPath, parentCid };
    } catch (err) {
      console.error(`[115 listSubFolders] Error listing subfolders for CID ${cid}:`, err);
      return { folders: [], currentPath: "/", parentCid: "0" };
    }
  }

  /**
   * Resolves a multi-level path string (e.g. "/影视/动漫" or "动漫") into a target 115 CID.
   * Recursively traverses / creates folders as needed.
   */
  async resolvePathToCid(
    pathStr: string,
    baseCid: string = "0"
  ): Promise<{ cid: string; path: string }> {
    const cleanPath = pathStr.replace(/^[\\\/]+|[\\\/]+$/g, "").trim();
    if (!cleanPath) {
      return { cid: "0", path: "/" };
    }

    const segments = cleanPath.split(/[\\\/]+/).map((s) => s.trim()).filter(Boolean);
    let currentCid = baseCid;

    for (const seg of segments) {
      currentCid = await this.mkdir(currentCid, seg);
    }

    return {
      cid: currentCid,
      path: `/${segments.join("/")}`,
    };
  }

  /**
   * Lists files and folders inside a given directory CID.
   */
  async listFiles(cid: string): Promise<any[]> {
    try {
      const params = new URLSearchParams({
        aid: "1",
        cid: String(cid),
        limit: "100",
        show_dir: "1",
      });

      const res = await fetch(`${API_ENDPOINTS.U115_FILES}?${params.toString()}`, {
        headers: this.headers,
      });
      const data = (await res.json()) as any;
      return data.state && Array.isArray(data.data) ? data.data : [];
    } catch (err) {
      console.error(`[115 listFiles] Error listing CID ${cid}:`, err);
      return [];
    }
  }

  /**
   * Finds or creates a directory with given name under parent PID.
   */
  async mkdir(pid: string, name: string): Promise<string> {
    try {
      const items = await this.listFiles(pid);
      const existing = items.find((item: any) => item.n === name);
      const existingCid = existing ? (existing.cid ?? existing.fid ?? existing.file_id ?? existing.id) : undefined;
      if (existingCid !== undefined) {
        console.log(`[115 mkdir] Found existing folder "${name}" (CID: ${existingCid}) in parent ${pid}`);
        return String(existingCid);
      }

      const body = new URLSearchParams({
        pid,
        cname: name,
      });

      const addRes = await fetch(API_ENDPOINTS.U115_FILES_ADD, {
        method: "POST",
        headers: {
          ...this.headers,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
      });

      const addData: any = await addRes.json();
      const createdCid =
        addData.cid ??
        addData.file_id ??
        addData.category_id ??
        (addData.data && (addData.data.cid ?? addData.data.file_id ?? addData.data.category_id)) ??
        addData.id;

      if (addData.state && createdCid !== undefined) {
        console.log(`[115 mkdir] Created new folder "${name}" (CID: ${createdCid}) in parent ${pid}`);
        return String(createdCid);
      }

      console.warn(`[115 mkdir] Failed to create folder "${name}", fallback to parent ${pid}:`, addData);
      return pid;
    } catch (err) {
      console.error(`[115 mkdir] Error in mkdir (${name} in ${pid}):`, err);
      return pid;
    }
  }

  /**
   * Ensures the anime directory structure `/[Anime Name]/Season [N]/` exists.
   */
  async ensureAnimeDir(
    animeName: string,
    season: number = 1,
    rootCid: string = "0"
  ): Promise<string> {
    const animeCid = await this.mkdir(rootCid, animeName);
    const seasonCid = await this.mkdir(animeCid, `Season ${season}`);
    console.log(`[115 Dir] Target folder for "${animeName} S${season}" is CID: ${seasonCid}`);
    return seasonCid;
  }

  /**
   * Ensures the dedicated direct download folder (e.g. "磁力下载") exists under base CID.
   */
  async ensureDirectDownloadDir(
    rootCid: string = "0",
    folderName: string = "磁力下载"
  ): Promise<{ cid: string; path: string }> {
    const targetCid = await this.mkdir(rootCid, folderName);
    console.log(`[115 Dir] Direct download target folder "${folderName}" is CID: ${targetCid}`);
    return { cid: targetCid, path: folderName };
  }

  /**
   * Adds batch offline download magnet tasks into the target directory.
   */
  async addOfflineTasks(
    magnets: string[],
    targetCid: string
  ): Promise<U115OfflineTaskResponse> {
    try {
      console.log(`[115 Offline Push] Sending ${magnets.length} magnets to CID: ${targetCid}`);
      console.log(`[115 Offline Push] First Magnet Sample: ${magnets[0]}`);

      const body = new URLSearchParams();
      magnets.forEach((m, idx) => {
        body.append(`url[${idx}]`, m);
      });
      if (targetCid && targetCid !== "0") {
        body.append("wp_path_id", targetCid);
      }

      const res = await fetch(API_ENDPOINTS.U115_OFFLINE_ADD, {
        method: "POST",
        headers: {
          ...this.headers,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
      });

      const text = await res.text();
      console.log(`[115 Offline Response Raw]: ${text}`);

      let data: U115OfflineTaskResponse;
      try {
        data = JSON.parse(text) as U115OfflineTaskResponse;
      } catch {
        return {
          state: false,
          error_msg: `115 API 返回了非 JSON 数据: ${text.slice(0, 100)}`,
        };
      }

      return data;
    } catch (err) {
      console.error("[115 Offline Push] Exception:", err);
      return {
        state: false,
        error_msg: String(err),
      };
    }
  }

  /**
   * Moves files or folders to a target parent directory CID.
   */
  async moveFiles(targetCid: string, fids: string[]): Promise<boolean> {
    if (fids.length === 0) return true;
    try {
      const body = new URLSearchParams();
      body.append("pid", targetCid);
      fids.forEach((fid, idx) => {
        body.append(`fid[${idx}]`, fid);
      });

      const res = await fetch(API_ENDPOINTS.U115_FILES_MOVE, {
        method: "POST",
        headers: {
          ...this.headers,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
      });
      const data: any = await res.json();
      return !!data.state;
    } catch (err) {
      console.error(`[115 moveFiles] Error moving to ${targetCid}:`, err);
      return false;
    }
  }

  /**
   * Renames a single file or folder in 115.
   */
  async renameFile(fid: string, newName: string): Promise<boolean> {
    try {
      const body = new URLSearchParams({
        fid: String(fid),
        file_name: newName,
      });

      const res = await fetch(API_ENDPOINTS.U115_FILES_EDIT, {
        method: "POST",
        headers: {
          ...this.headers,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
      });
      const data: any = await res.json();
      return !!data.state;
    } catch (err) {
      console.error(`[115 renameFile] Error renaming ${fid} to "${newName}":`, err);
      return false;
    }
  }

  /**
   * Deletes files or folders to recycle bin.
   */
  async deleteFiles(fids: string[]): Promise<boolean> {
    if (fids.length === 0) return true;
    try {
      const body = new URLSearchParams();
      fids.forEach((fid, idx) => {
        body.append(`fid[${idx}]`, fid);
      });

      const res = await fetch(API_ENDPOINTS.U115_FILES_DELETE, {
        method: "POST",
        headers: {
          ...this.headers,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
      });
      const data: any = await res.json();
      return !!data.state;
    } catch (err) {
      console.error("[115 deleteFiles] Error deleting files:", err);
      return false;
    }
  }

  /**
   * Deletes offline tasks by their info_hashes.
   */
  async deleteOfflineTasks(hashes: string[], deleteFilesFlag: boolean = true): Promise<boolean> {
    if (hashes.length === 0) return true;
    try {
      const body = new URLSearchParams();
      hashes.forEach((h, idx) => {
        body.append(`hash[${idx}]`, h);
      });
      body.append("flag", deleteFilesFlag ? "1" : "0");

      const res = await fetch(API_ENDPOINTS.U115_OFFLINE_DEL, {
        method: "POST",
        headers: {
          ...this.headers,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
      });
      const data: any = await res.json();
      return !!data.state;
    } catch (err) {
      console.error("[115 deleteOfflineTasks] Error:", err);
      return false;
    }
  }

  /**
   * Deletes an anime directory and all its offline download tasks from 115.
   */
  async deleteAnimeAndTasks(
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

    // 1. Delete matching offline tasks
    const tasks = await this.getOfflineTasks();
    const matchingTasks = tasks.filter(
      (t) =>
        t.name.toLowerCase().includes(animeName.toLowerCase()) ||
        animeName.toLowerCase().includes(t.name.toLowerCase()) ||
        (officialTitle && t.name.toLowerCase().includes(officialTitle.toLowerCase()))
    );

    let deletedTasksCount = 0;
    if (matchingTasks.length > 0) {
      const hashes = matchingTasks.map((t) => String(t.info_hash)).filter(Boolean);
      const success = await this.deleteOfflineTasks(hashes, true);
      if (success) {
        deletedTasksCount = hashes.length;
      }
    }

    // 2. Locate and delete anime directory under rootCid
    let folderCidToDelete = explicitCid;
    if (!folderCidToDelete) {
      const rootItems = await this.listFiles(rootCid);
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
      deletedFolder = await this.deleteFiles([folderCidToDelete]);
      console.log(`[115 DeleteAnime] Deleted folder CID: ${folderCidToDelete} (result: ${deletedFolder})`);
    }

    return {
      deletedFolder,
      deletedTasksCount,
      officialTitle,
    };
  }

  /**
   * Gets list of all offline tasks.
   */
  async getOfflineTasks(): Promise<any[]> {
    try {
      const res = await fetch(API_ENDPOINTS.U115_OFFLINE_TASKS, {
        headers: this.headers,
      });
      const data: any = await res.json();
      return data.tasks && Array.isArray(data.tasks) ? data.tasks : [];
    } catch (err) {
      console.error("[115 getOfflineTasks] Error:", err);
      return [];
    }
  }

  /**
   * Organizes and standardizes media files inside `/[Anime Name]/Season [N]/`:
   * 1. Matches official title and real season number with Bangumi.
   * 2. Collects completed task files matching anime name into target Season folder.
   * 3. Flattens nested episode subfolders inside Season folder.
   * 4. Renames all media files to standard TV naming: `[OfficialAnimeName] S[0N]E[0N].[ext]`.
   */
  async organizeSeasonDir(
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
        // Fallback to original animeName
      }
    }

    const seasonCid = targetCid || (await this.ensureAnimeDir(officialTitle, resolvedSeason, rootCid));
    const sStr = String(resolvedSeason).padStart(2, "0");
    let movedCount = 0;
    let renamedCount = 0;
    const sampleNames: string[] = [];

    // Step 1: Scan offline task list for finished downloads matching anime name
    const tasks = await this.getOfflineTasks();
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

      const innerItems = await this.listFiles(taskFileId);
      if (innerItems.length > 0) {
        // Folder from torrent: move all media and subtitle files inside to seasonCid
        const mediaFids: string[] = [];
        for (const item of innerItems) {
          if (item.fid) mediaFids.push(String(item.fid));
        }
        if (mediaFids.length > 0) {
          const success = await this.moveFiles(seasonCid, mediaFids);
          if (success) {
            movedCount += mediaFids.length;
            taskFidsToDelete.push(taskFileId);
          }
        } else {
          taskFidsToDelete.push(taskFileId);
        }
      } else {
        // Direct file
        const success = await this.moveFiles(seasonCid, [taskFileId]);
        if (success) movedCount += 1;
      }
    }

    if (taskFidsToDelete.length > 0) {
      console.log(`[115 Organize] Deleting ${taskFidsToDelete.length} obsolete task folders...`);
      await this.deleteFiles(taskFidsToDelete);
    }

    // Step 2: Flatten any subfolders currently inside seasonCid and delete them
    const seasonItems = await this.listFiles(seasonCid);
    const subDirs = seasonItems.filter((it: any) => it.cid && String(it.cid) !== String(seasonCid));
    const subDirsToDelete: string[] = [];

    for (const dir of subDirs) {
      const dirCid = String(dir.cid);
      const innerFiles = await this.listFiles(dirCid);
      const fidsToMove: string[] = [];
      for (const f of innerFiles) {
        if (f.fid) fidsToMove.push(String(f.fid));
      }
      if (fidsToMove.length > 0) {
        const success = await this.moveFiles(seasonCid, fidsToMove);
        if (success) {
          movedCount += fidsToMove.length;
          subDirsToDelete.push(dirCid);
        }
      } else {
        // Empty directory
        subDirsToDelete.push(dirCid);
      }
    }

    if (subDirsToDelete.length > 0) {
      console.log(`[115 Organize] Deleting ${subDirsToDelete.length} empty nested subfolders inside Season dir...`);
      await this.deleteFiles(subDirsToDelete);
    }

    // Step 3: Rename all files in seasonCid to standard format
    const currentFiles = await this.listFiles(seasonCid);
    const junkFidsToDelete: string[] = [];

    for (const file of currentFiles) {
      if (!file.fid) continue;
      const oldName = file.n;
      const lower = oldName.toLowerCase();

      // Clean up common useless metadata / ad files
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

      // Extract episode number
      const parsed = parseTitle(oldName);
      const extMatch = oldName.match(/\.([a-zA-Z0-9]+)$/);
      const ext = extMatch ? `.${extMatch[1]}` : ".mkv";

      if (parsed.episodes.length > 0) {
        const epNum = parsed.episodes[0];
        const epStr = String(epNum).padStart(2, "0");
        const standardName = `${officialTitle} S${sStr}E${epStr}${ext}`;

        if (oldName !== standardName) {
          const success = await this.renameFile(String(file.fid), standardName);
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
      await this.deleteFiles(junkFidsToDelete);
    }

    return {
      moved: movedCount,
      renamed: renamedCount,
      sampleNames,
      officialTitle,
      season: resolvedSeason,
    };
  }

  /**
   * Recursively scans a target directory CID, deletes all ad/junk files
   * (keeping only valid whitelisted videos >= 10MB and subtitles),
   * and prunes any subfolders that become empty after cleaning.
   */
  async cleanJunkAndEmptyFolders(targetCid: string): Promise<{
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
      const items = await this.listFiles(cid);
      const junkFidsToDelete: string[] = [];
      const subDirCids: string[] = [];

      for (const item of items) {
        if (item.cid && String(item.cid) !== String(cid)) {
          // Subfolder
          subDirCids.push(String(item.cid));
        } else if (item.fid) {
          // File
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

      // Batch delete junk files in current folder
      if (junkFidsToDelete.length > 0) {
        console.log(`[115 Clean] Deleting ${junkFidsToDelete.length} junk files in CID: ${cid}`);
        const ok = await this.deleteFiles(junkFidsToDelete);
        if (ok) {
          deletedJunkCount += junkFidsToDelete.length;
        }
      }

      // Recursively process subdirectories
      const emptySubDirsToDelete: string[] = [];
      for (const subCid of subDirCids) {
        const isSubEmpty = await processFolder(subCid, false);
        if (isSubEmpty) {
          emptySubDirsToDelete.push(subCid);
        }
      }

      // Batch delete empty subdirectories
      if (emptySubDirsToDelete.length > 0) {
        console.log(`[115 Clean] Pruning ${emptySubDirsToDelete.length} empty subdirectories in CID: ${cid}`);
        const ok = await this.deleteFiles(emptySubDirsToDelete);
        if (ok) {
          deletedEmptyDirsCount += emptySubDirsToDelete.length;
        }
      }

      // Check if this folder itself is now empty (if not the root target directory)
      if (!isRoot) {
        const remaining = await this.listFiles(cid);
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

  /**
   * Finds the primary/largest video file in the target directory (recursively).
   * Returns its fid, name, pickcode (pc), and file size.
   */
  async findMainVideoFile(targetCid: string): Promise<{
    fid: string;
    name: string;
    pickcode: string;
    size: number;
  } | null> {
    const videoFiles: Array<{ fid: string; name: string; pickcode: string; size: number }> = [];

    const scan = async (cid: string) => {
      const items = await this.listFiles(cid);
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

    // Sort by file size descending to pick the main feature / episode
    videoFiles.sort((a, b) => b.size - a.size);
    return videoFiles[0];
  }

  /**
   * Finds the video file belonging specifically to an offline task (by info_hash or task name).
   * Prevents previous files in target directory from being mistakenly returned.
   */
  async findTaskVideoFile(
    taskHash: string,
    targetCid: string,
    fallbackName?: string
  ): Promise<{
    status: "completed" | "downloading" | "failed" | "not_found";
    percentDone?: number;
    video?: {
      fid: string;
      name: string;
      pickcode: string;
      size: number;
    };
    taskFolderCid?: string;
    error_msg?: string;
  }> {
    const hashClean = taskHash.trim().toLowerCase();

    // 1. Fetch current offline tasks
    const tasks = await this.getOfflineTasks();
    const task = tasks.find((t) => {
      const h = String(t.info_hash || "").toLowerCase();
      if (h && h === hashClean) return true;
      if (t.url && t.url.toLowerCase().includes(hashClean)) return true;
      if (fallbackName && t.name) {
        const cleanName = fallbackName.replace(/\.torrent$/i, "").toLowerCase();
        if (t.name.toLowerCase().includes(cleanName) || cleanName.includes(t.name.toLowerCase())) {
          return true;
        }
      }
      return false;
    });

    if (task) {
      if (task.status === -1) {
        return {
          status: "failed",
          error_msg: task.error_msg || "115 离线下载失败",
        };
      }

      const percent = typeof task.percentDone === "number" ? task.percentDone : 0;
      if (task.status === 1 || task.status === 0 || percent < 100) {
        return {
          status: "downloading",
          percentDone: percent,
        };
      }

      // Completed task (status === 2 or percent === 100)
      let taskFolderCid: string | undefined = undefined;
      let video: { fid: string; name: string; pickcode: string; size: number } | null = null;
      const fileId = task.file_id ? String(task.file_id) : "";

      if (fileId && fileId !== "0" && fileId !== targetCid) {
        // Check if fileId is a folder
        const innerItems = await this.listFiles(fileId);
        if (innerItems.length > 0) {
          taskFolderCid = fileId;
          video = await this.findMainVideoFile(taskFolderCid);
        } else {
          // Check if fileId is a direct file in targetCid
          const targetItems = await this.listFiles(targetCid);
          const matched = targetItems.find((it) => String(it.fid) === fileId || it.n === task.name);
          if (matched && matched.fid) {
            const pc = String(matched.pc || matched.pickcode || "");
            if (pc) {
              video = {
                fid: String(matched.fid),
                name: String(matched.n),
                pickcode: pc,
                size: typeof matched.s === "number" ? matched.s : 0,
              };
            }
          }
        }
      }

      // If video still not found, search targetCid strictly by task name
      if (!video && task.name) {
        const targetItems = await this.listFiles(targetCid);
        const cleanTaskName = task.name.replace(/\.torrent$/i, "").toLowerCase();
        const matched = targetItems.find((it) => {
          const itName = String(it.n || "").toLowerCase();
          return itName === cleanTaskName || itName.includes(cleanTaskName) || cleanTaskName.includes(itName);
        });

        if (matched) {
          if (matched.cid) {
            taskFolderCid = String(matched.cid);
            video = await this.findMainVideoFile(taskFolderCid);
          } else if (matched.fid) {
            const pc = String(matched.pc || matched.pickcode || "");
            if (pc) {
              video = {
                fid: String(matched.fid),
                name: String(matched.n),
                pickcode: pc,
                size: typeof matched.s === "number" ? matched.s : 0,
              };
            }
          }
        }
      }

      return {
        status: "completed",
        percentDone: 100,
        video: video || undefined,
        taskFolderCid,
      };
    }

    // 2. Fallback: if task not in offline task list (e.g. instant落地 without task entry),
    // search targetCid ONLY by fallbackName
    if (fallbackName) {
      const cleanFallback = fallbackName.replace(/\.torrent$/i, "").toLowerCase();
      const targetItems = await this.listFiles(targetCid);
      const matched = targetItems.find((it) => {
        const itName = String(it.n || "").toLowerCase();
        return itName === cleanFallback || itName.includes(cleanFallback) || cleanFallback.includes(itName);
      });

      if (matched) {
        if (matched.cid) {
          const taskFolderCid = String(matched.cid);
          const video = await this.findMainVideoFile(taskFolderCid);
          return {
            status: "completed",
            percentDone: 100,
            video: video || undefined,
            taskFolderCid,
          };
        } else if (matched.fid) {
          const pc = String(matched.pc || matched.pickcode || "");
          if (pc) {
            return {
              status: "completed",
              percentDone: 100,
              video: {
                fid: String(matched.fid),
                name: String(matched.n),
                pickcode: pc,
                size: typeof matched.s === "number" ? matched.s : 0,
              },
            };
          }
        }
      }
    }

    return {
      status: "not_found",
    };
  }

  /**
   * Fetches the direct CDN download / streaming URL for a given 115 pickcode.
   */
  async getVideoDownloadUrl(pickcode: string): Promise<{
    state: boolean;
    file_url?: string;
    file_name?: string;
    file_size?: number;
    error_msg?: string;
  }> {
    // 1. First priority: proapi.115.com/app/chrome/downurl (115 官方原码直链接口)
    try {
      const tm = Math.floor(Date.now() / 1000);
      const jsonData = JSON.stringify({ pickcode });
      const encoded = m115Encode(jsonData, tm);
      const body = `data=${encodeURIComponent(encoded.data)}`;

      const res = await fetch(`${API_ENDPOINTS.U115_CHROME_DOWNURL}?t=${Date.now()}`, {
        method: "POST",
        headers: {
          ...this.headers,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
      });

      const json: any = await res.json();
      if (json && json.state && json.data) {
        const decryptedTxt = m115Decode(json.data, encoded.key);
        const data = JSON.parse(decryptedTxt);
        const files: any[] = Object.values(data);
        if (files.length > 0 && files[0]?.url?.url) {
          return {
            state: true,
            file_url: files[0].url.url,
            file_name: files[0].file_name,
            file_size: files[0].file_size,
          };
        }
      } else if (json && !json.state) {
        console.warn(`[115 downurl] Failed for pickcode ${pickcode}:`, json.msg);
      }
    } catch (err: any) {
      console.warn(`[115 downurl] Error for pickcode ${pickcode}:`, err?.message || err);
    }

    // 2. Second priority: 115.com/api/video/m3u8 (HLS 转码流播放接口)
    try {
      const m3u8Url = `${API_ENDPOINTS.U115_VIDEO_M3U8}/${encodeURIComponent(pickcode)}.m3u8`;
      const res = await fetch(m3u8Url, {
        headers: this.headers,
      });

      if (res.ok) {
        const text = await res.text();
        if (text.includes(".m3u8") || text.includes("#EXTM3U")) {
          const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
          // 115 m3u8 definitions order: YH(原画) -> BD(4K) -> UD(1080P) -> HD(超清) -> SD(高清)
          const defs = ['"YH"', '"BD"', '"UD"', '"HD"', '"SD"', '"3G"'];
          for (const def of defs) {
            const idx = lines.findIndex((l) => l.includes(def));
            if (idx !== -1 && lines[idx + 1] && lines[idx + 1].startsWith("http")) {
              return {
                state: true,
                file_url: lines[idx + 1],
              };
            }
          }
          const anyHttp = lines.find((l) => l.startsWith("http"));
          if (anyHttp) {
            return {
              state: true,
              file_url: anyHttp,
            };
          }
        }
      }
    } catch (err: any) {
      console.warn(`[115 m3u8] Error for pickcode ${pickcode}:`, err?.message || err);
    }

    // 3. Third fallback: webapi.115.com/files/download
    try {
      const url = `${API_ENDPOINTS.U115_FILES_DOWNLOAD}?pickcode=${encodeURIComponent(pickcode)}`;
      const res = await fetch(url, {
        headers: this.headers,
      });
      const data: any = await res.json();

      if (data && data.state && data.file_url) {
        return {
          state: true,
          file_url: data.file_url,
          file_name: data.file_name,
          file_size: data.file_size,
        };
      }

      const nestedUrl = data?.data?.url?.url || data?.data?.file_url;
      if (nestedUrl) {
        return {
          state: true,
          file_url: nestedUrl,
          file_name: data.data?.file_name || data.file_name,
          file_size: data.data?.file_size || data.file_size,
        };
      }

      return {
        state: false,
        error_msg: data?.msg || data?.error || "未能获取到 115 视频直链，请在 115 中确认该文件状态",
      };
    } catch (err: any) {
      console.error(`[115 getVideoDownloadUrl] Final fallback error for pickcode ${pickcode}:`, err);
      return {
        state: false,
        error_msg: String(err?.message || err),
      };
    }
  }
}

import { API_ENDPOINTS } from "../../config/constants";
import type { U115Client } from "../u115";

const U115_PAGE_LIMIT = 100;
const U115_MAX_PAGES = 20;

/**
 * Sanitizes a file or folder name for 115 cloud drive / Emby / Infuse compatibility.
 * Strips control characters, replaces illegal path/drive characters, and trims trailing dots/spaces.
 */
export function sanitizeDriveName(name: string): string {
  if (!name) return "";
  return name
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");
}

/**
 * Formats the 115 cloud drive season folder name without zero-padding (matches ensureAnimeDir).
 */
export function formatSeasonFolderName(season: number): string {
  return `Season ${season}`;
}

/**
 * Builds the canonical human-readable 115 anime season directory path.
 */
export function buildAnimeSeasonPath(
  rootPath: string | undefined,
  officialTitle: string,
  season: number
): string {
  const safeRoot = (rootPath || "/").trim().replace(/\/+$/, "");
  const safeTitle = sanitizeDriveName(officialTitle) || officialTitle || "Anime";
  const seasonFolder = formatSeasonFolderName(season);
  return safeRoot ? `${safeRoot}/${safeTitle}/${seasonFolder}` : `/${safeTitle}/${seasonFolder}`;
}

async function fetchFilesPage(
  client: U115Client,
  cid: string,
  offset: number,
  limit: number = U115_PAGE_LIMIT
): Promise<any> {
  const params = new URLSearchParams({
    aid: "1",
    cid: String(cid),
    limit: String(limit),
    offset: String(offset),
    show_dir: "1",
  });

  const res = await fetch(`${API_ENDPOINTS.U115_FILES}?${params.toString()}`, {
    headers: client.getHeaders(),
  });

  if (res.ok === false) {
    throw new Error(`115 files API HTTP error ${res.status} for CID ${cid}`);
  }

  const data = (await res.json()) as any;
  if (!data || !data.state) {
    throw new Error(
      data?.error || data?.error_msg || data?.msg || `115 files API returned state=false for CID ${cid}`
    );
  }

  return data;
}

export async function listSubFolders(
  client: U115Client,
  cid: string
): Promise<{ folders: Array<{ cid: string; name: string }>; currentPath: string; parentCid: string }> {
  let currentPath = "/";
  let parentCid = "0";
  const folders: Array<{ cid: string; name: string }> = [];
  const seenCids = new Set<string>();

  try {
    for (let page = 0; page < U115_MAX_PAGES; page++) {
      const offset = page * U115_PAGE_LIMIT;
      const data = await fetchFilesPage(client, cid, offset, U115_PAGE_LIMIT);

      if (page === 0) {
        const pathArr = Array.isArray(data.path) ? data.path : [];
        const pathSegments = pathArr
          .map((p: any) => (p.name === "根目录" ? "" : p.name))
          .filter(Boolean);
        currentPath = pathSegments.length > 0 ? `/${pathSegments.join("/")}` : "/";
        if (pathArr.length >= 2) {
          parentCid = String(pathArr[pathArr.length - 2].cid);
        }
      }

      const items = Array.isArray(data.data) ? data.data : [];
      for (const it of items) {
        if (it.cid && String(it.cid) !== String(cid) && !it.fid) {
          const folderCid = String(it.cid);
          if (!seenCids.has(folderCid)) {
            seenCids.add(folderCid);
            folders.push({
              cid: folderCid,
              name: String(it.n),
            });
          }
        }
      }

      const totalCount = typeof data.count === "number" ? data.count : undefined;
      if (items.length < U115_PAGE_LIMIT) {
        break;
      }
      if (totalCount !== undefined && (page + 1) * U115_PAGE_LIMIT >= totalCount) {
        break;
      }
    }

    return { folders, currentPath, parentCid };
  } catch (err) {
    console.error(`[115 listSubFolders] Error listing subfolders for CID ${cid}:`, err);
    if (folders.length > 0) {
      return { folders, currentPath, parentCid };
    }
    return { folders: [], currentPath: "/", parentCid: "0" };
  }
}

export async function listFilesStrict(client: U115Client, cid: string): Promise<any[]> {
  const allItems: any[] = [];

  for (let page = 0; page < U115_MAX_PAGES; page++) {
    const offset = page * U115_PAGE_LIMIT;
    const data = await fetchFilesPage(client, cid, offset, U115_PAGE_LIMIT);
    const items = Array.isArray(data.data) ? data.data : [];
    allItems.push(...items);

    const totalCount = typeof data.count === "number" ? data.count : undefined;
    if (items.length < U115_PAGE_LIMIT) {
      break;
    }
    if (totalCount !== undefined && allItems.length >= totalCount) {
      break;
    }
  }

  return allItems;
}

export async function listFiles(client: U115Client, cid: string): Promise<any[]> {
  try {
    return await client.listFilesStrict(cid);
  } catch (err) {
    console.error(`[115 listFiles] Error listing CID ${cid}:`, err);
    return [];
  }
}

export async function mkdir(client: U115Client, pid: string, name: string): Promise<string> {
  const safeName = sanitizeDriveName(name);
  if (!safeName) {
    throw new Error(`Invalid directory name: "${name}"`);
  }

  const items = await client.listFilesStrict(pid);
  const existing = items.find(
    (item: any) =>
      item.cid &&
      String(item.cid) !== String(pid) &&
      !item.fid &&
      item.n === safeName
  );
  const existingCid = existing ? (existing.cid ?? existing.file_id ?? existing.id) : undefined;
  if (existingCid !== undefined && String(existingCid) !== "") {
    console.log(`[115 mkdir] Found existing folder "${safeName}" (CID: ${existingCid}) in parent ${pid}`);
    return String(existingCid);
  }

  const body = new URLSearchParams({
    pid,
    cname: safeName,
  });

  const addRes = await fetch(API_ENDPOINTS.U115_FILES_ADD, {
    method: "POST",
    headers: {
      ...client.getHeaders(),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });

  if (addRes.ok === false) {
    throw new Error(`115 mkdir HTTP error ${addRes.status} for "${safeName}" in parent ${pid}`);
  }

  const addData: any = await addRes.json();
  const createdCid =
    addData?.cid ??
    addData?.file_id ??
    addData?.category_id ??
    (addData?.data && (addData.data.cid ?? addData.data.file_id ?? addData.data.category_id)) ??
    addData?.id;

  if (
    addData?.state &&
    createdCid !== undefined &&
    createdCid !== null &&
    String(createdCid).trim() !== "" &&
    String(createdCid) !== "0"
  ) {
    console.log(`[115 mkdir] Created new folder "${safeName}" (CID: ${createdCid}) in parent ${pid}`);
    return String(createdCid);
  }

  throw new Error(
    addData?.error ||
      addData?.error_msg ||
      addData?.msg ||
      `Failed to create folder "${safeName}" in parent ${pid}`
  );
}

export async function resolvePathToCid(
  client: U115Client,
  pathStr: string,
  baseCid: string = "0"
): Promise<{ cid: string; path: string }> {
  const cleanPath = pathStr.replace(/^[\\\/]+|[\\\/]+$/g, "").trim();
  if (!cleanPath) {
    return { cid: baseCid || "0", path: "/" };
  }

  const rawSegments = cleanPath.split(/[\\\/]+/).map((s) => s.trim()).filter(Boolean);
  const segments = rawSegments.map((s) => sanitizeDriveName(s)).filter(Boolean);
  if (segments.length === 0) {
    throw new Error(`Invalid path: "${pathStr}"`);
  }

  let currentCid = baseCid;

  for (const seg of segments) {
    currentCid = await client.mkdir(currentCid, seg);
  }

  return {
    cid: currentCid,
    path: `/${segments.join("/")}`,
  };
}

export async function ensureAnimeDir(
  client: U115Client,
  animeName: string,
  season: number = 1,
  rootCid: string = "0"
): Promise<string> {
  const safeAnimeName = sanitizeDriveName(animeName) || "Anime";
  const animeCid = await client.mkdir(rootCid, safeAnimeName);
  const seasonCid = await client.mkdir(animeCid, formatSeasonFolderName(season));
  console.log(`[115 Dir] Target folder for "${safeAnimeName} S${season}" is CID: ${seasonCid}`);
  return seasonCid;
}

export async function ensureDirectDownloadDir(
  client: U115Client,
  rootCid: string = "0",
  folderName: string = "磁力下载"
): Promise<{ cid: string; path: string }> {
  const safeFolderName = sanitizeDriveName(folderName) || "磁力下载";
  const targetCid = await client.mkdir(rootCid, safeFolderName);
  console.log(`[115 Dir] Direct download target folder "${safeFolderName}" is CID: ${targetCid}`);
  return { cid: targetCid, path: safeFolderName };
}

export async function moveFiles(client: U115Client, targetCid: string, fids: string[]): Promise<boolean> {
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
        ...client.getHeaders(),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    });
    if (res.ok === false) return false;
    const data: any = await res.json();
    return !!data.state;
  } catch (err) {
    console.error(`[115 moveFiles] Error moving to ${targetCid}:`, err);
    return false;
  }
}

export async function renameFile(client: U115Client, fid: string, newName: string): Promise<boolean> {
  const safeName = sanitizeDriveName(newName);
  if (!safeName) return false;
  try {
    const body = new URLSearchParams({
      fid: String(fid),
      file_name: safeName,
    });

    const res = await fetch(API_ENDPOINTS.U115_FILES_EDIT, {
      method: "POST",
      headers: {
        ...client.getHeaders(),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    });
    if (res.ok === false) return false;
    const data: any = await res.json();
    return !!data.state;
  } catch (err) {
    console.error(`[115 renameFile] Error renaming ${fid} to "${safeName}":`, err);
    return false;
  }
}

export async function deleteFiles(client: U115Client, fids: string[]): Promise<boolean> {
  if (fids.length === 0) return true;
  try {
    const body = new URLSearchParams();
    fids.forEach((fid, idx) => {
      body.append(`fid[${idx}]`, fid);
    });

    const res = await fetch(API_ENDPOINTS.U115_FILES_DELETE, {
      method: "POST",
      headers: {
        ...client.getHeaders(),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    });
    if (res.ok === false) return false;
    const data: any = await res.json();
    return !!data.state;
  } catch (err) {
    console.error("[115 deleteFiles] Error deleting files:", err);
    return false;
  }
}

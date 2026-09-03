import { API_ENDPOINTS } from "../../config/constants";
import type { U115Client } from "../u115";

export async function listSubFolders(
  client: U115Client,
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
      headers: client.getHeaders(),
    });
    const data = (await res.json()) as any;
    const items = data.state && Array.isArray(data.data) ? data.data : [];

    const folders = items
      .filter((it: any) => it.cid && String(it.cid) !== String(cid))
      .map((it: any) => ({
        cid: String(it.cid),
        name: String(it.n),
      }));

    const pathArr = Array.isArray(data.path) ? data.path : [];
    const pathSegments = pathArr
      .map((p: any) => (p.name === "根目录" ? "" : p.name))
      .filter(Boolean);
    const currentPath = pathSegments.length > 0 ? `/${pathSegments.join("/")}` : "/";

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

export async function listFiles(client: U115Client, cid: string): Promise<any[]> {
  try {
    const params = new URLSearchParams({
      aid: "1",
      cid: String(cid),
      limit: "100",
      show_dir: "1",
    });

    const res = await fetch(`${API_ENDPOINTS.U115_FILES}?${params.toString()}`, {
      headers: client.getHeaders(),
    });
    const data = (await res.json()) as any;
    return data.state && Array.isArray(data.data) ? data.data : [];
  } catch (err) {
    console.error(`[115 listFiles] Error listing CID ${cid}:`, err);
    return [];
  }
}

export async function mkdir(client: U115Client, pid: string, name: string): Promise<string> {
  try {
    const items = await client.listFiles(pid);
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
        ...client.getHeaders(),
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

export async function resolvePathToCid(
  client: U115Client,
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
  const animeCid = await client.mkdir(rootCid, animeName);
  const seasonCid = await client.mkdir(animeCid, `Season ${season}`);
  console.log(`[115 Dir] Target folder for "${animeName} S${season}" is CID: ${seasonCid}`);
  return seasonCid;
}

export async function ensureDirectDownloadDir(
  client: U115Client,
  rootCid: string = "0",
  folderName: string = "磁力下载"
): Promise<{ cid: string; path: string }> {
  const targetCid = await client.mkdir(rootCid, folderName);
  console.log(`[115 Dir] Direct download target folder "${folderName}" is CID: ${targetCid}`);
  return { cid: targetCid, path: folderName };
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
    const data: any = await res.json();
    return !!data.state;
  } catch (err) {
    console.error(`[115 moveFiles] Error moving to ${targetCid}:`, err);
    return false;
  }
}

export async function renameFile(client: U115Client, fid: string, newName: string): Promise<boolean> {
  try {
    const body = new URLSearchParams({
      fid: String(fid),
      file_name: newName,
    });

    const res = await fetch(API_ENDPOINTS.U115_FILES_EDIT, {
      method: "POST",
      headers: {
        ...client.getHeaders(),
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
    const data: any = await res.json();
    return !!data.state;
  } catch (err) {
    console.error("[115 deleteFiles] Error deleting files:", err);
    return false;
  }
}

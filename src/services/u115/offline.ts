import { API_ENDPOINTS } from "../../config/constants";
import { U115OfflineTaskResponse } from "../../types";
import type { U115Client } from "../u115";

export async function addOfflineTasks(
  client: U115Client,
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
        ...client.getHeaders(),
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

export async function deleteOfflineTasks(
  client: U115Client,
  hashes: string[],
  deleteFilesFlag: boolean = true
): Promise<boolean> {
  if (hashes.length === 0) return true;
  try {
    const body = new URLSearchParams();
    hashes.forEach((h, idx) => {
      body.append(`hash[${idx}]`, h);
    });
    if (deleteFilesFlag) {
      body.append("del_file", "1");
    }

    const res = await fetch(API_ENDPOINTS.U115_OFFLINE_DEL, {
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
    console.error("[115 deleteOfflineTasks] Error deleting tasks:", err);
    return false;
  }
}

const OFFLINE_TASKS_MAX_PAGES = 5;
const OFFLINE_TASKS_DEFAULT_PAGE_SIZE = 30;

function namesMatch(a: string, b: string): boolean {
  const cleanA = a.replace(/\.torrent$/i, "").trim().toLowerCase();
  const cleanB = b.replace(/\.torrent$/i, "").trim().toLowerCase();
  if (!cleanA || !cleanB) return false;
  if (cleanA === cleanB) return true;
  if (cleanA.length < 3 || cleanB.length < 3) return false;
  return cleanA.includes(cleanB) || cleanB.includes(cleanA);
}

export async function getOfflineTasks(client: U115Client): Promise<any[]> {
  const allTasks: any[] = [];
  const seenHashes = new Set<string>();

  try {
    for (let page = 1; page <= OFFLINE_TASKS_MAX_PAGES; page++) {
      const url = new URL(API_ENDPOINTS.U115_OFFLINE_TASKS);
      url.searchParams.set("page", String(page));

      const res = await fetch(url.toString(), {
        headers: client.getHeaders(),
      });
      if (res.ok === false) {
        break;
      }

      const data: any = await res.json();
      const pageTasks = data?.tasks && Array.isArray(data.tasks) ? data.tasks : [];
      if (pageTasks.length === 0) {
        break;
      }

      let addedNewHashed = 0;
      let pageHashedCount = 0;
      for (const task of pageTasks) {
        const hash = task?.info_hash ? String(task.info_hash).toLowerCase() : "";
        if (hash) {
          pageHashedCount++;
          if (seenHashes.has(hash)) continue;
          seenHashes.add(hash);
          addedNewHashed++;
        }
        allTasks.push(task);
      }

      if (pageHashedCount > 0 && addedNewHashed === 0) {
        break;
      }

      const pageCount = Number(data?.page_count);
      if (Number.isFinite(pageCount) && pageCount > 0 && page >= pageCount) {
        break;
      }

      const totalCount = Number(data?.count);
      if (Number.isFinite(totalCount) && totalCount >= 0 && allTasks.length >= totalCount) {
        break;
      }

      const pageRow = Number(data?.page_row) > 0 ? Number(data.page_row) : OFFLINE_TASKS_DEFAULT_PAGE_SIZE;
      if (pageTasks.length < pageRow && !(Number.isFinite(pageCount) && pageCount > 0)) {
        break;
      }
    }

    return allTasks;
  } catch (err) {
    console.error("[115 getOfflineTasks] Error:", err);
    return allTasks;
  }
}

export async function findTaskVideoFile(
  client: U115Client,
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
  const tasks = await client.getOfflineTasks();
  const task = tasks.find((t) => {
    const h = String(t.info_hash || "").toLowerCase();
    if (h && h === hashClean) return true;
    if (t.url && t.url.toLowerCase().includes(hashClean)) return true;
    if (fallbackName && t.name && namesMatch(String(t.name), fallbackName)) {
      return true;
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
      const innerItems = await client.listFiles(fileId);
      if (innerItems.length > 0) {
        taskFolderCid = fileId;
        video = await client.findMainVideoFile(taskFolderCid);
      } else {
        const targetItems = await client.listFiles(targetCid);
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

    if (!video && task.name) {
      const targetItems = await client.listFiles(targetCid);
      const matched = targetItems.find((it) => namesMatch(String(it.n || ""), String(task.name)));

      if (matched) {
        if (matched.cid) {
          taskFolderCid = String(matched.cid);
          video = await client.findMainVideoFile(taskFolderCid);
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

  // 2. Fallback: search targetCid ONLY by fallbackName (ignore tiny < 3 char substrings)
  if (fallbackName && fallbackName.replace(/\.torrent$/i, "").trim().length >= 3) {
    const targetItems = await client.listFiles(targetCid);
    const matched = targetItems.find((it) => namesMatch(String(it.n || ""), fallbackName));

    if (matched) {
      if (matched.cid) {
        const taskFolderCid = String(matched.cid);
        const video = await client.findMainVideoFile(taskFolderCid);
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

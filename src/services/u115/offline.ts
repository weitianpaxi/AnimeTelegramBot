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

export async function getOfflineTasks(client: U115Client): Promise<any[]> {
  try {
    const res = await fetch(API_ENDPOINTS.U115_OFFLINE_TASKS, {
      headers: client.getHeaders(),
    });
    const data: any = await res.json();
    return data.tasks && Array.isArray(data.tasks) ? data.tasks : [];
  } catch (err) {
    console.error("[115 getOfflineTasks] Error:", err);
    return [];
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
      const cleanTaskName = task.name.replace(/\.torrent$/i, "").toLowerCase();
      const matched = targetItems.find((it) => {
        const itName = String(it.n || "").toLowerCase();
        return itName === cleanTaskName || itName.includes(cleanTaskName) || cleanTaskName.includes(itName);
      });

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

  // 2. Fallback: search targetCid ONLY by fallbackName
  if (fallbackName) {
    const cleanFallback = fallbackName.replace(/\.torrent$/i, "").toLowerCase();
    const targetItems = await client.listFiles(targetCid);
    const matched = targetItems.find((it) => {
      const itName = String(it.n || "").toLowerCase();
      return itName === cleanFallback || itName.includes(cleanFallback) || cleanFallback.includes(itName);
    });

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

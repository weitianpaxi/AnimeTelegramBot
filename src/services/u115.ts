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

export class U115Client {
  private cookie: string;
  private headers: HeadersInit;

  constructor(cookie: string) {
    this.cookie = cookie;
    this.headers = {
      "User-Agent": DEFAULT_USER_AGENT,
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
   * Finds or creates a directory with given name under parent PID.
   */
  async mkdir(pid: string, name: string): Promise<string> {
    try {
      const listParams = new URLSearchParams({
        aid: "1",
        cid: pid,
        limit: "100",
        show_dir: "1",
      });

      const listRes = await fetch(`${API_ENDPOINTS.U115_FILES}?${listParams.toString()}`, {
        headers: this.headers,
      });
      const listData = (await listRes.json()) as any;

      const existing = (listData.data || []).find((item: any) => item.n === name);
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
}

import { API_ENDPOINTS, DEFAULT_USER_AGENT } from "../../config/constants";
import {
  LoginSession,
  U115NavResponse,
  U115QrLoginResponse,
  U115QrStatusResponse,
  U115QrTokenData,
  U115QrTokenResponse,
  U115UserInfo,
} from "../../types";

export async function requestQrToken(): Promise<U115QrTokenData | null> {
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

export function getQrImageUrl(uid: string): string {
  return `${API_ENDPOINTS.U115_QR_IMAGE}?uid=${encodeURIComponent(uid)}`;
}

export async function getQrStatus(session: LoginSession): Promise<{ status: number; msg?: string }> {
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

export async function loginWithQr(uid: string): Promise<{ cookie: string; user_name: string } | null> {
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

export async function getUserInfo(headers: HeadersInit): Promise<U115UserInfo | null> {
  try {
    const res = await fetch(API_ENDPOINTS.U115_NAV, {
      headers,
    });
    const data = (await res.json()) as U115NavResponse;
    return data.state && data.data ? data.data : null;
  } catch (err) {
    console.error("[115 User Info] Error fetching 115 user info:", err);
    return null;
  }
}

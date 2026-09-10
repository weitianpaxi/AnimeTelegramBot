import { API_ENDPOINTS } from "../../config/constants";
import { m115Encode, m115Decode } from "../../utils/crypto115";
import type { U115Client } from "../u115";

export async function getVideoDownloadUrl(
  client: U115Client,
  pickcode: string,
  customUa?: string
): Promise<{
  state: boolean;
  file_url?: string;
  file_name?: string;
  file_size?: number;
  error_msg?: string;
}> {
  // 1. First priority: proapi.115.com/app/chrome/downurl
  try {
    const tm = Math.floor(Date.now() / 1000);
    const jsonData = JSON.stringify({ pickcode });
    const encoded = m115Encode(jsonData, tm);
    const body = `data=${encodeURIComponent(encoded.data)}`;

    const reqHeaders: Record<string, string> = {
      ...(client.getHeaders() as Record<string, string>),
      "Content-Type": "application/x-www-form-urlencoded",
    };
    if (customUa) {
      reqHeaders["User-Agent"] = customUa;
    }

    const res = await fetch(`${API_ENDPOINTS.U115_CHROME_DOWNURL}?t=${Date.now()}`, {
      method: "POST",
      headers: reqHeaders,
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

  // 2. Second priority: 115.com/api/video/m3u8
  try {
    const m3u8Url = `${API_ENDPOINTS.U115_VIDEO_M3U8}/${encodeURIComponent(pickcode)}.m3u8`;
    const m3u8Headers: Record<string, string> = {
      ...(client.getHeaders() as Record<string, string>),
    };
    if (customUa) {
      m3u8Headers["User-Agent"] = customUa;
    }
    const res = await fetch(m3u8Url, {
      headers: m3u8Headers,
    });

    if (res.ok) {
      const text = await res.text();
      if (text.includes(".m3u8") || text.includes("#EXTM3U")) {
        const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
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
    const downloadHeaders: Record<string, string> = {
      ...(client.getHeaders() as Record<string, string>),
    };
    if (customUa) {
      downloadHeaders["User-Agent"] = customUa;
    }
    const res = await fetch(url, {
      headers: downloadHeaders,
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

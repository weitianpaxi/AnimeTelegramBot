import { Env } from "../types";
import { StorageService } from "../services/storage";
import { U115Client } from "../services/u115";
import { verifyStreamToken } from "../utils/security";
import { DEFAULT_USER_AGENT } from "../config/constants";

/**
 * Handles streaming proxy requests with Range header forwarding for IINA and nPlayer.
 */
export async function handleStreamRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const pickcode = url.searchParams.get("p") || url.searchParams.get("pickcode") || "";
  const token = url.searchParams.get("sign") || url.searchParams.get("token") || "";

  if (!pickcode || !token) {
    return new Response("Missing pickcode or signature token", { status: 400 });
  }

  // Verify HMAC signature
  const isValid = await verifyStreamToken(pickcode, token, env.TG_BOT_TOKEN);
  if (!isValid) {
    return new Response("Invalid or expired stream token (403 Forbidden). Please regenerate playback link via Telegram.", {
      status: 403,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  // Get user config
  const storage = new StorageService(env.CONFIG_KV);
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    return new Response("115 account not configured. Please use /login first.", { status: 401 });
  }

  // Extract client User-Agent from incoming request (e.g. IINA, PotPlayer, nPlayer, VLC)
  // CRITICAL: 115 Chrome downurl signs the download link specifically against the User-Agent!
  // If downurl is requested with Chrome UA, but the player follows 302 redirect with its own player UA,
  // 115 CDN returns 403 Forbidden ("invalid signature"), causing players to hang indefinitely!
  // By passing client UA into downurl, 115 signs for that player UA, enabling instant 206 Partial Content playback!
  const clientUa = request.headers.get("User-Agent") || DEFAULT_USER_AGENT;
  const client = new U115Client(config.cookie);
  const videoRes = await client.getVideoDownloadUrl(pickcode, clientUa);
  if (!videoRes.state || !videoRes.file_url) {
    return new Response(
      `Failed to resolve 115 video URL: ${videoRes.error_msg || "Unknown error"}.\n` +
        `You can also open official 115 player: https://115vod.com/?hls=1&pickcode=${pickcode}`,
      {
        status: 502,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      }
    );
  }

  // Mode: default to "direct" (302 redirect directly to 115 high-speed CDN, zero Worker bandwidth)
  // Only reverse proxy through Worker if explicitly requested via mode=proxy
  const mode = (url.searchParams.get("mode") || url.searchParams.get("redirect") || "direct").toLowerCase();
  const isM3u8 = videoRes.file_url.includes(".m3u8");

  // 1. Direct Mode for video files (.mkv, .mp4, etc.): 302 Found redirect to 115 CDN
  if (mode !== "proxy" && !isM3u8) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: videoRes.file_url,
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "*",
        "Cache-Control": "private, no-cache, no-store, must-revalidate",
      },
    });
  }

  // 2. Direct Mode for HLS M3U8: rewrite relative TS chunks to absolute 115 CDN URLs
  if (isM3u8 && mode !== "proxy") {
    const upstreamHeaders: Record<string, string> = {
      "User-Agent": clientUa,
      Origin: "https://115.com",
      Referer: "https://115.com/",
      Cookie: config.cookie,
    };
    const upstreamRes = await fetch(videoRes.file_url, {
      headers: upstreamHeaders,
    });

    if (!upstreamRes.ok) {
      console.error(`[M3U8 Upstream] Failed to fetch playlist (${upstreamRes.status}): ${videoRes.file_url}`);
      return new Response(`Failed to fetch m3u8 playlist: ${upstreamRes.statusText}`, {
        status: upstreamRes.status,
      });
    }

    const text = await upstreamRes.text();
    if (!text.includes("#EXTM3U")) {
      console.error(`[M3U8 Upstream] Invalid playlist content: ${text.slice(0, 200)}`);
      return new Response(`Invalid m3u8 playlist: ${text.slice(0, 200)}`, {
        status: 502,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    const baseUrl = new URL(videoRes.file_url);
    const lines = text.split("\n");
    const rewrittenLines = lines.map((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        return line;
      }
      return new URL(trimmed, baseUrl).href;
    });

    const responseHeaders = new Headers();
    responseHeaders.set("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
    responseHeaders.set("Access-Control-Allow-Origin", "*");
    responseHeaders.set("Access-Control-Allow-Headers", "*");
    responseHeaders.set("Cache-Control", "no-cache");

    return new Response(rewrittenLines.join("\n"), {
      status: 200,
      headers: responseHeaders,
    });
  }

  // 3. Fallback: Full Reverse Proxy Mode (only when ?mode=proxy is explicitly set)
  const rangeHeader = request.headers.get("Range");
  const upstreamHeaders: Record<string, string> = {
    "User-Agent": clientUa,
    Origin: "https://115.com",
    Referer: "https://115.com/",
    Cookie: config.cookie,
  };
  if (rangeHeader) {
    upstreamHeaders["Range"] = rangeHeader;
  }

  const upstreamRes = await fetch(videoRes.file_url, {
    headers: upstreamHeaders,
  });

  const contentType = upstreamRes.headers.get("Content-Type") || "";
  const isUpstreamM3u8 =
    isM3u8 ||
    contentType.includes("mpegurl") ||
    contentType.includes("application/x-mpegURL");

  if (isUpstreamM3u8) {
    const text = await upstreamRes.text();
    const baseUrl = new URL(videoRes.file_url);
    const lines = text.split("\n");
    const rewrittenLines = lines.map((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        return line;
      }
      const fullUrl = new URL(trimmed, baseUrl).href;
      return `https://${url.host}/ts?u=${encodeURIComponent(fullUrl)}&sign=${encodeURIComponent(token)}`;
    });

    const responseHeaders = new Headers();
    responseHeaders.set("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
    responseHeaders.set("Access-Control-Allow-Origin", "*");
    responseHeaders.set("Access-Control-Allow-Headers", "*");
    responseHeaders.set("Cache-Control", "no-cache");

    return new Response(rewrittenLines.join("\n"), {
      status: 200,
      headers: responseHeaders,
    });
  }

  const responseHeaders = new Headers(upstreamRes.headers);
  responseHeaders.set("Access-Control-Allow-Origin", "*");
  responseHeaders.set("Access-Control-Allow-Headers", "*");
  responseHeaders.set("Accept-Ranges", "bytes");
  if (videoRes.file_name) {
    responseHeaders.set("Content-Disposition", `inline; filename="${encodeURIComponent(videoRes.file_name)}"`);
  }

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: responseHeaders,
  });
}

/**
 * Handles individual HLS .ts segment proxying with 115 referer and origin headers.
 */
export async function handleTsSegmentRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const targetUrl = url.searchParams.get("u");
  if (!targetUrl) {
    return new Response("Missing segment target URL", { status: 400 });
  }

  try {
    const parsedTarget = new URL(targetUrl);
    // Security check: only allow forwarding to known 115 domains
    const is115 =
      parsedTarget.hostname.endsWith(".115.com") ||
      parsedTarget.hostname.endsWith(".anxia.com") ||
      parsedTarget.hostname.endsWith(".115vod.com");
    if (!is115) {
      return new Response("Forbidden segment host", { status: 403 });
    }

    const upstreamHeaders: Record<string, string> = {
      "User-Agent": DEFAULT_USER_AGENT,
      Origin: "https://115.com",
      Referer: "https://115.com/",
    };
    const range = request.headers.get("Range");
    if (range) {
      upstreamHeaders["Range"] = range;
    }

    const upstreamRes = await fetch(targetUrl, {
      headers: upstreamHeaders,
    });

    const headers = new Headers(upstreamRes.headers);
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Access-Control-Allow-Headers", "*");
    headers.set("Content-Type", "video/mp2t");
    headers.set("Cache-Control", "public, max-age=86400");

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers,
    });
  } catch (err: any) {
    console.error("[TS Segment] Error fetching segment:", err);
    return new Response(`Error fetching segment: ${err?.message || err}`, { status: 500 });
  }
}

/**
 * Unifies play/streaming domain resolution.
 * Prioritizes custom play domain over any workers.dev or API domain.
 */
export function getPlayDomain(
  env?: Partial<Env>,
  config?: { worker_domain?: string } | null,
  detectedHost?: string
): string {
  // 1. Explicit env configuration takes precedence (e.g. play.weitianshu.me)
  if (env?.WORKER_DOMAIN && !env.WORKER_DOMAIN.includes("workers.dev")) {
    return env.WORKER_DOMAIN;
  }
  // 2. User dynamic config from KV (/setdomain) if it's not workers.dev
  if (config?.worker_domain && !config.worker_domain.includes("workers.dev")) {
    return config.worker_domain;
  }
  // 3. Fallback to env.WORKER_DOMAIN if set even if workers.dev
  if (env?.WORKER_DOMAIN) {
    return env.WORKER_DOMAIN;
  }
  // 4. Detected host if it's a custom domain
  if (detectedHost && !detectedHost.includes("workers.dev")) {
    if (detectedHost.startsWith("api.")) {
      return detectedHost.replace(/^api\./, "play.");
    }
    return detectedHost;
  }
  // 5. Dynamic config fallback
  if (config?.worker_domain) {
    return config.worker_domain;
  }
  // 6. Hardcoded default play domain
  return "play.weitianshu.me";
}

/**
 * Detects client OS/platform from User-Agent string.
 */
export function detectClientPlatform(ua: string): "mac" | "ios" | "android" | "windows" | "other" {
  const s = (ua || "").toLowerCase();
  if (/iphone|ipad|ipod/i.test(s)) return "ios";
  if (/android/i.test(s)) return "android";
  if (/macintosh|mac os x/i.test(s)) return "mac";
  if (/windows/i.test(s)) return "windows";
  return "other";
}

/**
 * Handles interactive player launcher web page tailored by User-Agent.
 * Invokes native desktop/mobile media players directly.
 */
export async function handlePlayRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const pickcode = url.searchParams.get("p") || url.searchParams.get("pickcode") || "";
  const token = url.searchParams.get("sign") || url.searchParams.get("token") || "";
  const player = (url.searchParams.get("player") || "").toLowerCase();
  const name = url.searchParams.get("n") || "115 视频流";

  if (!pickcode || !token) {
    return new Response("Missing parameters", { status: 400 });
  }

  // Validate HMAC signature before rendering landing page or triggering deep-links
  const isValid = await verifyStreamToken(pickcode, token, env.TG_BOT_TOKEN);
  if (!isValid) {
    const expiredHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>播放直链已过期 - 115 动漫机器人</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: #090d16;
      color: #f1f5f9;
      padding: 24px 16px;
      margin: 0;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
    }
    .container {
      max-width: 480px;
      width: 100%;
      background: #131c2e;
      border: 1px solid #1e293b;
      border-radius: 20px;
      padding: 32px 24px;
      box-shadow: 0 20px 40px rgba(0,0,0,0.6);
      text-align: center;
    }
    .icon {
      font-size: 48px;
      margin-bottom: 16px;
    }
    h1 {
      font-size: 19px;
      font-weight: 700;
      margin: 0 0 12px 0;
      color: #f87171;
    }
    p {
      font-size: 14px;
      color: #94a3b8;
      line-height: 1.6;
      margin: 0 0 20px 0;
    }
    .card {
      background: #0f172a;
      border: 1px solid #334155;
      border-radius: 12px;
      padding: 16px;
      text-align: left;
      font-size: 13px;
      color: #cbd5e1;
      margin-bottom: 24px;
      line-height: 1.6;
    }
    .card b {
      color: #38bdf8;
    }
    .btn {
      display: inline-block;
      width: 100%;
      background: linear-gradient(135deg, #0284c7 0%, #2563eb 100%);
      color: #fff;
      text-decoration: none;
      padding: 13px 20px;
      border-radius: 12px;
      font-weight: 600;
      font-size: 15px;
      transition: all 0.2s;
    }
    .btn:hover {
      opacity: 0.95;
      transform: translateY(-1px);
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="icon">⏳</div>
    <h1>播放链接已失效 (403 Forbidden)</h1>
    <p>出于对 115 账号的安全保护与防盗链机制，生成的播放直链设有有效期（30天）。</p>
    <div class="card">
      <div>💡 <b>如何重新播放？</b></div>
      <div style="margin-top: 6px;">
        1. 返回 Telegram 机器人对话界面。<br>
        2. 发送 <code>/dl [作品名]</code> 或在原消息中点击「🔄 刷新下载进度 / 播放」按钮。<br>
        3. 机器人将立即为您生成最新 30 天有效的高速播放直链！
      </div>
    </div>
    <a href="tg://resolve" class="btn">返回 Telegram 获取新链接</a>
  </div>
</body>
</html>`;

    return new Response(expiredHtml, {
      status: 403,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }

  // Stream URL & Deep Links
  const playHost = getPlayDomain(env, null, url.host);
  const streamUrl = `https://${playHost}/stream?p=${encodeURIComponent(pickcode)}&sign=${encodeURIComponent(token)}`;
  const cleanRawStreamUrl = streamUrl.replace(/^https?:\/\//, "");

  const schemes = {
    iina: `iina://weblink?url=${encodeURIComponent(streamUrl)}`,
    nplayer: `nplayer-${streamUrl}`,
    infuse: `infuse://open?url=${encodeURIComponent(streamUrl)}`,
    vlc: `vlc://${cleanRawStreamUrl}`,
    potplayer: `potplayer://${streamUrl}`,
    mxplayer: `intent:${streamUrl}#Intent;type=video/*;package=com.mxtech.videoplayer.ad;end`,
  };

  let targetSchemeUrl = "";
  if (player === "iina") targetSchemeUrl = schemes.iina;
  else if (player === "nplayer") targetSchemeUrl = schemes.nplayer;
  else if (player === "vlc") targetSchemeUrl = schemes.vlc;
  else if (player === "infuse") targetSchemeUrl = schemes.infuse;
  else if (player === "potplayer") targetSchemeUrl = schemes.potplayer;

  // Platform detection via User-Agent header
  const userAgent = request.headers.get("user-agent") || "";
  const platform = detectClientPlatform(userAgent);

  const platformMeta = {
    mac: {
      name: "macOS",
      badge: "🖥️ 检测到系统：macOS",
      primaryPlayer: { name: "IINA", icon: "🍎", url: schemes.iina, tag: "Mac 首选推荐", desc: "原生现代播放器，画质与硬解极佳" },
      secondaryPlayers: [
        { name: "Infuse", icon: "🔮", url: schemes.infuse, tag: "海报墙", desc: "Apple 生态专业影音播放器" },
        { name: "VLC", icon: "🟧", url: schemes.vlc, tag: "经典开源", desc: "全格式通用跨平台播放器" },
      ],
    },
    ios: {
      name: "iOS / iPadOS",
      badge: "📱 检测到系统：iOS / iPadOS",
      primaryPlayer: { name: "nPlayer", icon: "📱", url: schemes.nplayer, tag: "iOS 推荐", desc: "手机平板高清硬解神器，支持手势控制" },
      secondaryPlayers: [
        { name: "Infuse", icon: "🔮", url: schemes.infuse, tag: "高画质", desc: "全格式支持，Dolby Vision / HDR 适配" },
        { name: "VLC", icon: "🟧", url: schemes.vlc, tag: "通用免费", desc: "免费无广告播放器" },
      ],
    },
    android: {
      name: "Android",
      badge: "🤖 检测到系统：Android",
      primaryPlayer: { name: "nPlayer", icon: "📱", url: schemes.nplayer, tag: "安卓首选", desc: "强大网络串流与硬解性能" },
      secondaryPlayers: [
        { name: "MX Player", icon: "🎬", url: schemes.mxplayer, tag: "老牌强解", desc: "安卓老牌知名解码播放器" },
        { name: "VLC", icon: "🟧", url: schemes.vlc, tag: "开源无广", desc: "官方开源客户端" },
      ],
    },
    windows: {
      name: "Windows",
      badge: "🪟 检测到系统：Windows",
      primaryPlayer: { name: "PotPlayer", icon: "⚡", url: schemes.potplayer, tag: "Win 推荐", desc: "Windows 最强万能播放器，极速渲染" },
      secondaryPlayers: [
        { name: "VLC", icon: "🟧", url: schemes.vlc, tag: "轻量开源", desc: "纯净开源播放器，无需额外解码包" },
      ],
    },
    other: {
      name: "通用设备",
      badge: "🌐 通用设备",
      primaryPlayer: { name: "VLC", icon: "🟧", url: schemes.vlc, tag: "通用播放", desc: "跨平台开源播放器" },
      secondaryPlayers: [],
    },
  }[platform];

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>唤起本地播放器 - ${name}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: #090d16;
      color: #f1f5f9;
      padding: 24px 16px;
      margin: 0;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
    }
    .container {
      max-width: 520px;
      width: 100%;
      background: #131c2e;
      border: 1px solid #1e293b;
      border-radius: 20px;
      padding: 28px 24px;
      box-shadow: 0 20px 40px rgba(0,0,0,0.6);
      text-align: center;
    }
    .badge {
      display: inline-block;
      padding: 4px 12px;
      background: #1e293b;
      color: #38bdf8;
      border-radius: 9999px;
      font-size: 12px;
      font-weight: 600;
      margin-bottom: 12px;
    }
    h1 {
      font-size: 17px;
      font-weight: 700;
      line-height: 1.4;
      margin: 0 0 16px 0;
      color: #ffffff;
      word-break: break-all;
    }
    .tip {
      font-size: 13px;
      color: #94a3b8;
      margin-bottom: 24px;
    }
    .player-list {
      display: flex;
      flex-direction: column;
      gap: 12px;
      margin-bottom: 20px;
    }
    .player-card {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 14px 18px;
      border-radius: 14px;
      text-decoration: none;
      transition: all 0.2s ease;
      cursor: pointer;
    }
    .player-card.primary {
      background: linear-gradient(135deg, #0284c7 0%, #2563eb 100%);
      color: #fff;
      border: 1px solid #38bdf8;
      box-shadow: 0 6px 16px rgba(2, 132, 199, 0.35);
    }
    .player-card.primary:hover {
      transform: translateY(-2px);
      box-shadow: 0 10px 24px rgba(2, 132, 199, 0.5);
    }
    .player-card.secondary {
      background: #1e293b;
      color: #e2e8f0;
      border: 1px solid #334155;
    }
    .player-card.secondary:hover {
      background: #273549;
      border-color: #475569;
      color: #fff;
    }
    .player-info {
      display: flex;
      align-items: center;
      gap: 14px;
      text-align: left;
    }
    .player-icon {
      font-size: 26px;
      line-height: 1;
    }
    .player-title {
      font-size: 16px;
      font-weight: 700;
      line-height: 1.2;
    }
    .player-desc {
      font-size: 12px;
      opacity: 0.8;
      margin-top: 3px;
    }
    .player-tag {
      font-size: 11px;
      font-weight: 600;
      padding: 3px 8px;
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.15);
      white-space: nowrap;
    }
    .btn-copy {
      width: 100%;
      background: #0f172a;
      border: 1px solid #334155;
      color: #cbd5e1;
      padding: 12px 16px;
      border-radius: 12px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      margin-bottom: 20px;
      transition: all 0.2s ease;
    }
    .btn-copy:hover {
      background: #1e293b;
      color: #fff;
      border-color: #64748b;
    }
    details {
      text-align: left;
      background: #090d16;
      border: 1px solid #1e293b;
      border-radius: 12px;
      padding: 12px 14px;
      font-size: 13px;
      color: #94a3b8;
    }
    summary {
      cursor: pointer;
      font-weight: 600;
      color: #38bdf8;
      outline: none;
      user-select: none;
    }
    .other-players {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin-top: 12px;
      padding-top: 10px;
      border-top: 1px solid #1e293b;
    }
    .mini-card {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 14px;
      background: #0d131f;
      border-radius: 10px;
      color: #cbd5e1;
      text-decoration: none;
      font-size: 13px;
    }
    .mini-card:hover { background: #1a2333; color: #fff; }
    #toast {
      position: fixed;
      bottom: 24px;
      left: 50%;
      transform: translateX(-50%) translateY(100px);
      background: #10b981;
      color: #fff;
      padding: 10px 20px;
      border-radius: 9999px;
      font-size: 13px;
      font-weight: 600;
      box-shadow: 0 6px 20px rgba(0,0,0,0.4);
      transition: transform 0.3s ease;
      z-index: 100;
    }
    #toast.show { transform: translateX(-50%) translateY(0); }
  </style>
</head>
<body>
  <div class="container">
    <div class="badge" id="platformBadge">${platformMeta.badge}</div>
    <h1>🎬 ${name}</h1>
    <div class="tip">⚡ 302 直连 115 国内高速机房，零中转跑满本地带宽：</div>

    <div class="player-list" id="platformPlayerList">
      <!-- Primary Player -->
      <a href="${platformMeta.primaryPlayer.url}" class="player-card primary" id="primaryBtn">
        <div class="player-info">
          <span class="player-icon">${platformMeta.primaryPlayer.icon}</span>
          <div>
            <div class="player-title">${platformMeta.primaryPlayer.name}</div>
            <div class="player-desc">${platformMeta.primaryPlayer.desc}</div>
          </div>
        </div>
        <span class="player-tag">${platformMeta.primaryPlayer.tag}</span>
      </a>

      <!-- Secondary Players -->
      ${platformMeta.secondaryPlayers
        .map(
          (p) => `
      <a href="${p.url}" class="player-card secondary">
        <div class="player-info">
          <span class="player-icon">${p.icon}</span>
          <div>
            <div class="player-title">${p.name}</div>
            <div class="player-desc">${p.desc}</div>
          </div>
        </div>
        <span class="player-tag">${p.tag}</span>
      </a>`
        )
        .join("")}
    </div>

    <!-- Copy URL -->
    <button class="btn-copy" id="copyBtn">
      <span>📋</span> 复制通用串流直链 (302直连115高速CDN，拖拽秒开)
    </button>

    <!-- Collapsible Other Platforms -->
    <details>
      <summary>👇 查看其他操作系统播放器协议</summary>
      <div class="other-players">
        <a href="${schemes.iina}" class="mini-card"><span>🍎 IINA (Mac)</span> <span>iina://</span></a>
        <a href="${schemes.nplayer}" class="mini-card"><span>📱 nPlayer (iOS / Android)</span> <span>nplayer-</span></a>
        <a href="${schemes.infuse}" class="mini-card"><span>🔮 Infuse (Apple 全家桶)</span> <span>infuse://</span></a>
        <a href="${schemes.potplayer}" class="mini-card"><span>⚡ PotPlayer (Windows)</span> <span>potplayer://</span></a>
        <a href="${schemes.mxplayer}" class="mini-card"><span>🎬 MX Player (Android)</span> <span>intent://</span></a>
        <a href="${schemes.vlc}" class="mini-card"><span>🟧 VLC (全平台通用)</span> <span>vlc://</span></a>
      </div>
    </details>
  </div>

  <div id="toast">✅ 串流地址已成功复制到剪贴板！</div>

  <script>
    const streamUrl = "${streamUrl}";

    // Copy Button Handler
    document.getElementById('copyBtn').addEventListener('click', function() {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(streamUrl).then(showToast);
      } else {
        const input = document.createElement('textarea');
        input.value = streamUrl;
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        document.body.removeChild(input);
        showToast();
      }
    });

    function showToast() {
      const toast = document.getElementById('toast');
      toast.classList.add('show');
      setTimeout(() => toast.classList.remove('show'), 2500);
    }

    // Auto-invoke if explicit player is requested
    const targetScheme = "${targetSchemeUrl}";
    if (targetScheme) {
      setTimeout(() => {
        window.location.href = targetScheme;
      }, 300);
    }
  </script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

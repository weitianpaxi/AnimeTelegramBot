import { Env, TelegramUpdate } from "./types";
import { handleMessage } from "./handlers/message";
import { handleCallback } from "./handlers/callback";
import { SubscriptionScheduler } from "./services/scheduler";
import { StorageService } from "./services/storage";
import { U115Client } from "./services/u115";
import { verifyStreamToken } from "./utils/security";
import { DEFAULT_USER_AGENT } from "./config/constants";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    const detectedHost = request.headers.get("x-forwarded-host") || request.headers.get("host") || url.host;

    // 1. Direct streaming proxy endpoint (with Range support for IINA / nPlayer)
    if (url.pathname === "/stream") {
      return handleStreamRequest(request, env);
    }

    // 2. Interactive player jump / web playback endpoint
    if (url.pathname === "/play") {
      return handlePlayRequest(request, env);
    }

    // 3. TS segment proxy endpoint (for HLS m3u8 chunks forwarding)
    if (url.pathname === "/ts") {
      return handleTsSegmentRequest(request, env);
    }

    // 4. Safe webhook setup helper (requires secret=TG_BOT_TOKEN)
    if (url.pathname === "/setwebhook") {
      const secret = url.searchParams.get("secret");
      if (secret === env.TG_BOT_TOKEN) {
        const { TelegramService } = await import("./services/telegram");
        const tg = new TelegramService(env.TG_BOT_TOKEN);
        const webhookUrl = url.searchParams.get("url") || `https://${detectedHost}/webhook`;
        const res = await tg.setWebhook(webhookUrl);
        return new Response(JSON.stringify({ target: webhookUrl, result: res }, null, 2), {
          headers: { "Content-Type": "application/json; charset=utf-8" },
        });
      }
      return new Response("Unauthorized", { status: 401 });
    }

    // 5. Safe webhook inspection helper
    if (url.pathname === "/webhookinfo") {
      const secret = url.searchParams.get("secret");
      if (secret === env.TG_BOT_TOKEN) {
        const { TelegramService } = await import("./services/telegram");
        const tg = new TelegramService(env.TG_BOT_TOKEN);
        const info = await tg.getWebhookInfo();
        return new Response(JSON.stringify(info, null, 2), {
          headers: { "Content-Type": "application/json; charset=utf-8" },
        });
      }
      return new Response("Unauthorized", { status: 401 });
    }

    // 6. Unified API Info & Health check endpoint (GET /, /status, /api)
    if (url.pathname === "/" || url.pathname === "/status" || url.pathname === "/api") {
      if (request.method !== "POST") {
        const isApiHost = detectedHost.includes("api.weitianshu.me");
        const playHost = isApiHost ? "play.weitianshu.me" : detectedHost;

        return new Response(
          JSON.stringify(
            {
              status: "online",
              service: "115 Anime Telegram Bot API",
              version: "1.5.0",
              timestamp: new Date().toISOString(),
              host: detectedHost,
              endpoints: {
                api: `https://${detectedHost}/`,
                webhook: `https://${detectedHost}/webhook`,
                play: `https://${playHost}/play`,
                stream: `https://${playHost}/stream`,
                status: `https://${detectedHost}/status`,
              },
            },
            null,
            2
          ),
          {
            status: 200,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          }
        );
      }
    }

    // Telegram webhook handler (POST / or POST /webhook)
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    try {
      const storage = new StorageService(env.CONFIG_KV);
      ctx.waitUntil(storage.updateWorkerDomainIfEmpty(detectedHost));

      const update = (await request.json()) as TelegramUpdate;

      if (update.callback_query) {
        ctx.waitUntil(handleCallback(update.callback_query, env, detectedHost, ctx));
        return new Response("OK", { status: 200 });
      }

      if (update.message) {
        ctx.waitUntil(handleMessage(update.message, env, detectedHost, ctx));
        return new Response("OK", { status: 200 });
      }

      if (update.edited_message) {
        ctx.waitUntil(handleMessage(update.edited_message, env, detectedHost, ctx));
        return new Response("OK", { status: 200 });
      }

      return new Response("OK", { status: 200 });
    } catch (err: any) {
      console.error("Error processing webhook update:", err);
      return new Response(`Error: ${err.message || String(err)}`, { status: 500 });
    }
  },

  /**
   * Cloudflare Workers Cron Trigger Handler (runs every 12 hours)
   */
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    console.log(`[Cron] Scheduled trigger fired at ${new Date().toISOString()} (cron: ${event.cron})`);
    ctx.waitUntil(SubscriptionScheduler.runCheck(env));
  },
};

/**
 * Handles streaming proxy requests with Range header forwarding for IINA and nPlayer.
 */
async function handleStreamRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const pickcode = url.searchParams.get("p") || url.searchParams.get("pickcode") || "";
  const token = url.searchParams.get("sign") || url.searchParams.get("token") || "";

  if (!pickcode || !token) {
    return new Response("Missing pickcode or signature token", { status: 400 });
  }

  // Verify HMAC signature
  const isValid = await verifyStreamToken(pickcode, token, env.TG_BOT_TOKEN);
  if (!isValid) {
    return new Response("Invalid or expired stream token", { status: 403 });
  }

  // Get user config
  const storage = new StorageService(env.CONFIG_KV);
  const config = await storage.getUserConfig();
  if (!config || !config.cookie) {
    return new Response("115 account not configured. Please use /login first.", { status: 401 });
  }

  // Get 115 direct video CDN URL (via proapi downurl or m3u8)
  const client = new U115Client(config.cookie);
  const videoRes = await client.getVideoDownloadUrl(pickcode);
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

  // Support 302 redirect mode for players that follow redirects
  const mode = url.searchParams.get("mode") || url.searchParams.get("redirect");
  if (mode === "redirect" || mode === "302" || mode === "1") {
    return Response.redirect(videoRes.file_url, 302);
  }

  // Forward Range header if requested by IINA / nPlayer / browser
  const rangeHeader = request.headers.get("Range");
  const upstreamHeaders: Record<string, string> = {
    "User-Agent": DEFAULT_USER_AGENT,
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
  const isM3u8 =
    videoRes.file_url.includes(".m3u8") ||
    contentType.includes("mpegurl") ||
    contentType.includes("application/x-mpegURL");

  if (isM3u8) {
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
async function handleTsSegmentRequest(request: Request, env: Env): Promise<Response> {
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
 * Detects client OS/platform from User-Agent string.
 */
function detectClientPlatform(ua: string): "mac" | "ios" | "android" | "windows" | "other" {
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
async function handlePlayRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const pickcode = url.searchParams.get("p") || url.searchParams.get("pickcode") || "";
  const token = url.searchParams.get("sign") || url.searchParams.get("token") || "";
  const player = (url.searchParams.get("player") || "").toLowerCase();
  const name = url.searchParams.get("n") || "115 视频流";

  if (!pickcode || !token) {
    return new Response("Missing parameters", { status: 400 });
  }

  // Stream URL & Deep Links
  const streamUrl = `https://${url.host}/stream?p=${encodeURIComponent(pickcode)}&sign=${encodeURIComponent(token)}`;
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
      color: inherit;
      transition: all 0.2s ease;
      cursor: pointer;
      text-align: left;
    }
    .player-card.primary {
      background: linear-gradient(135deg, #0284c7 0%, #2563eb 100%);
      color: #ffffff;
      box-shadow: 0 6px 16px rgba(37,99,235,0.35);
    }
    .player-card.primary:hover {
      transform: translateY(-2px);
      box-shadow: 0 8px 22px rgba(37,99,235,0.5);
    }
    .player-card.secondary {
      background: #1e293b;
      border: 1px solid #334155;
      color: #f1f5f9;
    }
    .player-card.secondary:hover {
      background: #273549;
      border-color: #475569;
      transform: translateY(-1px);
    }
    .player-info {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .player-icon {
      font-size: 26px;
      line-height: 1;
    }
    .player-title {
      font-weight: 700;
      font-size: 15px;
    }
    .player-desc {
      font-size: 12px;
      opacity: 0.8;
      margin-top: 2px;
    }
    .player-tag {
      font-size: 11px;
      padding: 3px 8px;
      border-radius: 6px;
      background: rgba(255,255,255,0.2);
      font-weight: 600;
      white-space: nowrap;
    }
    .player-card.secondary .player-tag {
      background: #334155;
      color: #94a3b8;
    }
    .btn-copy {
      width: 100%;
      padding: 13px;
      background: #1e293b;
      border: 1px dashed #475569;
      border-radius: 12px;
      color: #cbd5e1;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      transition: all 0.2s ease;
    }
    .btn-copy:hover {
      background: #273549;
      border-color: #38bdf8;
      color: #38bdf8;
    }
    details {
      margin-top: 18px;
      text-align: left;
    }
    summary {
      font-size: 13px;
      color: #64748b;
      cursor: pointer;
      text-align: center;
      list-style: none;
      user-select: none;
      transition: color 0.2s;
    }
    summary:hover { color: #94a3b8; }
    .other-players {
      margin-top: 14px;
      display: flex;
      flex-direction: column;
      gap: 8px;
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
    <div class="tip">请点击下方按钮直接调起本地高清播放器：</div>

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
      <span>📋</span> 复制通用串流直链 (手动粘贴到任意播放器)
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



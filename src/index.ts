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

    // Health check and root info
    if (request.method !== "POST") {
      return new Response(
        JSON.stringify({
          status: "online",
          service: "115 Anime Telegram Bot",
          version: "1.4.0",
          timestamp: new Date().toISOString(),
          host: detectedHost,
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      );
    }

    try {
      const storage = new StorageService(env.CONFIG_KV);
      ctx.waitUntil(storage.updateWorkerDomainIfEmpty(detectedHost));

      const update = (await request.json()) as TelegramUpdate;

      if (update.callback_query) {
        ctx.waitUntil(handleCallback(update.callback_query, env, detectedHost));
        return new Response("OK", { status: 200 });
      }

      if (update.message) {
        ctx.waitUntil(handleMessage(update.message, env, detectedHost));
        return new Response("OK", { status: 200 });
      }

      if (update.edited_message) {
        ctx.waitUntil(handleMessage(update.edited_message, env, detectedHost));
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
 * Handles interactive player launcher web page with Hls.js cross-browser video player.
 */
async function handlePlayRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const pickcode = url.searchParams.get("p") || url.searchParams.get("pickcode") || "";
  const token = url.searchParams.get("sign") || url.searchParams.get("token") || "";
  const player = (url.searchParams.get("player") || "web").toLowerCase();
  const name = url.searchParams.get("n") || "115 视频流";

  if (!pickcode || !token) {
    return new Response("Missing parameters", { status: 400 });
  }

  // Stream URL
  const streamUrl = `https://${url.host}/stream?p=${encodeURIComponent(pickcode)}&sign=${encodeURIComponent(token)}`;
  const iinaUrl = `iina://weblink?url=${encodeURIComponent(streamUrl)}`;
  const nplayerUrl = `nplayer-${streamUrl}`;
  const vlcUrl = `vlc://${streamUrl}`;
  const vod115Url = `https://115vod.com/?hls=1&pickcode=${encodeURIComponent(pickcode)}`;

  let targetSchemeUrl = "";
  if (player === "iina") {
    targetSchemeUrl = iinaUrl;
  } else if (player === "nplayer") {
    targetSchemeUrl = nplayerUrl;
  } else if (player === "vlc") {
    targetSchemeUrl = vlcUrl;
  }

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>播放视频 - ${name}</title>
  <script src="https://cdn.jsdelivr.net/npm/hls.js@1.5.7/dist/hls.min.js"></script>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0f172a; color: #f8fafc; padding: 24px; display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 90vh; margin: 0; }
    .card { background: #1e293b; border-radius: 16px; padding: 28px; max-width: 600px; width: 100%; box-shadow: 0 10px 25px rgba(0,0,0,0.5); text-align: center; }
    h1 { font-size: 18px; margin-bottom: 8px; color: #38bdf8; word-break: break-all; }
    p { color: #94a3b8; font-size: 14px; margin-bottom: 20px; }
    .video-container { position: relative; width: 100%; border-radius: 12px; overflow: hidden; background: #000; margin-bottom: 20px; aspect-ratio: 16/9; display: flex; align-items: center; justify-content: center; }
    video { width: 100%; height: 100%; object-fit: contain; }
    .btn-group { display: flex; flex-direction: column; gap: 10px; margin-bottom: 16px; }
    .btn { display: inline-block; padding: 13px 18px; border-radius: 10px; text-decoration: none; font-weight: 600; font-size: 14px; transition: all 0.2s ease; cursor: pointer; border: none; }
    .btn-iina { background: #0284c7; color: #fff; }
    .btn-iina:hover { background: #0369a1; }
    .btn-nplayer { background: #10b981; color: #fff; }
    .btn-nplayer:hover { background: #059669; }
    .btn-vlc { background: #f97316; color: #fff; }
    .btn-vlc:hover { background: #ea580c; }
    .btn-115vod { background: #6366f1; color: #fff; }
    .btn-115vod:hover { background: #4f46e5; }
    .btn-copy { background: #334155; color: #cbd5e1; }
    .btn-copy:hover { background: #475569; }
    .status-msg { font-size: 13px; color: #64748b; margin-top: 8px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>🎬 ${name}</h1>
    <p>支持网页直接播放或一键唤起本地高清播放器：</p>
    <div class="video-container">
      <video id="videoPlayer" controls autoplay preload="auto" playsinline></video>
    </div>
    <div class="btn-group">
      <a href="${iinaUrl}" class="btn btn-iina">🍎 在 IINA 中播放 (Mac 推荐)</a>
      <a href="${nplayerUrl}" class="btn btn-nplayer">📱 在 nPlayer 中播放 (iOS / Android)</a>
      <a href="${vlcUrl}" class="btn btn-vlc">🟧 在 VLC 中播放</a>
      <a href="${vod115Url}" target="_blank" class="btn btn-115vod">🌐 115 官方网页直放 (备用通道)</a>
      <button onclick="navigator.clipboard.writeText('${streamUrl}').then(() => alert('✅ 直链已复制到剪贴板！'))" class="btn btn-copy">📋 复制通用播放串流直链</button>
    </div>
    <div id="statusMsg" class="status-msg">正在加载视频流...</div>
  </div>
  <script>
    const video = document.getElementById('videoPlayer');
    const statusMsg = document.getElementById('statusMsg');
    const streamUrl = '${streamUrl}';

    function initPlayer() {
      if (Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
        });
        hls.loadSource(streamUrl);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, function() {
          statusMsg.innerText = '✅ 视频已就绪，正在缓冲播放';
        });
        hls.on(Hls.Events.ERROR, function(event, data) {
          if (data.fatal) {
            statusMsg.innerText = '⚠️ 网页播放缓冲中... 可点击上方按钮唤起本地播放器播放';
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
              hls.startLoad();
            } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              hls.recoverMediaError();
            }
          }
        });
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = streamUrl;
        statusMsg.innerText = '✅ 原生播放器已就绪';
      } else {
        video.src = streamUrl;
      }
    }

    initPlayer();

    if ("${targetSchemeUrl}" !== "") {
      setTimeout(() => {
        window.location.href = "${targetSchemeUrl}";
      }, 500);
    }
  </script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}



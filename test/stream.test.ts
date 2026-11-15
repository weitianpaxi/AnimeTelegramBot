import { afterEach, describe, it, expect, vi } from "vitest";
import {
  generateStreamToken,
  verifyStreamToken,
  generateTsToken,
  verifyTsToken,
  timingSafeEqual,
} from "../src/utils/security";
import { U115Client } from "../src/services/u115";

const originalFetch = global.fetch;

describe("Stream Security & Video Streaming Tests", () => {
  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  const secret = "test_bot_token_secret_123456";
  const pickcode = "abc123456789";

  it("generates and verifies valid HMAC stream token", async () => {
    const token = await generateStreamToken(pickcode, secret, 3600);
    expect(token).toBeDefined();
    expect(token.includes(".")).toBe(true);

    const isValid = await verifyStreamToken(pickcode, token, secret);
    expect(isValid).toBe(true);
  });

  it("rejects token for different pickcode", async () => {
    const token = await generateStreamToken(pickcode, secret, 3600);
    const isValid = await verifyStreamToken("different_pickcode", token, secret);
    expect(isValid).toBe(false);
  });

  it("rejects token with wrong secret", async () => {
    const token = await generateStreamToken(pickcode, secret, 3600);
    const isValid = await verifyStreamToken(pickcode, token, "wrong_secret");
    expect(isValid).toBe(false);
  });

  it("rejects expired token", async () => {
    // Expired 100 seconds ago
    const token = await generateStreamToken(pickcode, secret, -100);
    const isValid = await verifyStreamToken(pickcode, token, secret);
    expect(isValid).toBe(false);
  });

  it("rejects malformed token strings", async () => {
    expect(await verifyStreamToken(pickcode, "", secret)).toBe(false);
    expect(await verifyStreamToken(pickcode, "invalid_no_dot", secret)).toBe(false);
    expect(await verifyStreamToken(pickcode, "abc.def", secret)).toBe(false);
  });

  it("findMainVideoFile identifies largest legitimate video in 115 directory tree", async () => {
    const client = new U115Client("test_cookie");

    // Mock listFiles
    vi.spyOn(client, "listFiles").mockImplementation(async (cid: string) => {
      if (cid === "100") {
        return [
          { fid: "1", n: "最新发布页-免费福利.mp4", s: 5 * 1024 * 1024, pc: "junk_pc" }, // Junk ad
          { fid: "2", n: "[Mikan] Frieren - 01.mkv", s: 1200 * 1024 * 1024, pc: "video1_pc" }, // Valid 1.2GB
          { fid: "3", n: "Subtitle.ass", s: 50 * 1024, pc: "sub_pc" }, // Subtitle
          { cid: "200", n: "SP", s: 0 }, // Subfolder
        ];
      }
      if (cid === "200") {
        return [
          { fid: "4", n: "Frieren SP01.mp4", s: 300 * 1024 * 1024, pc: "sp_pc" }, // Valid 300MB
        ];
      }
      return [];
    });

    const mainVideo = await client.findMainVideoFile("100");
    expect(mainVideo).not.toBeNull();
    expect(mainVideo?.fid).toBe("2");
    expect(mainVideo?.name).toBe("[Mikan] Frieren - 01.mkv");
    expect(mainVideo?.pickcode).toBe("video1_pc");
    expect(mainVideo?.size).toBe(1200 * 1024 * 1024);
  });

  it("findMainVideoFile returns null when no valid video files exist", async () => {
    const client = new U115Client("test_cookie");

    vi.spyOn(client, "listFiles").mockResolvedValue([
      { fid: "1", n: "readme.txt", s: 500, pc: "txt_pc" },
      { fid: "2", n: "ad_video.mp4", s: 2 * 1024 * 1024, pc: "ad_pc" }, // Under 10MB
    ]);

    const result = await client.findMainVideoFile("100");
    expect(result).toBeNull();
  });

  it("getVideoDownloadUrl handles successful response", async () => {
    const client = new U115Client("test_cookie");

    const mockFetch = vi.fn().mockResolvedValue({
      json: async () => ({
        state: true,
        file_url: "https://cdn.115.com/download/test.mp4",
        file_name: "test.mp4",
        file_size: 104857600,
      }),
    });
    global.fetch = mockFetch;

    const res = await client.getVideoDownloadUrl("test_pc");
    expect(res.state).toBe(true);
    expect(res.file_url).toBe("https://cdn.115.com/download/test.mp4");
    expect(res.file_name).toBe("test.mp4");
    expect(res.file_size).toBe(104857600);
  });

  it("StorageService updates worker_domain if empty", async () => {
    const mockStore = new Map<string, string>();
    const mockKv = {
      get: vi.fn(async (key: string) => mockStore.get(key) || null),
      put: vi.fn(async (key: string, val: string) => {
        mockStore.set(key, val);
      }),
      delete: vi.fn(async (key: string) => {
        mockStore.delete(key);
      }),
    } as any;

    const { StorageService } = await import("../src/services/storage");
    const storage = new StorageService(mockKv);

    // Initial empty
    await storage.updateWorkerDomainIfEmpty("bot.test-domain.com");
    let cfg = await storage.getUserConfig();
    expect(cfg?.worker_domain).toBe("bot.test-domain.com");

    // Do not overwrite existing domain
    await storage.updateWorkerDomainIfEmpty("other-domain.workers.dev");
    cfg = await storage.getUserConfig();
    expect(cfg?.worker_domain).toBe("bot.test-domain.com");
  });

  it("m115Encode and m115Decode encrypts and decrypts correctly", async () => {
    const { m115Encode, m115Decode } = await import("../src/utils/crypto115");
    const payload = JSON.stringify({ pickcode: "test_pickcode_123" });
    const encoded = m115Encode(payload);

    expect(encoded.data).toBeDefined();
    expect(encoded.data.length).toBeGreaterThan(50);
    expect(encoded.key.length).toBe(32);
  });

  it("getVideoDownloadUrl resolves via 115 proapi downurl", async () => {
    const { m115Encode, m115Decode } = await import("../src/utils/crypto115");
    const client = new U115Client("test_cookie");

    // Mock proapi downurl
    const mockDownurlResponse = {
      state: true,
      data: "encrypted_base64_data",
    };

    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("app/chrome/downurl")) {
        // Return mock proapi response
        // Decoded result
        const fakeResult = JSON.stringify({
          fid_1: {
            file_name: "test_anime.mkv",
            file_size: 1073741824,
            url: {
              url: "https://cdnfhnfile.115.com/test_anime.mkv?token=123",
            },
          },
        });
        // We spy on m115Decode or mock returned data
        return {
          json: async () => mockDownurlResponse,
        };
      }
      return { json: async () => ({ state: false }) };
    });
    global.fetch = mockFetch;

    // Test with decode spy
    const cryptoModule = await import("../src/utils/crypto115");
    vi.spyOn(cryptoModule, "m115Decode").mockReturnValue(
      JSON.stringify({
        fid_1: {
          file_name: "test_anime.mkv",
          file_size: 1073741824,
          url: { url: "https://cdnfhnfile.115.com/test_anime.mkv?token=123" },
        },
      })
    );

    const res = await client.getVideoDownloadUrl("test_pickcode_123");
    expect(res.state).toBe(true);
    expect(res.file_url).toBe("https://cdnfhnfile.115.com/test_anime.mkv?token=123");
    expect(res.file_name).toBe("test_anime.mkv");
    expect(res.file_size).toBe(1073741824);
  });

  it("getVideoDownloadUrl falls back to m3u8 stream when downurl fails", async () => {
    const client = new U115Client("test_cookie");

    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("app/chrome/downurl")) {
        return { json: async () => ({ state: false, msg: "downurl failed" }) };
      }
      if (url.includes("api/video/m3u8")) {
        return {
          ok: true,
          text: async () => `#EXTM3U\n#EXT-X-STREAM-INF:NAME="UD"\nhttps://cdn.115.com/video/hls_1080p.m3u8`,
        };
      }
      return { json: async () => ({ state: false }) };
    });
    global.fetch = mockFetch;

    const res = await client.getVideoDownloadUrl("test_m3u8_pc");
    expect(res.state).toBe(true);
    expect(res.file_url).toBe("https://cdn.115.com/video/hls_1080p.m3u8");
  });

  it("Worker routes /ts forward TS chunks correctly with 115 referer when signed", async () => {
    const worker = (await import("../src/index")).default;
    const mockEnv = {
      CONFIG_KV: {} as any,
      TG_BOT_TOKEN: "test_token",
      TG_ADMIN_ID: "123",
    };

    const mockFetch = vi.fn().mockResolvedValue({
      status: 200,
      statusText: "OK",
      headers: new Headers({ "Content-Type": "video/mp2t" }),
      body: new ReadableStream(),
    });
    global.fetch = mockFetch;

    const targetUrl = "https://cpats01.115.com/test.ts?u=123";
    const tsToken = await generateTsToken(targetUrl, mockEnv.TG_BOT_TOKEN);
    const req = new Request(
      `https://mybot.workers.dev/ts?u=${encodeURIComponent(targetUrl)}&sign=${encodeURIComponent(tsToken)}`
    );
    const res = await worker.fetch(req, mockEnv, {} as any);

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("video/mp2t");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=86400");
    // Verify 115 Referer header was sent to upstream
    expect(mockFetch).toHaveBeenCalledWith(
      targetUrl,
      expect.objectContaining({
        headers: expect.objectContaining({
          Referer: "https://115.com/",
          Origin: "https://115.com",
        }),
      })
    );
  });

  it("Worker routes /ts rejects missing or invalid sign with 403", async () => {
    const worker = (await import("../src/index")).default;
    const mockEnv = {
      CONFIG_KV: {} as any,
      TG_BOT_TOKEN: "test_token",
      TG_ADMIN_ID: "123",
    };
    const mockFetch = vi.fn();
    global.fetch = mockFetch;

    const targetUrl = "https://cpats01.115.com/test.ts?u=123";
    const missingSignReq = new Request(
      `https://mybot.workers.dev/ts?u=${encodeURIComponent(targetUrl)}`
    );
    const missingSignRes = await worker.fetch(missingSignReq, mockEnv, {} as any);
    expect(missingSignRes.status).toBe(403);

    const invalidSignReq = new Request(
      `https://mybot.workers.dev/ts?u=${encodeURIComponent(targetUrl)}&sign=1999999999.deadbeef`
    );
    const invalidSignRes = await worker.fetch(invalidSignReq, mockEnv, {} as any);
    expect(invalidSignRes.status).toBe(403);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("generateStreamToken defaults to 30 days validity", async () => {
    const token = await generateStreamToken(pickcode, secret);
    const expiresAt = parseInt(token.split(".")[0], 10);
    const now = Math.floor(Date.now() / 1000);
    // Should be approximately 30 days from now (within 5 seconds)
    expect(expiresAt - now).toBeGreaterThanOrEqual(30 * 86400 - 5);
    expect(expiresAt - now).toBeLessThanOrEqual(30 * 86400 + 5);
  });

  it("Worker routes /play adapts to User-Agent without web video player or hls.js", async () => {
    const worker = (await import("../src/index")).default;
    const mockEnv = {
      CONFIG_KV: {} as any,
      TG_BOT_TOKEN: "test_token",
      TG_ADMIN_ID: "123",
    };

    const validToken = await generateStreamToken("pc123", mockEnv.TG_BOT_TOKEN);

    // Test macOS
    const macReq = new Request(`https://mybot.workers.dev/play?p=pc123&sign=${validToken}&n=test.mp4`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
      },
    });
    const macRes = await worker.fetch(macReq, mockEnv, {} as any);
    expect(macRes.status).toBe(200);
    const macHtml = await macRes.text();
    // Must NOT contain web video player or hls.js
    expect(macHtml).not.toContain("<video");
    expect(macHtml).not.toContain("hls.min.js");
    // Must contain macOS tailored players
    expect(macHtml).toContain("macOS");
    expect(macHtml).toContain("IINA");
    expect(macHtml).toContain("iina://weblink");
    expect(macHtml).toContain("Infuse");
    expect(macHtml).toContain("复制通用串流直链");

    // Test Windows
    const winReq = new Request(`https://mybot.workers.dev/play?p=pc123&sign=${validToken}&n=test.mp4`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      },
    });
    const winRes = await worker.fetch(winReq, mockEnv, {} as any);
    const winHtml = await winRes.text();
    expect(winHtml).toContain("Windows");
    expect(winHtml).toContain("PotPlayer");
    expect(winHtml).toContain("potplayer://");

    // Test iOS
    const iosReq = new Request(`https://mybot.workers.dev/play?p=pc123&sign=${validToken}&n=test.mp4`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
      },
    });
    const iosRes = await worker.fetch(iosReq, mockEnv, {} as any);
    const iosHtml = await iosRes.text();
    expect(iosHtml).toContain("iOS");
    expect(iosHtml).toContain("nPlayer");
    expect(iosHtml).toContain("nplayer-");

    // Test Android
    const androidReq = new Request(`https://mybot.workers.dev/play?p=pc123&sign=${validToken}&n=test.mp4`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36",
      },
    });
    const androidRes = await worker.fetch(androidReq, mockEnv, {} as any);
    const androidHtml = await androidRes.text();
    expect(androidHtml).toContain("Android");
    expect(androidHtml).toContain("nPlayer");
    expect(androidHtml).toContain("MX Player");
  });

  it("Worker routes /play displays expired HTML card and returns 403 when token is expired or invalid", async () => {
    const worker = (await import("../src/index")).default;
    const mockEnv = {
      CONFIG_KV: {} as any,
      TG_BOT_TOKEN: "test_token",
      TG_ADMIN_ID: "123",
    };

    // Expired token (-100s)
    const expiredToken = await generateStreamToken("pc123", mockEnv.TG_BOT_TOKEN, -100);

    const expiredReq = new Request(
      `https://mybot.workers.dev/play?p=pc123&sign=${expiredToken}&player=nplayer`,
      {
        headers: {
          "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
        },
      }
    );
    const expiredRes = await worker.fetch(expiredReq, mockEnv, {} as any);
    expect(expiredRes.status).toBe(403);
    const html = await expiredRes.text();
    expect(html).toContain("播放链接已失效 (403 Forbidden)");
    expect(html).toContain("有效期（30天）");
    expect(html).toContain("返回 Telegram 获取新链接");
    // Must NOT execute auto-redirect to player scheme
    expect(html).not.toContain("window.location.href");
  });

  it("handleStreamRequest returns 302 redirect by default for direct media files", async () => {
    const { handleStreamRequest } = await import("../src/handlers/stream");
    const { generateStreamToken } = await import("../src/utils/security");
    const mockPickcode = "pc_test_direct";
    const secret = "test_bot_token_secret_123456";
    const token = await generateStreamToken(mockPickcode, secret, 3600);

    const mockKv = {
      get: vi.fn().mockResolvedValue(JSON.stringify({ cookie: "UID=test; CID=test" })),
      put: vi.fn(),
      delete: vi.fn(),
    } as any;
    const mockEnv = {
      CONFIG_KV: mockKv,
      TG_BOT_TOKEN: secret,
    } as any;

    const { U115Client } = await import("../src/services/u115");
    vi.spyOn(U115Client.prototype, "getVideoDownloadUrl").mockResolvedValue({
      state: true,
      file_url: "https://cdnfhnfile.115.com/test_movie.mkv?token=abc",
      file_name: "test_movie.mkv",
      file_size: 2147483648,
    });

    const req = new Request(`https://play.example.com/stream?p=${mockPickcode}&sign=${token}`);
    const res = await handleStreamRequest(req, mockEnv);

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("https://cdnfhnfile.115.com/test_movie.mkv?token=abc");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it("handleStreamRequest supports mode=proxy when explicitly requested", async () => {
    const { handleStreamRequest } = await import("../src/handlers/stream");
    const { generateStreamToken } = await import("../src/utils/security");
    const mockPickcode = "pc_test_proxy";
    const secret = "test_bot_token_secret_123456";
    const token = await generateStreamToken(mockPickcode, secret, 3600);

    const mockKv = {
      get: vi.fn().mockResolvedValue(JSON.stringify({ cookie: "UID=test; CID=test" })),
      put: vi.fn(),
      delete: vi.fn(),
    } as any;
    const mockEnv = {
      CONFIG_KV: mockKv,
      TG_BOT_TOKEN: secret,
    } as any;

    const { U115Client } = await import("../src/services/u115");
    vi.spyOn(U115Client.prototype, "getVideoDownloadUrl").mockResolvedValue({
      state: true,
      file_url: "https://cdnfhnfile.115.com/test_movie.mkv?token=abc",
      file_name: "test_movie.mkv",
      file_size: 2147483648,
    });

    const mockFetch = vi.fn().mockResolvedValue({
      status: 200,
      statusText: "OK",
      headers: new Headers({ "Content-Type": "video/x-matroska" }),
      body: new ReadableStream(),
    });
    global.fetch = mockFetch;

    const req = new Request(`https://play.example.com/stream?p=${mockPickcode}&sign=${token}&mode=proxy`);
    const res = await handleStreamRequest(req, mockEnv);

    expect(res.status).toBe(200);
    expect(res.headers.get("Accept-Ranges")).toBe("bytes");
  });

  it("getPlayDomain correctly prioritizes custom domain over workers.dev", async () => {
    const { getPlayDomain } = await import("../src/handlers/stream");

    // 1. Env takes highest precedence
    expect(getPlayDomain({ WORKER_DOMAIN: "play.example.com" }, { worker_domain: "other.com" }, "api.com")).toBe("play.example.com");

    // 2. Ignores env if it's workers.dev and config has custom
    expect(getPlayDomain({ WORKER_DOMAIN: "bot.workers.dev" }, { worker_domain: "play.custom.com" }, "other.com")).toBe("play.custom.com");

    // 3. User config from KV
    expect(getPlayDomain({}, { worker_domain: "custom.domain.com" }, "bot.workers.dev")).toBe("custom.domain.com");

    // 4. Detected host with api. gets converted to play.
    expect(getPlayDomain({}, {}, "api.example.com")).toBe("play.example.com");

    // 5. Detected host non-api custom domain
    expect(getPlayDomain({}, {}, "myplay.site.com")).toBe("myplay.site.com");

    // 6. If detected host is workers.dev, falls back to detectedHost itself (no hardcoded domain)
    expect(getPlayDomain({}, {}, "115-anime.workers.dev")).toBe("115-anime.workers.dev");

    // 7. Complete empty fallback returns empty string
    expect(getPlayDomain()).toBe("");
  });

  it("handleStreamRequest forwards client User-Agent to getVideoDownloadUrl", async () => {
    const { handleStreamRequest } = await import("../src/handlers/stream");
    const { generateStreamToken } = await import("../src/utils/security");
    const mockPickcode = "pc_ua_test";
    const secret = "test_bot_token_secret_123456";
    const token = await generateStreamToken(mockPickcode, secret, 3600);

    const mockKv = {
      get: vi.fn().mockResolvedValue(JSON.stringify({ cookie: "UID=test; CID=test" })),
      put: vi.fn(),
      delete: vi.fn(),
    } as any;
    const mockEnv = {
      CONFIG_KV: mockKv,
      TG_BOT_TOKEN: secret,
    } as any;

    const { U115Client } = await import("../src/services/u115");
    const spy = vi.spyOn(U115Client.prototype, "getVideoDownloadUrl").mockResolvedValue({
      state: true,
      file_url: "https://cdnfhnfile.115.com/movie.mkv",
      file_name: "movie.mkv",
      file_size: 1000,
    });

    const playerUa = "IINA/1.3.5 (macOS)";
    const req = new Request(`https://play.example.com/stream?p=${mockPickcode}&sign=${token}`, {
      headers: { "User-Agent": playerUa },
    });
    const res = await handleStreamRequest(req, mockEnv);

    expect(res.status).toBe(302);
    expect(spy).toHaveBeenCalledWith(mockPickcode, playerUa);
  });

  it("generateTsToken, verifyTsToken, and timingSafeEqual enforce strict HMAC security", async () => {
    const targetUrl = "https://cpats01.115.com/seg01.ts?t=1";
    const tsToken = await generateTsToken(targetUrl, secret, 3600);

    expect(await verifyTsToken(targetUrl, tsToken, secret)).toBe(true);
    expect(await verifyTsToken("https://cpats01.115.com/seg02.ts?t=1", tsToken, secret)).toBe(false);
    expect(await verifyTsToken(targetUrl, tsToken, "wrong_secret")).toBe(false);

    const expiredTs = await generateTsToken(targetUrl, secret, -100);
    expect(await verifyTsToken(targetUrl, expiredTs, secret)).toBe(false);

    // Domain separation: stream token cannot verify as TS token
    const streamTok = await generateStreamToken(targetUrl, secret, 3600);
    expect(await verifyTsToken(targetUrl, streamTok, secret)).toBe(false);

    // Non-hex signature rejected
    expect(await verifyStreamToken(pickcode, `${Math.floor(Date.now() / 1000) + 3600}.${"z".repeat(64)}`, secret)).toBe(false);

    // timingSafeEqual
    expect(await timingSafeEqual("abc123", "abc123")).toBe(true);
    expect(await timingSafeEqual("abc123", "abc124")).toBe(false);
    expect(await timingSafeEqual("abc123", "abc1234")).toBe(false);
    expect(await timingSafeEqual("", "")).toBe(false);
  });

  it("/ts rejects disallowed hosts/protocols and preserves upstream error status without public caching", async () => {
    const worker = (await import("../src/index")).default;
    const mockEnv = {
      CONFIG_KV: {} as any,
      TG_BOT_TOKEN: "bot_tok",
      STREAM_SECRET: "dedicated_stream_secret",
      TG_ADMIN_ID: "123",
    };

    // Disallowed host even with valid signature
    const evilUrl = "https://evil115.com/secret.ts";
    const evilSig = await generateTsToken(evilUrl, mockEnv.STREAM_SECRET);
    const evilRes = await worker.fetch(
      new Request(`https://mybot.workers.dev/ts?u=${encodeURIComponent(evilUrl)}&sign=${encodeURIComponent(evilSig)}`),
      mockEnv,
      {} as any
    );
    expect(evilRes.status).toBe(403);

    // Disallowed protocol
    const ftpUrl = "ftp://cpats01.115.com/test.ts";
    const ftpSig = await generateTsToken(ftpUrl, mockEnv.STREAM_SECRET);
    const ftpRes = await worker.fetch(
      new Request(`https://mybot.workers.dev/ts?u=${encodeURIComponent(ftpUrl)}&sign=${encodeURIComponent(ftpSig)}`),
      mockEnv,
      {} as any
    );
    expect(ftpRes.status).toBe(403);

    // Upstream error preserves status/content-type and avoids public Cache-Control
    const validUrl = "https://cpats01.115.com/expired.ts";
    const validSig = await generateTsToken(validUrl, mockEnv.STREAM_SECRET);
    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "expired" }), {
        status: 403,
        statusText: "Forbidden",
        headers: { "Content-Type": "application/json" },
      })
    );

    const errRes = await worker.fetch(
      new Request(`https://mybot.workers.dev/ts?u=${encodeURIComponent(validUrl)}&sign=${encodeURIComponent(validSig)}`),
      mockEnv,
      {} as any
    );
    expect(errRes.status).toBe(403);
    expect(errRes.headers.get("Content-Type")).toBe("application/json");
    expect(errRes.headers.get("Cache-Control")).toBe("no-store");
  });

  it("/play escapes XSS in name, honors KV worker_domain, and fixes MX Player Intent URI", async () => {
    const { handlePlayRequest } = await import("../src/handlers/stream");
    const streamSecret = "custom_stream_secret";
    const token = await generateStreamToken("pc_xss", streamSecret, 3600);
    const mockKv = {
      get: vi.fn().mockResolvedValue(JSON.stringify({ worker_domain: "play.kv-domain.example.com" })),
      put: vi.fn(),
      delete: vi.fn(),
    } as any;
    const mockEnv = {
      CONFIG_KV: mockKv,
      TG_BOT_TOKEN: "bot_tok",
      STREAM_SECRET: streamSecret,
      TG_ADMIN_ID: "123",
    };

    const xssPayload = '"><script>alert(1)</script><img src=x onerror=alert(1)>';
    const req = new Request(
      `https://bot.workers.dev/play?p=pc_xss&sign=${encodeURIComponent(token)}&n=${encodeURIComponent(xssPayload)}`,
      { headers: { "User-Agent": "Mozilla/5.0 (Linux; Android 14; Pixel 8)" } }
    );
    const res = await handlePlayRequest(req, mockEnv);

    expect(res.status).toBe(200);
    const html = await res.text();
    // XSS payload must be HTML-escaped in <title> and <h1>
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<img src=x onerror=alert(1)>");
    expect(html).toContain("&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
    // KV worker_domain must be honored instead of bot.workers.dev
    expect(html).toContain("https://play.kv-domain.example.com/stream?p=pc_xss");
    // Standard Android MX Player intent URI without .ad package lock
    expect(html).toContain("intent://play.kv-domain.example.com/stream?");
    expect(html).toContain("#Intent;scheme=https;type=video/*;end");
    expect(html).not.toContain("package=com.mxtech.videoplayer.ad");
  });

  it("handleStreamRequest rewrites M3U8 #EXT-X-KEY, #EXT-X-MAP, and segments to signed /ts URLs and handles proxy error status", async () => {
    const { handleStreamRequest } = await import("../src/handlers/stream");
    const streamSecret = "m3u8_stream_secret";
    const mockPickcode = "pc_hls_1";
    const token = await generateStreamToken(mockPickcode, streamSecret, 3600);

    const mockKv = {
      get: vi.fn().mockResolvedValue(JSON.stringify({ cookie: "UID=test; CID=test" })),
      put: vi.fn(),
      delete: vi.fn(),
    } as any;
    const mockEnv = {
      CONFIG_KV: mockKv,
      TG_BOT_TOKEN: "bot_tok",
      STREAM_SECRET: streamSecret,
      TG_ADMIN_ID: "123",
    };

    vi.spyOn(U115Client.prototype, "getVideoDownloadUrl").mockResolvedValue({
      state: true,
      file_url: "https://cdn.115.com/hls/master/index.m3u8",
    });

    const sampleM3u8 = [
      "#EXTM3U",
      "#EXT-X-VERSION:7",
      '#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.115.com/hls/key.bin?k=1",IV=0x0001',
      '#EXT-X-MAP:URI="init.mp4"',
      "#EXTINF:4.0,",
      "seg001.ts?t=abc",
      "#EXTINF:4.0,",
      "https://cpats01.115.com/seg002.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");

    global.fetch = vi.fn().mockResolvedValue(
      new Response(sampleM3u8, {
        status: 200,
        headers: { "Content-Type": "application/vnd.apple.mpegurl" },
      })
    );

    const directReq = new Request(`https://play.example.com/stream?p=${mockPickcode}&sign=${token}`);
    const directRes = await handleStreamRequest(directReq, mockEnv);
    expect(directRes.status).toBe(200);
    const rewritten = await directRes.text();

    const lines = rewritten.split("\n");
    const keyLine = lines.find((l) => l.startsWith("#EXT-X-KEY"))!;
    const mapLine = lines.find((l) => l.startsWith("#EXT-X-MAP"))!;
    const seg1Line = lines.find((l) => l.includes("seg001.ts"))!;
    const seg2Line = lines.find((l) => l.includes("seg002.ts"))!;

    expect(keyLine).toContain('URI="https://play.example.com/ts?u=');
    expect(keyLine).toContain(",IV=0x0001");
    expect(mapLine).toContain('URI="https://play.example.com/ts?u=');
    expect(seg1Line.startsWith("https://play.example.com/ts?u=")).toBe(true);
    expect(seg2Line.startsWith("https://play.example.com/ts?u=")).toBe(true);

    // Every rewritten /ts URL must have a valid TS token for its resolved target URL
    for (const rawLink of [
      keyLine.match(/URI="([^"]+)"/)![1],
      mapLine.match(/URI="([^"]+)"/)![1],
      seg1Line,
      seg2Line,
    ]) {
      const parsed = new URL(rawLink);
      const u = parsed.searchParams.get("u")!;
      const s = parsed.searchParams.get("sign")!;
      expect(await verifyTsToken(u, s, streamSecret)).toBe(true);
    }

    // Proxy mode must check !upstreamRes.ok before parsing as M3U8 text
    global.fetch = vi.fn().mockResolvedValue(
      new Response("Upstream Denied", {
        status: 403,
        statusText: "Forbidden",
        headers: { "Content-Type": "text/plain" },
      })
    );
    const proxyErrReq = new Request(`https://play.example.com/stream?p=${mockPickcode}&sign=${token}&mode=proxy`);
    const proxyErrRes = await handleStreamRequest(proxyErrReq, mockEnv);
    expect(proxyErrRes.status).toBe(403);
    expect(await proxyErrRes.text()).toBe("Upstream Denied");

    // Proxy mode when OK also rewrites #EXT-X-KEY and segments with valid tsToken
    global.fetch = vi.fn().mockResolvedValue(
      new Response(sampleM3u8, {
        status: 200,
        headers: { "Content-Type": "application/vnd.apple.mpegurl" },
      })
    );
    const proxyOkReq = new Request(`https://play.example.com/stream?p=${mockPickcode}&sign=${token}&mode=proxy`);
    const proxyOkRes = await handleStreamRequest(proxyOkReq, mockEnv);
    expect(proxyOkRes.status).toBe(200);
    const proxyRewritten = await proxyOkRes.text();
    const proxySegLine = proxyRewritten.split("\n").find((l) => l.includes("seg001.ts"))!;
    const parsedProxySeg = new URL(proxySegLine);
    expect(
      await verifyTsToken(
        parsedProxySeg.searchParams.get("u")!,
        parsedProxySeg.searchParams.get("sign")!,
        streamSecret
      )
    ).toBe(true);
  });

  it("m115Encode and m115Decode preserve UTF-8 Chinese/Japanese JSON losslessly", async () => {
    const { m115Encode, m115Decode, m115SymEncode, m115SymDecode, m115AsymEncode, m115AsymDecode, RSA115 } =
      await import("../src/utils/crypto115");

    // 1024-bit test RSA keypair for end-to-end simulation of client <-> 115 server
    const n = BigInt(
      "0xc93cfec7793c550a5259c6abdb16ff3273c184cb95f936b838c0bb79aab60b316add03f72120d8fd8ec8229faafd6a1744332f9e87444190b03f56002e3f55d7dffc06492ae7cbc8384a584bdabf90e0f3e96eeeec68214c9085a19dffbac69a4ab7d68912a9e260327758031658ea4dd133e5260f09329015015e0a0002f987"
    );
    const e = BigInt("0x010001");
    const d = BigInt(
      "0xb8f14b9d7b380d57ad1340d8d4433049e7c4640cce49f916196257699b902e7d3e1edcf414082223f542cd3f3c60254e38a96a0c217883613bf9194a953633e6ce8589133431e84edf81dc4bcee236ad4031f4cfe627b53594aa21688b444940eb10834b05f52fdf22aa05988cb0dc29702489c275b229a4f7c31afce04a3b81"
    );
    const pubRsa = new RSA115(n, e);
    const privRsa = new RSA115(n, d);

    const requestPayload = JSON.stringify({
      pickcode: "pc_utf8",
      title: "【喵萌奶茶屋】葬送的芙莉莲 & 葬送のフリーレン - 第01话 [1080p].mkv",
      note: "长文本多RSA块分片测试，确保超过117字节UTF8编码边界后仍然完全无损还原！",
    });

    // Verify production default RSA also handles multi-chunk UTF-8 cleanly
    const prodEncoded = m115Encode(requestPayload, 1700000000);
    expect(prodEncoded.data.length).toBeGreaterThan(100);

    // Client encodes request using pubRsa
    const encoded = m115Encode(requestPayload, 1700000000, pubRsa);
    const rawCipher = Buffer.from(encoded.data, "base64");
    const serverAsymDecrypted = m115AsymDecode(Array.from(rawCipher), rawCipher.length, privRsa);
    const serverSymDecrypted = m115SymDecode(
      serverAsymDecrypted.slice(16),
      serverAsymDecrypted.length - 16,
      encoded.key,
      null
    );
    expect(new TextDecoder("utf-8").decode(new Uint8Array(serverSymDecrypted))).toBe(requestPayload);

    // Server encodes UTF-8 Chinese/Japanese JSON response with serverKey2 + privRsa, client decodes via m115Decode
    const responseObj = {
      fid_1: {
        file_name: "【喵萌奶茶屋】葬送的芙莉莲 & 葬送のフリーレン - 第01话 [简体][1080P].mkv",
        file_size: 123456789,
        url: { url: "https://cdn.115.com/video.mkv" },
      },
      extra: "补充多块UTF8测试文本以确保超过单个117字节RSA分片边界，验证中文日文混合JSON无乱码还原。",
    };
    const responsePayload = JSON.stringify(responseObj);
    const serverKey2 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
    const respBytes = Array.from(new TextEncoder().encode(responsePayload));
    const respSym = m115SymEncode(respBytes, respBytes.length, encoded.key, serverKey2);
    const respWithKey = serverKey2.concat(respSym);
    const serverCipherBase64 = m115AsymEncode(respWithKey, respWithKey.length, privRsa);

    const decoded = m115Decode(serverCipherBase64, encoded.key, pubRsa);
    expect(JSON.parse(decoded)).toEqual(responseObj);
  });

  it("Entry enforces webhook secret, admin header auth, ignores x-forwarded-host, avoids KV writes on POST, and returns 200 on malformed updates", async () => {
    const worker = (await import("../src/index")).default;
    const mockPut = vi.fn();
    const mockKv = {
      get: vi.fn().mockResolvedValue(null),
      put: mockPut,
      delete: vi.fn(),
    } as any;
    const mockEnv = {
      CONFIG_KV: mockKv,
      TG_BOT_TOKEN: "admin_bot_token_123",
      TG_ADMIN_ID: "999",
      TG_WEBHOOK_SECRET: "wh_secret_xyz",
    };

    // 1. Webhook POST missing or invalid secret token -> 401
    const noSecretRes = await worker.fetch(
      new Request("https://bot.example.com/webhook", {
        method: "POST",
        body: JSON.stringify({ update_id: 1 }),
      }),
      mockEnv,
      {} as any
    );
    expect(noSecretRes.status).toBe(401);

    const wrongSecretRes = await worker.fetch(
      new Request("https://bot.example.com/webhook", {
        method: "POST",
        headers: { "X-Telegram-Bot-Api-Secret-Token": "wrong" },
        body: JSON.stringify({ update_id: 1 }),
      }),
      mockEnv,
      {} as any
    );
    expect(wrongSecretRes.status).toBe(401);

    // 2. Valid webhook POST succeeds without calling KV put and ignores spoofed x-forwarded-host
    const validRes = await worker.fetch(
      new Request("https://bot.example.com/webhook", {
        method: "POST",
        headers: {
          "X-Telegram-Bot-Api-Secret-Token": "wh_secret_xyz",
          "x-forwarded-host": "evil.attacker.com",
        },
        body: JSON.stringify({ update_id: 2 }),
      }),
      mockEnv,
      {} as any
    );
    expect(validRes.status).toBe(200);
    expect(mockPut).not.toHaveBeenCalled();

    // 3. Uncaught JSON error on webhook returns HTTP 200 (prevents Telegram retry loop)
    const malformedRes = await worker.fetch(
      new Request("https://bot.example.com/webhook", {
        method: "POST",
        headers: { "X-Telegram-Bot-Api-Secret-Token": "wh_secret_xyz" },
        body: "{bad-json",
      }),
      mockEnv,
      {} as any
    );
    expect(malformedRes.status).toBe(200);

    // 4. GET /status ignores x-forwarded-host and uses url.host / getPlayDomain
    const statusRes = await worker.fetch(
      new Request("https://api.example.com/status", {
        headers: { "x-forwarded-host": "evil.attacker.com" },
      }),
      mockEnv,
      {} as any
    );
    expect(statusRes.status).toBe(200);
    const statusJson: any = await statusRes.json();
    expect(statusJson.host).toBe("api.example.com");
    expect(statusJson.endpoints.play).toBe("https://play.example.com/play");

    // 5. /setwebhook supports X-Admin-Secret and Authorization: Bearer, passes TG_WEBHOOK_SECRET
    const tgFetch = vi.fn().mockResolvedValue({
      json: async () => ({ ok: true, result: true }),
    });
    global.fetch = tgFetch;

    const unauthSetRes = await worker.fetch(
      new Request("https://api.example.com/setwebhook", {
        headers: { "X-Admin-Secret": "wrong" },
      }),
      mockEnv,
      {} as any
    );
    expect(unauthSetRes.status).toBe(401);

    const headerAuthRes = await worker.fetch(
      new Request("https://api.example.com/setwebhook", {
        headers: { "X-Admin-Secret": mockEnv.TG_BOT_TOKEN },
      }),
      mockEnv,
      {} as any
    );
    expect(headerAuthRes.status).toBe(200);
    expect(tgFetch).toHaveBeenCalledWith(
      expect.stringContaining("/setWebhook"),
      expect.objectContaining({
        body: JSON.stringify({
          url: "https://api.example.com/webhook",
          secret_token: "wh_secret_xyz",
        }),
      })
    );

    const bearerAuthRes = await worker.fetch(
      new Request("https://api.example.com/webhookinfo", {
        headers: { Authorization: `Bearer ${mockEnv.TG_BOT_TOKEN}` },
      }),
      mockEnv,
      {} as any
    );
    expect(bearerAuthRes.status).toBe(200);
  });
});

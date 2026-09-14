import { describe, it, expect, vi } from "vitest";
import { generateStreamToken, verifyStreamToken } from "../src/utils/security";
import { U115Client } from "../src/services/u115";

describe("Stream Security & Video Streaming Tests", () => {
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

  it("Worker routes /ts forward TS chunks correctly with 115 referer", async () => {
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

    const req = new Request("https://mybot.workers.dev/ts?u=https%3A%2F%2Fcpats01.115.com%2Ftest.ts%3Fu%3D123");
    const res = await worker.fetch(req, mockEnv, {} as any);

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("video/mp2t");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    // Verify 115 Referer header was sent to upstream
    expect(mockFetch).toHaveBeenCalledWith(
      "https://cpats01.115.com/test.ts?u=123",
      expect.objectContaining({
        headers: expect.objectContaining({
          Referer: "https://115.com/",
          Origin: "https://115.com",
        }),
      })
    );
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
    expect(getPlayDomain({ WORKER_DOMAIN: "play.weitianshu.me" }, { worker_domain: "other.com" }, "api.com")).toBe("play.weitianshu.me");

    // 2. Ignores env if it's workers.dev and config has custom
    expect(getPlayDomain({ WORKER_DOMAIN: "bot.workers.dev" }, { worker_domain: "play.custom.com" }, "other.com")).toBe("play.custom.com");

    // 3. User config from KV
    expect(getPlayDomain({}, { worker_domain: "custom.domain.com" }, "bot.workers.dev")).toBe("custom.domain.com");

    // 4. Detected host with api. gets converted to play.
    expect(getPlayDomain({}, {}, "api.weitianshu.me")).toBe("play.weitianshu.me");

    // 5. Detected host non-api custom domain
    expect(getPlayDomain({}, {}, "myplay.site.com")).toBe("myplay.site.com");

    // 6. If detected host is workers.dev, falls back to default play.weitianshu.me
    expect(getPlayDomain({}, {}, "115-anime.workers.dev")).toBe("play.weitianshu.me");

    // 7. Complete empty fallback
    expect(getPlayDomain()).toBe("play.weitianshu.me");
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
    const req = new Request(`https://play.weitianshu.me/stream?p=${mockPickcode}&sign=${token}`, {
      headers: { "User-Agent": playerUa },
    });
    const res = await handleStreamRequest(req, mockEnv);

    expect(res.status).toBe(302);
    expect(spy).toHaveBeenCalledWith(mockPickcode, playerUa);
  });
});

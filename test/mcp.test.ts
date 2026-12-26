import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { API_ENDPOINTS, KV_KEYS } from "../src/config/constants";
import worker from "../src/index";
import type { AnimeSubscription, Env, UserConfig } from "../src/types";
import { base32ToHex } from "../src/utils/parser";
import { verifyStreamToken } from "../src/utils/security";

const TEST_MCP_TOKEN = "mcp-super-secret-token-value-9f8e7d";
const TEST_COOKIE = "UID=115_SECRET_COOKIE_UID; CID=115_SECRET_COOKIE_CID; SEID=115_SECRET_SEID";
const TEST_NEW_COOKIE = "UID=NEW_115_UID; CID=NEW_115_CID; SEID=NEW_115_SEID";
const TEST_TG_TOKEN = "999888777:AAABBBCCCDDD_SECRET_TG_TOKEN";
const TEST_STREAM_SECRET = "stream-hmac-secret-value-1a2b3c";
const TEST_HOST = "anime.example.workers.dev";
const TEST_PLAY_DOMAIN = "play.example.com";

const BASE32_HASH = "MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U";
const EXPECTED_HEX_HASH = base32ToHex(BASE32_HASH)!.toLowerCase();

const EXPECTED_TOOL_NAMES = [
  "anime_get_calendar",
  "anime_discover",
  "anime_get_details",
  "anime_search_resources",
  "profile_get",
  "profile_update",
  "subscription_list",
  "subscription_upsert",
  "subscription_update",
  "subscription_remove",
  "subscription_check",
  "subscription_summary",
  "download_episodes",
  "offline_tasks_status",
  "library_organize",
  "library_delete_anime",
  "drive_status_and_auth",
  "drive_folders",
] as const;

type WorkerEnv = Env & {
  TG_WEBHOOK_SECRET?: string;
  STREAM_SECRET?: string;
};

function createMockKv() {
  const store = new Map<string, string>();
  const kv = {
    get: vi.fn(async (key: string, type?: string) => {
      const val = store.get(key);
      if (val === undefined) return null;
      return type === "json" ? JSON.parse(val) : val;
    }),
    put: vi.fn(async (key: string, value: string, _options?: KVNamespacePutOptions) => {
      store.set(key, value);
    }),
    delete: vi.fn(async (key: string) => {
      store.delete(key);
    }),
  } as unknown as KVNamespace;

  return { kv, store };
}

function createEnv(kv: KVNamespace, overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    TG_BOT_TOKEN: "",
    TG_ADMIN_ID: "123456789",
    CONFIG_KV: kv,
    MCP_AUTH_TOKEN: TEST_MCP_TOKEN,
    STREAM_SECRET: TEST_STREAM_SECRET,
    ...overrides,
  };
}

function createExecutionContext(): ExecutionContext {
  return {
    waitUntil: vi.fn(),
    passThroughOnException: vi.fn(),
  } as unknown as ExecutionContext;
}

function makeSub(overrides: Partial<AnimeSubscription> = {}): AnimeSubscription {
  return {
    id: "sub_frieren_s2",
    animeName: "葬送的芙莉莲 第二季",
    officialTitle: "葬送的芙莉莲 第二季",
    japaneseName: "葬送のフリーレン 第2期",
    season: 2,
    targetCid: "2002",
    targetPath: "/Anime/葬送的芙莉莲 第二季/Season 2",
    downloadedEpisodes: [1, 2],
    totalEps: 12,
    source: "auto",
    status: "active",
    subjectId: 5001,
    airDate: "2026-01-16",
    airWeekday: 5,
    preferredQuality: "1080p",
    preferredLang: "CHS_JP",
    episodeOffset: 0,
    startEpisode: 1,
    pendingOrganize: [],
    consecutiveFailures: 0,
    createdAt: "2026-01-10T00:00:00.000Z",
    lastCheckedAt: "2026-01-23T12:00:00.000Z",
    ...overrides,
  };
}

function makeConfig(overrides: Partial<UserConfig> = {}): UserConfig {
  return {
    cookie: TEST_COOKIE,
    user_name: "TestAnimeUser",
    anime_root_cid: "1000",
    anime_root_path: "/Anime",
    magnet_root_cid: "9000",
    magnet_root_path: "/磁力下载",
    preferred_source: "auto",
    worker_domain: TEST_PLAY_DOMAIN,
    updated_at: "2026-12-25T00:00:00.000Z",
    ...overrides,
  };
}

function jsonHttpResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function xmlHttpResponse(xml: string, status = 200): Response {
  return new Response(xml, {
    status,
    headers: { "Content-Type": "application/rss+xml; charset=utf-8" },
  });
}

async function seedKv(
  kv: KVNamespace,
  data: {
    config?: UserConfig;
    subscriptions?: AnimeSubscription[];
    events?: unknown[];
  }
) {
  if (data.config) {
    await kv.put(KV_KEYS.CONFIG, JSON.stringify(data.config));
  }
  if (data.subscriptions) {
    await kv.put(
      KV_KEYS.SUBSCRIPTIONS,
      JSON.stringify({ subscriptions: data.subscriptions })
    );
  }
  if (data.events) {
    await kv.put(
      KV_KEYS.SUB_ACTIVITY_LOG,
      JSON.stringify({ events: data.events })
    );
  }
}

async function mcpFetch(
  env: WorkerEnv,
  init: {
    method?: string;
    path?: string;
    body?: string | unknown;
    headers?: Record<string, string>;
    includeDefaultAuth?: boolean;
  } = {}
): Promise<Response> {
  const method = init.method || "POST";
  const path = init.path || "/mcp";
  const headers: Record<string, string> = {};

  if (init.includeDefaultAuth !== false) {
    headers.Authorization = `Bearer ${TEST_MCP_TOKEN}`;
  }
  if (init.headers) {
    Object.assign(headers, init.headers);
  }

  let bodyStr: string | undefined;
  if (init.body !== undefined) {
    if (typeof init.body === "string") {
      bodyStr = init.body;
    } else {
      bodyStr = JSON.stringify(init.body);
      if (!headers["Content-Type"]) {
        headers["Content-Type"] = "application/json";
      }
    }
  }

  const req = new Request(`https://${TEST_HOST}${path}`, {
    method,
    headers,
    body: method === "GET" || method === "DELETE" || method === "OPTIONS" ? undefined : bodyStr,
  });

  return worker.fetch(req, env, createExecutionContext());
}

async function rpcCall(
  env: WorkerEnv,
  method: string,
  params?: Record<string, unknown>,
  id: string | number = 1
): Promise<{ res: Response; json: any }> {
  const payload: Record<string, unknown> = {
    jsonrpc: "2.0",
    id,
    method,
  };
  if (params !== undefined) {
    payload.params = params;
  }
  const res = await mcpFetch(env, { body: payload });
  const json = await res.json();
  return { res, json };
}

async function callTool(
  env: WorkerEnv,
  name: string,
  args: Record<string, unknown> = {},
  id = 1
): Promise<{ res: Response; json: any; result: any; data: any }> {
  const { res, json } = await rpcCall(
    env,
    "tools/call",
    { name, arguments: args },
    id
  );
  const result = json?.result;
  let data: any = result?.structuredContent;
  if (data === undefined && result?.content?.[0]?.text) {
    try {
      data = JSON.parse(result.content[0].text);
    } catch {
      data = result.content[0].text;
    }
  }
  return { res, json, result, data };
}

function getAllCalledUrls(fetchMock: ReturnType<typeof vi.fn>): string[] {
  return fetchMock.mock.calls.map((call) => String(call[0]));
}

describe("Remote MCP Server (/mcp) & Tool Suite", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      throw new Error(`Unexpected external fetch blocked in test: ${String(input)}`);
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe("1. Security & Streamable HTTP Transport", () => {
    it("fails closed with 503 when MCP_AUTH_TOKEN is missing, empty, whitespace, or placeholder", async () => {
      const { kv } = createMockKv();
      const badTokens: Array<string | undefined> = [
        undefined,
        "",
        "   ",
        "YOUR_MCP_AUTH_TOKEN",
      ];

      for (const token of badTokens) {
        const env = createEnv(kv, { MCP_AUTH_TOKEN: token });
        for (const method of ["POST", "GET", "DELETE"]) {
          const res = await mcpFetch(env, {
            method,
            includeDefaultAuth: false,
            headers: { Authorization: "Bearer anything" },
            body: method === "POST" ? { jsonrpc: "2.0", id: 1, method: "ping" } : undefined,
          });
          expect(res.status).toBe(503);
          const body = (await res.json()) as any;
          expect(body.error).toContain("MCP_AUTH_TOKEN");
        }
      }
    });

    it("rejects missing, wrong Bearer, wrong X-MCP-Token, and query-param auth with 401", async () => {
      const { kv } = createMockKv();
      const env = createEnv(kv);

      const unauthorizedCases: Array<{
        method?: string;
        path?: string;
        headers?: Record<string, string>;
      }> = [
        { method: "POST", headers: {} },
        { method: "POST", headers: { Authorization: "Bearer wrong-token" } },
        { method: "POST", headers: { "X-MCP-Token": "wrong-token" } },
        { method: "POST", path: `/mcp?token=${encodeURIComponent(TEST_MCP_TOKEN)}`, headers: {} },
        { method: "GET", headers: {} },
        { method: "DELETE", headers: { "X-MCP-Token": "nope" } },
      ];

      for (const c of unauthorizedCases) {
        const res = await mcpFetch(env, {
          method: c.method,
          path: c.path,
          includeDefaultAuth: false,
          headers: c.headers,
          body: c.method === "POST" ? { jsonrpc: "2.0", id: 1, method: "ping" } : undefined,
        });
        expect(res.status).toBe(401);
        expect(res.headers.get("WWW-Authenticate")).toContain("Bearer");
      }
    });

    it("accepts valid Authorization Bearer and X-MCP-Token headers", async () => {
      const { kv } = createMockKv();
      const env = createEnv(kv);

      const bearerRes = await mcpFetch(env, {
        includeDefaultAuth: false,
        headers: { Authorization: `Bearer ${TEST_MCP_TOKEN}` },
        body: { jsonrpc: "2.0", id: 1, method: "ping" },
      });
      expect(bearerRes.status).toBe(200);
      expect(await bearerRes.json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });

      const headerRes = await mcpFetch(env, {
        includeDefaultAuth: false,
        headers: { "X-MCP-Token": TEST_MCP_TOKEN },
        body: { jsonrpc: "2.0", id: 2, method: "ping" },
      });
      expect(headerRes.status).toBe(200);
      expect(await headerRes.json()).toEqual({ jsonrpc: "2.0", id: 2, result: {} });
    });

    it("handles OPTIONS (204 CORS without auth), GET (405 Allow), and DELETE (204)", async () => {
      const { kv } = createMockKv();
      const env = createEnv(kv, { MCP_AUTH_TOKEN: undefined });

      // OPTIONS bypasses auth even when MCP_AUTH_TOKEN is unconfigured
      const optRes = await mcpFetch(env, { method: "OPTIONS", includeDefaultAuth: false });
      expect(optRes.status).toBe(204);
      expect(optRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(optRes.headers.get("Access-Control-Allow-Methods")).toContain("POST");
      expect(optRes.headers.get("Access-Control-Allow-Headers")).toContain("X-MCP-Token");
      expect(optRes.headers.get("MCP-Protocol-Version")).toBe("2025-03-26");
      expect(optRes.headers.get("Cache-Control")).toBe("no-store");

      const configuredEnv = createEnv(kv);
      const getRes = await mcpFetch(configuredEnv, { method: "GET" });
      expect(getRes.status).toBe(405);
      expect(getRes.headers.get("Allow")).toBe("POST, DELETE, OPTIONS");

      const delRes = await mcpFetch(configuredEnv, { method: "DELETE" });
      expect(delRes.status).toBe(204);
    });

    it("handles initialize version negotiation, notifications, ping, batching, and JSON-RPC error codes", async () => {
      const { kv } = createMockKv();
      const env = createEnv(kv);

      // initialize: latest protocol version
      const initLatest = await rpcCall(env, "initialize", { protocolVersion: "2025-03-26" }, 10);
      expect(initLatest.res.status).toBe(200);
      expect(initLatest.json.result.protocolVersion).toBe("2025-03-26");
      expect(initLatest.json.result.capabilities).toEqual({
        tools: { listChanged: false },
        resources: { subscribe: false, listChanged: false },
        prompts: { listChanged: false },
      });
      expect(initLatest.json.result.serverInfo.name).toBe("anime-115-mcp");
      expect(typeof initLatest.json.result.instructions).toBe("string");

      // initialize: legacy protocol version negotiation
      const initLegacy = await rpcCall(env, "initialize", { protocolVersion: "2024-11-05" }, 11);
      expect(initLegacy.json.result.protocolVersion).toBe("2024-11-05");

      // initialize: unsupported version falls back to latest
      const initFallback = await rpcCall(env, "initialize", { protocolVersion: "1999-01-01" }, 12);
      expect(initFallback.json.result.protocolVersion).toBe("2025-03-26");

      // notification -> 202 empty body
      const notifRes = await mcpFetch(env, {
        body: { jsonrpc: "2.0", method: "notifications/initialized" },
      });
      expect(notifRes.status).toBe(202);
      expect(await notifRes.text()).toBe("");

      // ping -> {}
      const ping = await rpcCall(env, "ping", undefined, "p1");
      expect(ping.json).toEqual({ jsonrpc: "2.0", id: "p1", result: {} });

      // batch array (request + notification + second request)
      const batchRes = await mcpFetch(env, {
        body: [
          { jsonrpc: "2.0", id: 1, method: "ping" },
          { jsonrpc: "2.0", method: "notifications/initialized" },
          { jsonrpc: "2.0", id: 2, method: "resources/list" },
        ],
      });
      expect(batchRes.status).toBe(200);
      const batchJson = (await batchRes.json()) as any[];
      expect(batchJson).toHaveLength(2);
      expect(batchJson[0]).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
      expect(batchJson[1].id).toBe(2);
      expect(batchJson[1].result.resources).toHaveLength(4);

      // empty batch -> 400 -32600
      const emptyBatchRes = await mcpFetch(env, { body: [] });
      expect(emptyBatchRes.status).toBe(400);
      expect(((await emptyBatchRes.json()) as any).error.code).toBe(-32600);

      // malformed JSON -> 400 -32700
      const badJsonRes = await mcpFetch(env, {
        body: "{not valid json",
        headers: { "Content-Type": "application/json" },
      });
      expect(badJsonRes.status).toBe(400);
      expect(((await badJsonRes.json()) as any).error.code).toBe(-32700);

      // unknown method -> -32601
      const unknownMethod = await rpcCall(env, "does/not/exist", {}, 20);
      expect(unknownMethod.json.error.code).toBe(-32601);

      // unknown tool -> -32602
      const unknownTool = await rpcCall(env, "tools/call", { name: "nonexistent_tool", arguments: {} }, 21);
      expect(unknownTool.json.error.code).toBe(-32602);

      // invalid tools/call params -> -32602
      const missingName = await rpcCall(env, "tools/call", { arguments: {} }, 22);
      expect(missingName.json.error.code).toBe(-32602);

      const nonObjArgs = await rpcCall(env, "tools/call", { name: "profile_get", arguments: "bad" as any }, 23);
      expect(nonObjArgs.json.error.code).toBe(-32602);
    });

    it("reports mcpEnabled and endpoints.mcp on GET /status without leaking MCP_AUTH_TOKEN", async () => {
      const { kv } = createMockKv();

      const disabledRes = await worker.fetch(
        new Request(`https://${TEST_HOST}/status`),
        createEnv(kv, { MCP_AUTH_TOKEN: undefined }),
        createExecutionContext()
      );
      expect(disabledRes.status).toBe(200);
      const disabledBody = (await disabledRes.json()) as any;
      expect(disabledBody.version).toBe("2.0.0");
      expect(disabledBody.mcpEnabled).toBe(false);
      expect(disabledBody.endpoints.mcp).toBe(`https://${TEST_HOST}/mcp`);

      const enabledRes = await worker.fetch(
        new Request(`https://${TEST_HOST}/status`),
        createEnv(kv, { MCP_AUTH_TOKEN: TEST_MCP_TOKEN }),
        createExecutionContext()
      );
      expect(enabledRes.status).toBe(200);
      const enabledText = await enabledRes.text();
      expect(enabledText).not.toContain(TEST_MCP_TOKEN);
      const enabledBody = JSON.parse(enabledText);
      expect(enabledBody.mcpEnabled).toBe(true);
      expect(enabledBody.endpoints.mcp).toBe(`https://${TEST_HOST}/mcp`);
    });
  });

  describe("2. Discovery & Taste Profile Tools", () => {
    it("tools/list returns all 18 unique tools with annotations and JSON schemas", async () => {
      const { kv } = createMockKv();
      const env = createEnv(kv);

      const { json } = await rpcCall(env, "tools/list");
      const tools: any[] = json.result.tools;
      expect(tools).toHaveLength(18);

      const names = tools.map((t) => t.name);
      expect(new Set(names).size).toBe(18);
      expect(names.sort()).toEqual([...EXPECTED_TOOL_NAMES].sort());

      for (const tool of tools) {
        expect(typeof tool.description).toBe("string");
        expect(tool.description.length).toBeGreaterThan(0);
        expect(tool.inputSchema).toBeTruthy();
        expect(tool.inputSchema.type).toBe("object");
        expect(typeof tool.inputSchema.properties).toBe("object");
      }

      const byName = new Map(tools.map((t) => [t.name, t]));
      expect(byName.get("profile_get").annotations).toEqual({ readOnlyHint: true });
      expect(byName.get("profile_update").annotations).toEqual({ idempotentHint: true });
      expect(byName.get("anime_get_calendar").annotations).toEqual({
        readOnlyHint: true,
        openWorldHint: true,
      });
      expect(byName.get("library_delete_anime").annotations).toEqual({ destructiveHint: true });
      expect(byName.get("subscription_remove").annotations).toEqual({ destructiveHint: true });
      expect(byName.get("offline_tasks_status").annotations).toEqual({ readOnlyHint: true });
    });

    it("profile_update and profile_get roundtrip cleanly and never leak cookies or secrets", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, { config: makeConfig() });
      const env = createEnv(kv, { TG_BOT_TOKEN: TEST_TG_TOKEN });

      const upd = await callTool(env, "profile_update", {
        favoriteGenres: ["奇幻", "冒险", "奇幻"],
        dislikedGenres: ["后宫"],
        minScore: 7.5,
        preferredQuality: "4K",
        preferredLang: "CHS_JP",
        preferredSubgroups: ["喵萌奶茶屋"],
        blockedSubgroups: ["BadGroup"],
        autoSubscribePolicy: "auto_high_confidence",
        notes: "偏好高质量剧作",
      });
      expect(upd.result.isError).toBeFalsy();
      expect(upd.data.profile.favoriteGenres).toEqual(["奇幻", "冒险"]);
      expect(upd.data.profile.preferredQuality).toBe("4K");
      expect(upd.data.profile.minScore).toBe(7.5);
      expect(upd.data.profile.autoSubscribePolicy).toBe("auto_high_confidence");

      const got = await callTool(env, "profile_get");
      expect(got.result.isError).toBeFalsy();
      const rawText = got.result.content[0].text;
      const rawStructured = JSON.stringify(got.result.structuredContent);

      for (const secret of [TEST_COOKIE, TEST_TG_TOKEN, TEST_MCP_TOKEN, TEST_STREAM_SECRET]) {
        expect(rawText).not.toContain(secret);
        expect(rawStructured).not.toContain(secret);
      }

      expect(got.data.profile.favoriteGenres).toEqual(["奇幻", "冒险"]);
      expect(got.data.profile.blockedSubgroups).toEqual(["BadGroup"]);
      expect(got.data.systemConfigSummary).toEqual({
        u115Configured: true,
        userName: "TestAnimeUser",
        animeRootPath: "/Anime",
        magnetRootPath: "/磁力下载",
        preferredSource: "auto",
        workerDomain: TEST_PLAY_DOMAIN,
      });

      // Verify null clears minScore and notes
      const cleared = await callTool(env, "profile_update", { minScore: null, notes: null });
      expect(cleared.data.profile.minScore).toBeUndefined();
      expect(cleared.data.profile.notes).toBeUndefined();
    });

    it("anime_get_calendar filters by weekday and evaluates alreadySubscribed and profileFit", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, { subscriptions: [makeSub({ subjectId: 5001 })] });
      const env = createEnv(kv);

      await callTool(env, "profile_update", {
        favoriteGenres: ["奇幻"],
        minScore: 7.5,
      });

      global.fetch = vi.fn(async (url: RequestInfo | URL) => {
        if (String(url) === API_ENDPOINTS.BANGUMI_CALENDAR) {
          return jsonHttpResponse([
            {
              weekday: { id: 1, cn: "星期一" },
              items: [
                {
                  id: 1111,
                  name: "Monday Show",
                  name_cn: "周一新番",
                  rating: { score: 6.0 },
                  summary: "普通日常",
                },
              ],
            },
            {
              weekday: { id: 5, cn: "星期五" },
              items: [
                {
                  id: 5001,
                  name: "Sousou no Frieren 2nd Season",
                  name_cn: "葬送的芙莉莲 第二季",
                  air_date: "2026-01-16",
                  rating: { score: 8.9 },
                  collection: { doing: 20000 },
                  summary: "奇幻旅途继续",
                },
                {
                  id: 5002,
                  name: "New Fantasy",
                  name_cn: "新奇幻番",
                  rating: { score: 8.0 },
                  summary: "奇幻冒险故事",
                },
              ],
            },
          ]);
        }
        throw new Error(`Unexpected URL: ${String(url)}`);
      }) as unknown as typeof fetch;

      const { result, data } = await callTool(env, "anime_get_calendar", { weekday: 5 });
      expect(result.isError).toBeFalsy();
      expect(data.days).toHaveLength(1);
      expect(data.days[0].weekday).toBe(5);
      expect(data.days[0].items).toHaveLength(2);

      const frieren = data.days[0].items[0];
      expect(frieren.alreadySubscribed).toBe(true);
      expect(frieren.subscriptionId).toBe("sub_frieren_s2");
      expect(frieren.profileFit.verdict).toBe("strong_match");

      const other = data.days[0].items[1];
      expect(other.alreadySubscribed).toBe(false);
      expect(other.subscriptionId).toBeNull();
      expect(other.profileFit.verdict).toBe("strong_match");
      expect(data.summary).toEqual({
        totalDays: 1,
        totalItems: 2,
        subscribedCount: 1,
        strongMatchCount: 2,
      });
    });

    it("anime_discover forwards filters to Bangumi search API and attaches subscription and profileFit", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, { subscriptions: [makeSub({ subjectId: 5001 })] });
      const env = createEnv(kv);

      await callTool(env, "profile_update", {
        favoriteGenres: ["奇幻"],
        dislikedGenres: ["后宫"],
        minScore: 7.5,
      });

      let capturedUrl = "";
      let capturedBody: any = null;

      global.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        if (u.startsWith(API_ENDPOINTS.BANGUMI_SEARCH)) {
          capturedUrl = u;
          capturedBody = JSON.parse(String(init?.body || "{}"));
          return jsonHttpResponse({
            data: [
              {
                id: 5001,
                name: "Sousou no Frieren 2nd Season",
                name_cn: "葬送的芙莉莲 第二季",
                date: "2026-01-16",
                eps: 12,
                rating: { score: 8.9, rank: 10 },
                tags: [{ name: "奇幻", count: 900 }],
                summary: "奇幻冒险续篇",
              },
              {
                id: 6002,
                name: "Harem Show",
                name_cn: "避雷测试番",
                date: "2026-04-01",
                eps: 12,
                rating: { score: 7.6, rank: 500 },
                tags: [{ name: "后宫", count: 500 }],
                summary: "典型后宫题材",
              },
            ],
          });
        }
        if (u.includes("/subjects/6002/subjects")) {
          return jsonHttpResponse([]);
        }
        throw new Error(`Unexpected URL: ${u}`);
      }) as unknown as typeof fetch;

      const { result, data } = await callTool(env, "anime_discover", {
        keyword: "芙莉莲",
        tags: ["奇幻"],
        airDateFrom: "2026-01-01",
        airDateTo: "2026-12-31",
        minScore: 7.0,
        maxScore: 9.5,
        sort: "score",
        limit: 5,
        offset: 2,
      });

      expect(result.isError).toBeFalsy();
      expect(capturedUrl).toBe(`${API_ENDPOINTS.BANGUMI_SEARCH}?limit=5&offset=2`);
      expect(capturedBody).toEqual({
        keyword: "芙莉莲",
        sort: "score",
        filter: {
          type: [2],
          tag: ["奇幻"],
          air_date: [">=2026-01-01", "<=2026-12-31"],
          rating: [">=7", "<=9.5"],
        },
      });

      expect(data.totalReturned).toBe(2);
      expect(data.items[0].alreadySubscribed).toBe(true);
      expect(data.items[0].subscriptionId).toBe("sub_frieren_s2");
      expect(data.items[0].profileFit.verdict).toBe("strong_match");
      expect(data.items[1].alreadySubscribed).toBe(false);
      expect(data.items[1].profileFit.verdict).toBe("mismatch");
    });

    it("anime_get_details supports subjectId and keyword, includes episodes/airedSummary, and returns NOT_FOUND", async () => {
      const { kv } = createMockKv();
      const env = createEnv(kv);

      await callTool(env, "profile_update", { favoriteGenres: ["悬疑"], minScore: 7.0 });

      global.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        if (u === API_ENDPOINTS.BANGUMI_SEARCH) {
          const body = JSON.parse(String(init?.body || "{}"));
          if (body.keyword === "不存在的作品") {
            return jsonHttpResponse({ data: [] });
          }
          return jsonHttpResponse({
            data: [
              {
                id: 7777,
                name: "Mystery Anime",
                name_cn: "悬疑佳作",
                date: "2026-10-01",
                eps: 12,
                rating: { score: 8.2 },
              },
            ],
          });
        }
        if (u === `${API_ENDPOINTS.BANGUMI_SUBJECTS}/7777`) {
          return jsonHttpResponse({
            id: 7777,
            name: "Mystery Anime",
            name_cn: "悬疑佳作",
            date: "2026-10-01",
            eps: 12,
            platform: "TV",
            summary: "烧脑悬疑推理故事",
            rating: { score: 8.2, rank: 120 },
            tags: [{ name: "悬疑", count: 800 }],
            meta_tags: ["TV", "推理"],
            collection: { wish: 1000, collect: 500, doing: 3000 },
          });
        }
        if (u === `${API_ENDPOINTS.BANGUMI_SUBJECTS}/7777/subjects`) {
          return jsonHttpResponse([]);
        }
        if (u.startsWith(`${API_ENDPOINTS.BANGUMI_EPISODES}?subject_id=7777`)) {
          return jsonHttpResponse({
            data: [
              { id: 1, type: 0, sort: 1, ep: 1, name: "Ep 1", name_cn: "第1话", airdate: "2020-01-01" },
              { id: 2, type: 0, sort: 2, ep: 2, name: "Ep 2", name_cn: "第2话", airdate: "2020-01-08" },
              { id: 3, type: 0, sort: 3, ep: 3, name: "Ep 3", name_cn: "第3话", airdate: "2099-01-15" },
            ],
          });
        }
        throw new Error(`Unexpected URL: ${u}`);
      }) as unknown as typeof fetch;

      const byId = await callTool(env, "anime_get_details", { subjectId: 7777 });
      expect(byId.result.isError).toBeFalsy();
      expect(byId.data.detail.subjectId).toBe(7777);
      expect(byId.data.profileFit.verdict).toBe("strong_match");
      expect(byId.data.episodes).toHaveLength(3);
      expect(byId.data.airedSummary.airedNumbers).toEqual([1, 2]);
      expect(byId.data.airedSummary.latestAired).toBe(2);
      expect(byId.data.airedSummary.nextEpisode.ep).toBe(3);

      const byKeyword = await callTool(env, "anime_get_details", { keyword: "悬疑佳作" });
      expect(byKeyword.result.isError).toBeFalsy();
      expect(byKeyword.data.detail.officialTitle).toBe("悬疑佳作");

      const missing = await callTool(env, "anime_get_details", { keyword: "不存在的作品" });
      expect(missing.result.isError).toBe(true);
      expect(missing.data.error).toBe("NOT_FOUND");
    });

    it("anime_search_resources aggregates Mikan/DMHY, ranks with profile, flags blocked subgroup, and picks first non-blocked recommendation", async () => {
      const { kv } = createMockKv();
      const env = createEnv(kv);

      await callTool(env, "profile_update", {
        preferredQuality: "1080p",
        preferredLang: "CHS_JP",
        preferredSubgroups: ["LoliHouse"],
        blockedSubgroups: ["BlockedSub"],
      });

      const mikanXml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:torrent="https://mikanani.me/0.1/">
  <channel>
    <item>
      <link>https://mikanani.me/Home/Episode/1111111111111111111111111111111111111111</link>
      <title>[BlockedSub] 测试新番 - 01 [1080p][简日双语]</title>
      <torrent xmlns="https://mikanani.me/0.1/"><contentLength>700000000</contentLength></torrent>
    </item>
    <item>
      <link>https://mikanani.me/Home/Episode/2222222222222222222222222222222222222222</link>
      <title>[LoliHouse] 测试新番 - 01 [1080p][简日双语]</title>
      <torrent xmlns="https://mikanani.me/0.1/"><contentLength>650000000</contentLength></torrent>
    </item>
  </channel>
</rss>`;

      const dmhyXml = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title><![CDATA[[OtherSub] 测试新番 - 01 [720p][繁体中文]]]></title>
      <enclosure url="magnet:?xt=urn:btih:3333333333333333333333333333333333333333" type="application/x-bittorrent" />
    </item>
  </channel>
</rss>`;

      global.fetch = vi.fn(async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u.startsWith(API_ENDPOINTS.MIKAN_SEARCH_RSS)) {
          return xmlHttpResponse(mikanXml);
        }
        if (u.startsWith(API_ENDPOINTS.DMHY_RSS)) {
          return xmlHttpResponse(dmhyXml);
        }
        throw new Error(`Unexpected URL: ${u}`);
      }) as unknown as typeof fetch;

      const { result, data } = await callTool(env, "anime_search_resources", {
        animeName: "测试新番",
        source: "auto",
      });

      expect(result.isError).toBeFalsy();
      expect(data.totalReleases).toBe(3);
      expect(data.clusters).toHaveLength(3);

      const recommended = data.clusters.find((c: any) => c.clusterId === data.recommendedClusterId);
      expect(recommended).toBeTruthy();
      expect(recommended.groupName).toBe("LoliHouse");
      expect(recommended.blocked).toBe(false);

      const blocked = data.clusters.find((c: any) => c.groupName === "BlockedSub");
      expect(blocked.blocked).toBe(true);
      expect(data.clusters[data.clusters.length - 1].groupName).toBe("BlockedSub");

      // When every cluster is blocked, recommendedClusterId must be null
      await callTool(env, "profile_update", {
        blockedSubgroups: ["BlockedSub", "LoliHouse", "OtherSub"],
      });
      const allBlocked = await callTool(env, "anime_search_resources", {
        animeName: "测试新番",
      });
      expect(allBlocked.data.recommendedClusterId).toBeNull();
    });
  });

  describe("3. Subscription Tools & Telegram-Optional Scheduler", () => {
    it("subscription_upsert returns 115_NOT_AUTHENTICATED when unauthenticated", async () => {
      const { kv } = createMockKv();
      const env = createEnv(kv);

      const { result, data } = await callTool(env, "subscription_upsert", {
        animeName: "葬送的芙莉莲",
      });
      expect(result.isError).toBe(true);
      expect(data.error).toBe("115_NOT_AUTHENTICATED");
    });

    it("subscription_upsert resolves Bangumi, creates 115 dir, syncs existing eps, inherits profile defaults, and saves agentNote/tags", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, { config: makeConfig() });
      const env = createEnv(kv);

      await callTool(env, "profile_update", {
        preferredQuality: "4K",
        preferredLang: "CHS",
      });

      global.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        if (u === `${API_ENDPOINTS.BANGUMI_SUBJECTS}/8888`) {
          return jsonHttpResponse({
            id: 8888,
            name: "Dungeon Meshi 2",
            name_cn: "迷宫饭 第二季",
            date: "2026-04-02",
            eps: 24,
            tags: [],
            meta_tags: [],
          });
        }
        if (u === `${API_ENDPOINTS.BANGUMI_SUBJECTS}/8888/subjects`) {
          return jsonHttpResponse([]);
        }
        if (u.startsWith(API_ENDPOINTS.U115_FILES_ADD)) {
          const bodyStr = String(init?.body || "");
          if (bodyStr.includes("cname=%E8%BF%B7%E5%AE%AB%E9%A5%AD")) {
            return jsonHttpResponse({ state: true, cid: "3001" });
          }
          if (bodyStr.includes("cname=Season+2")) {
            return jsonHttpResponse({ state: true, cid: "3002" });
          }
          return jsonHttpResponse({ state: true, cid: "3099" });
        }
        if (u.startsWith(API_ENDPOINTS.U115_FILES)) {
          const parsed = new URL(u);
          const cid = parsed.searchParams.get("cid");
          if (cid === "3002") {
            return jsonHttpResponse({
              state: true,
              count: 2,
              data: [
                { fid: "f1", n: "迷宫饭 第二季 S02E01.mkv", s: 500_000_000, pc: "pc1" },
                { fid: "f2", n: "迷宫饭 第二季 S02E03.mkv", s: 520_000_000, pc: "pc2" },
              ],
            });
          }
          return jsonHttpResponse({ state: true, count: 0, data: [] });
        }
        throw new Error(`Unexpected URL: ${u}`);
      }) as unknown as typeof fetch;

      const { result, data } = await callTool(env, "subscription_upsert", {
        subjectId: 8888,
        agentNote: "高分奇幻美食番",
        tags: ["奇幻", "美食"],
      });

      expect(result.isError).toBeFalsy();
      expect(data.subscription.officialTitle).toBe("迷宫饭 第二季");
      expect(data.subscription.japaneseName).toBe("Dungeon Meshi 2");
      expect(data.subscription.season).toBe(2);
      expect(data.subscription.targetCid).toBe("3002");
      expect(data.subscription.downloadedEpisodes).toEqual([1, 3]);
      expect(data.subscription.preferredQuality).toBe("4K");
      expect(data.subscription.preferredLang).toBe("CHS");
      expect(data.subscription.agentNote).toBe("高分奇幻美食番");
      expect(data.subscription.tags).toEqual(["奇幻", "美食"]);
    });

    it("subscription_list filters by status (active/paused/finished/unhealthy/all) and supports includeDiagnostics", async () => {
      const { kv } = createMockKv();
      const activeHealthy = makeSub({ id: "s_active", status: "active", subjectId: 101 });
      const pausedSub = makeSub({
        id: "s_paused",
        officialTitle: "暂停番",
        animeName: "暂停番",
        status: "paused",
        subjectId: 102,
      });
      const finishedSub = makeSub({
        id: "s_finished",
        officialTitle: "完结番",
        animeName: "完结番",
        status: "finished",
        subjectId: 103,
      });
      const unhealthySub = makeSub({
        id: "s_unhealthy",
        officialTitle: "异常番",
        animeName: "异常番",
        status: "active",
        consecutiveFailures: 3,
        subjectId: 104,
      });

      await seedKv(kv, {
        subscriptions: [activeHealthy, pausedSub, finishedSub, unhealthySub],
      });
      // Seed Bangumi episodes cache for diagnostics so no external fetch is needed
      await kv.put(
        `${KV_KEYS.BGM_EPISODES_PREFIX}101`,
        JSON.stringify([
          { id: 1, type: 0, sort: 1, ep: 1, name: "1", nameCn: "1", airdate: "2020-01-01" },
          { id: 2, type: 0, sort: 2, ep: 2, name: "2", nameCn: "2", airdate: "2020-01-08" },
          { id: 3, type: 0, sort: 3, ep: 3, name: "3", nameCn: "3", airdate: "2020-01-15" },
        ])
      );

      const env = createEnv(kv);

      const all = await callTool(env, "subscription_list", { status: "all" });
      expect(all.data.total).toBe(4);

      const active = await callTool(env, "subscription_list", { status: "active" });
      expect(active.data.subscriptions.map((s: any) => s.id).sort()).toEqual([
        "s_active",
        "s_unhealthy",
      ]);

      const paused = await callTool(env, "subscription_list", { status: "paused" });
      expect(paused.data.subscriptions.map((s: any) => s.id)).toEqual(["s_paused"]);

      const finished = await callTool(env, "subscription_list", { status: "finished" });
      expect(finished.data.subscriptions.map((s: any) => s.id)).toEqual(["s_finished"]);

      const unhealthy = await callTool(env, "subscription_list", { status: "unhealthy" });
      expect(unhealthy.data.subscriptions.map((s: any) => s.id)).toEqual(["s_unhealthy"]);
      expect(unhealthy.data.subscriptions[0].unhealthy).toBe(true);

      const withDiag = await callTool(env, "subscription_list", {
        status: "active",
        includeDiagnostics: true,
      });
      expect(withDiag.data.total).toBe(2);
      const activeDiag = withDiag.data.items.find((i: any) => i.subscription.id === "s_active");
      expect(activeDiag.airedEpisodes).toEqual([1, 2, 3]);
      expect(activeDiag.missingEpisodes).toEqual([3]);
    });

    it("subscription_update patches fields and clears subgroup when clearSubgroup=true", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, {
        subscriptions: [makeSub({ id: "sub_edit", subgroup: "喵萌奶茶屋" })],
      });
      const env = createEnv(kv);

      const { result, data } = await callTool(env, "subscription_update", {
        subscriptionId: "sub_edit",
        clearSubgroup: true,
        preferredQuality: "4K",
        preferredLang: "CHT",
        episodeOffset: 24,
        status: "paused",
        agentNote: "暂停等待合集",
        tags: ["待补"],
      });

      expect(result.isError).toBeFalsy();
      expect(data.subscription.subgroup).toBeUndefined();
      expect(data.subscription.preferredQuality).toBe("4K");
      expect(data.subscription.preferredLang).toBe("CHT");
      expect(data.subscription.episodeOffset).toBe(24);
      expect(data.subscription.status).toBe("paused");
      expect(data.subscription.agentNote).toBe("暂停等待合集");
      expect(data.subscription.tags).toEqual(["待补"]);
    });

    it("subscription_summary returns counts, diagnostics, weeklySchedule, and recentEvents", async () => {
      const { kv } = createMockKv();
      const nowIso = new Date().toISOString();
      await seedKv(kv, {
        subscriptions: [
          makeSub({ id: "s1", airWeekday: 5, downloadedEpisodes: [1], subjectId: 201 }),
          makeSub({ id: "s2", status: "paused", officialTitle: "暂停", animeName: "暂停" }),
        ],
        events: [
          {
            id: "evt_1",
            type: "new_episodes",
            subscriptionId: "s1",
            officialTitle: "葬送的芙莉莲 第二季",
            season: 2,
            episodes: [2],
            timestamp: nowIso,
          },
        ],
      });
      await kv.put(
        `${KV_KEYS.BGM_EPISODES_PREFIX}201`,
        JSON.stringify([
          { id: 1, type: 0, sort: 1, ep: 1, name: "1", nameCn: "1", airdate: "2020-01-01" },
          { id: 2, type: 0, sort: 2, ep: 2, name: "2", nameCn: "2", airdate: "2020-01-08" },
        ])
      );
      const env = createEnv(kv);

      const { result, data } = await callTool(env, "subscription_summary", {
        days: 7,
        fetchBangumi: true,
      });

      expect(result.isError).toBeFalsy();
      expect(data.counts.total).toBe(2);
      expect(data.counts.active).toBe(1);
      expect(data.counts.paused).toBe(1);
      expect(data.counts.missingShows).toBe(1);
      expect(data.diagnostics.find((d: any) => d.id === "s1").missingEpisodes).toEqual([2]);
      expect(data.weeklySchedule["5"]).toHaveLength(1);
      expect(data.recentEvents).toHaveLength(1);
      expect(data.recentEvents[0].id).toBe("evt_1");
    });

    it("subscription_check runs cleanly with empty TG_BOT_TOKEN and makes ZERO calls to api.telegram.org", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, {
        config: makeConfig(),
        subscriptions: [
          makeSub({
            id: "sub_chk",
            downloadedEpisodes: [1],
            preferredQuality: "1080p",
            preferredLang: "CHS_JP",
          }),
        ],
      });
      const env = createEnv(kv, { TG_BOT_TOKEN: "" });

      const ep2Hash = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
      const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u.includes("api.telegram.org")) {
          throw new Error("Telegram API must NOT be called when TG_BOT_TOKEN is empty");
        }
        if (u === API_ENDPOINTS.U115_NAV) {
          return jsonHttpResponse({ state: true, data: { user_id: 42, user_name: "TestAnimeUser" } });
        }
        if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_TASKS)) {
          return jsonHttpResponse({ state: true, tasks: [], count: 0, page_count: 1 });
        }
        if (u.startsWith(API_ENDPOINTS.MIKAN_SEARCH_RSS)) {
          return xmlHttpResponse(`<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:torrent="https://mikanani.me/0.1/">
  <channel>
    <item>
      <link>https://mikanani.me/Home/Episode/${ep2Hash}</link>
      <title>[LoliHouse] 葬送的芙莉莲 第二季 - 02 [1080p][简日双语]</title>
    </item>
  </channel>
</rss>`);
        }
        if (u.startsWith(API_ENDPOINTS.DMHY_RSS)) {
          return xmlHttpResponse(`<?xml version="1.0" encoding="utf-8"?><rss><channel></channel></rss>`);
        }
        if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_ADD)) {
          return jsonHttpResponse({
            state: true,
            result: [{ state: true, info_hash: ep2Hash }],
          });
        }
        throw new Error(`Unexpected URL: ${u}`);
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const { result, data } = await callTool(env, "subscription_check", {
        subscriptionId: "sub_chk",
        notifyTelegram: true, // Even when requested, empty TG_BOT_TOKEN must guard safely
      });

      expect(result.isError).toBeFalsy();
      expect(data.checked).toBe(1);
      expect(data.newEpisodesCount).toBe(1);
      expect(getAllCalledUrls(fetchMock).some((u) => u.includes("api.telegram.org"))).toBe(false);
    });

    it("subscription_remove deletes only from KV without calling any 115 delete APIs", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, {
        config: makeConfig(),
        subscriptions: [makeSub({ id: "sub_rm" })],
      });
      const env = createEnv(kv);

      const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
        throw new Error(`Unexpected fetch during subscription_remove: ${String(url)}`);
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const { result, data } = await callTool(env, "subscription_remove", {
        subscriptionId: "sub_rm",
      });
      expect(result.isError).toBeFalsy();
      expect(data.removed).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();

      const after = await callTool(env, "subscription_list");
      expect(after.data.total).toBe(0);
    });
  });

  describe("4. Drive / Download / Organize / Delete / Auth Tools", () => {
    it("download_episodes converts Base32 magnet to 40-char Hex SHA1, extracts dn before cleaning, and returns signed playUrl", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, {
        config: makeConfig(),
        subscriptions: [makeSub({ id: "sub_dl", targetCid: "2002" })],
      });
      const env = createEnv(kv);

      let pushedBody = "";
      global.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_ADD)) {
          pushedBody = String(init?.body || "");
          return jsonHttpResponse({
            state: true,
            result: [{ state: true, info_hash: EXPECTED_HEX_HASH }],
          });
        }
        if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_TASKS)) {
          // Intentionally omit info_hash match so fallbackName (extracted `dn`) must be used!
          return jsonHttpResponse({
            state: true,
            count: 1,
            page_count: 1,
            tasks: [
              {
                info_hash: "0000000000000000000000000000000000000000",
                name: "Frieren S02E03 Display Name.mkv",
                status: 2,
                percentDone: 100,
                file_id: "5555",
              },
            ],
          });
        }
        if (u.startsWith(API_ENDPOINTS.U115_FILES)) {
          const cid = new URL(u).searchParams.get("cid");
          if (cid === "5555") {
            return jsonHttpResponse({
              state: true,
              count: 1,
              data: [
                {
                  fid: "vid_1",
                  n: "Frieren S02E03 Display Name.mkv",
                  pc: "PICKCODE_ABC123",
                  s: 800_000_000,
                },
              ],
            });
          }
          return jsonHttpResponse({ state: true, count: 0, data: [] });
        }
        throw new Error(`Unexpected URL: ${u}`);
      }) as unknown as typeof fetch;

      const rawBase32Magnet = `magnet:?dn=${encodeURIComponent("Frieren S02E03 Display Name.mkv")}&xt=urn:btih:${BASE32_HASH}&tr=http://tracker.example`;

      const { result, data } = await callTool(env, "download_episodes", {
        magnets: [rawBase32Magnet, "not-a-valid-magnet"],
        targetMode: "anime",
        animeName: "葬送的芙莉莲 第二季",
        season: 2,
      });

      expect(result.isError).toBeFalsy();
      expect(data.ok).toBe(true);
      expect(data.submittedCount).toBe(1);
      expect(data.invalidMagnets).toEqual(["not-a-valid-magnet"]);
      expect(data.hashes).toEqual([EXPECTED_HEX_HASH]);

      const pushedParams = new URLSearchParams(pushedBody);
      expect(pushedParams.get("url[0]")).toBe(`magnet:?xt=urn:btih:${EXPECTED_HEX_HASH}`);
      expect(pushedParams.get("wp_path_id")).toBe("2002");

      // Completed single task found via extracted `dn` fallback and signed playUrl generated
      expect(data.singleTaskInfo.status).toBe("completed");
      expect(data.singleTaskInfo.video.pickcode).toBe("PICKCODE_ABC123");
      expect(data.playUrl).toBeTruthy();

      const playUrl = new URL(data.playUrl);
      expect(playUrl.hostname).toBe(TEST_PLAY_DOMAIN);
      expect(playUrl.pathname).toBe("/play");
      expect(playUrl.searchParams.get("p")).toBe("PICKCODE_ABC123");
      const sign = playUrl.searchParams.get("sign")!;
      expect(await verifyStreamToken("PICKCODE_ABC123", sign, TEST_STREAM_SECRET)).toBe(true);
    });

    it("download_episodes rejects all-invalid magnets with INVALID_MAGNETS", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, { config: makeConfig() });
      const env = createEnv(kv);

      const { result, data } = await callTool(env, "download_episodes", {
        magnets: ["magnet:?xt=urn:btih:tooshort", "https://example.com/file.torrent"],
        targetMode: "magnet",
      });
      expect(result.isError).toBe(true);
      expect(data.error).toBe("INVALID_MAGNETS");
      expect(data.invalidMagnets).toHaveLength(2);
    });

    it("offline_tasks_status maps statuses, filters by statusFilter, and attaches signed playUrl for completed hash", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, { config: makeConfig() });
      const env = createEnv(kv);

      const doneHash = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
      const dlHash = "cccccccccccccccccccccccccccccccccccccccc";
      const failHash = "dddddddddddddddddddddddddddddddddddddddd";

      global.fetch = vi.fn(async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_TASKS)) {
          return jsonHttpResponse({
            state: true,
            count: 3,
            page_count: 1,
            tasks: [
              { info_hash: doneHash, name: "Done Ep 01", status: 2, percentDone: 100, cid: "9000", file_id: "7001" },
              { info_hash: dlHash, name: "Downloading Ep 02", status: 1, percentDone: 45, cid: "9000" },
              { info_hash: failHash, name: "Failed Ep 03", status: -1, percentDone: 0, error_msg: "Timeout" },
            ],
          });
        }
        if (u.startsWith(API_ENDPOINTS.U115_FILES)) {
          const cid = new URL(u).searchParams.get("cid");
          if (cid === "7001") {
            return jsonHttpResponse({
              state: true,
              count: 1,
              data: [{ fid: "vf1", n: "Done Ep 01.mkv", pc: "PC_DONE_01", s: 600_000_000 }],
            });
          }
          return jsonHttpResponse({ state: true, count: 0, data: [] });
        }
        throw new Error(`Unexpected URL: ${u}`);
      }) as unknown as typeof fetch;

      const all = await callTool(env, "offline_tasks_status", { statusFilter: "all" });
      expect(all.data.totalMatched).toBe(3);
      expect(all.data.tasks.map((t: any) => t.status)).toEqual(["completed", "downloading", "failed"]);

      const failedOnly = await callTool(env, "offline_tasks_status", { statusFilter: "failed" });
      expect(failedOnly.data.totalMatched).toBe(1);
      expect(failedOnly.data.tasks[0].errorMsg).toBe("Timeout");

      const byHash = await callTool(env, "offline_tasks_status", { hash: doneHash.toUpperCase() });
      expect(byHash.data.totalMatched).toBe(1);
      expect(byHash.data.taskVideoInfo.status).toBe("completed");
      expect(byHash.data.playUrl).toContain(`https://${TEST_PLAY_DOMAIN}/play?p=PC_DONE_01`);
    });

    it("library_organize refuses root CID '0' and organizes valid season dir while syncing subscription state", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, {
        config: makeConfig(),
        subscriptions: [
          makeSub({
            id: "sub_root",
            officialTitle: "Root Guard Anime",
            animeName: "Root Guard Anime",
            targetCid: "0",
          }),
          makeSub({
            id: "sub_org",
            officialTitle: "整理测试番",
            animeName: "整理测试番",
            season: 1,
            targetCid: "4001",
            downloadedEpisodes: [1],
            pendingOrganize: [
              { episode: 2, hash: "eeee", rawTitle: "ep2", pushedAt: "2026-12-25T00:00:00.000Z", attempts: 0 },
              { episode: 3, hash: "ffff", rawTitle: "ep3", pushedAt: "2026-12-24T00:00:00.000Z", attempts: 2, failed: true },
            ],
          }),
        ],
      });
      const env = createEnv(kv);

      const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        if (u.startsWith(API_ENDPOINTS.U115_FILES_ADD)) {
          // Simulate 115 returning invalid CID "0" for the root-guarded subscription
          return jsonHttpResponse({ state: true, cid: "0" });
        }
        if (u.startsWith(API_ENDPOINTS.U115_FILES_EDIT)) {
          const bodyStr = String(init?.body || "");
          expect(bodyStr).toContain("fid=ep2_fid");
          return jsonHttpResponse({ state: true });
        }
        if (u.startsWith(API_ENDPOINTS.U115_FILES)) {
          const cid = new URL(u).searchParams.get("cid");
          if (cid === "4001") {
            return jsonHttpResponse({
              state: true,
              count: 1,
              data: [
                {
                  fid: "ep2_fid",
                  n: "[LoliHouse] 整理测试番 - 02 [1080p].mkv",
                  s: 700_000_000,
                  pc: "pc_ep2",
                },
              ],
            });
          }
          if (cid === "1000") {
            return jsonHttpResponse({ state: true, count: 0, data: [] });
          }
          throw new Error(`Unexpected listFiles CID: ${cid}`);
        }
        if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_TASKS)) {
          return jsonHttpResponse({ state: true, count: 0, page_count: 1, tasks: [] });
        }
        throw new Error(`Unexpected URL: ${u}`);
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      // 1. Root CID "0" must fail closed and never mutate root
      const rootAttempt = await callTool(env, "library_organize", { subscriptionId: "sub_root" });
      expect(rootAttempt.result.isError).toBe(true);
      expect(getAllCalledUrls(fetchMock).some((u) => u.startsWith(API_ENDPOINTS.U115_FILES_EDIT))).toBe(false);
      expect(getAllCalledUrls(fetchMock).some((u) => u.startsWith(API_ENDPOINTS.U115_FILES_MOVE))).toBe(false);
      expect(getAllCalledUrls(fetchMock).some((u) => u.startsWith(API_ENDPOINTS.U115_FILES_DELETE))).toBe(false);

      // 2. Valid season dir organizes, renames, merges downloadedEpisodes, and keeps only failed pendingOrganize
      const org = await callTool(env, "library_organize", { subscriptionId: "sub_org" });
      expect(org.result.isError).toBeFalsy();
      expect(org.data.renamed).toBe(1);
      expect(org.data.sampleNames).toEqual(["整理测试番 S01E02.mkv"]);
      expect(org.data.downloadedEpisodes).toEqual([1, 2]);

      const listAfter = await callTool(env, "subscription_list");
      const updatedSub = listAfter.data.subscriptions.find((s: any) => s.id === "sub_org");
      expect(updatedSub.downloadedEpisodes).toEqual([1, 2]);
      expect(updatedSub.pendingOrganize).toHaveLength(1);
      expect(updatedSub.pendingOrganize[0].episode).toBe(3);
      expect(updatedSub.pendingOrganize[0].failed).toBe(true);
    });

    it("library_delete_anime enforces dry-run when confirm is omitted/false and deletes only when confirm=true", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, {
        config: makeConfig(),
        subscriptions: [makeSub({ id: "sub_del", targetCid: "6001" })],
      });
      const env = createEnv(kv);

      const taskHash = "1234567890abcdef1234567890abcdef12345678";
      const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_TASKS)) {
          return jsonHttpResponse({
            state: true,
            count: 2,
            page_count: 1,
            tasks: [
              { info_hash: taskHash, name: "[LoliHouse] 葬送的芙莉莲 第二季 - 02.mkv", status: 2 },
              { info_hash: "9999999999999999999999999999999999999999", name: "无关番剧 - 01.mkv", status: 2 },
            ],
          });
        }
        if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_DEL)) {
          return jsonHttpResponse({ state: true });
        }
        if (u.startsWith(API_ENDPOINTS.U115_FILES_DELETE)) {
          return jsonHttpResponse({ state: true });
        }
        throw new Error(`Unexpected URL: ${u}`);
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      // Dry-run with confirm omitted
      const dryOmitted = await callTool(env, "library_delete_anime", {
        subscriptionId: "sub_del",
      });
      expect(dryOmitted.result.isError).toBeFalsy();
      expect(dryOmitted.data.dryRun).toBe(true);
      expect(dryOmitted.data.confirmed).toBe(false);
      expect(dryOmitted.data.preview.matchedSubscriptions).toHaveLength(1);
      expect(dryOmitted.data.preview.matchedOfflineTasksCount).toBe(1);

      // Dry-run with confirm: false
      const dryFalse = await callTool(env, "library_delete_anime", {
        subscriptionId: "sub_del",
        confirm: false,
      });
      expect(dryFalse.data.dryRun).toBe(true);
      expect(dryFalse.data.confirmed).toBe(false);

      // ZERO destructive API calls & subscription untouched
      const urlsAfterDryRun = getAllCalledUrls(fetchMock);
      expect(urlsAfterDryRun.some((u) => u.startsWith(API_ENDPOINTS.U115_FILES_DELETE))).toBe(false);
      expect(urlsAfterDryRun.some((u) => u.startsWith(API_ENDPOINTS.U115_FILES_MOVE))).toBe(false);
      expect(urlsAfterDryRun.some((u) => u.startsWith(API_ENDPOINTS.U115_OFFLINE_DEL))).toBe(false);
      expect((await callTool(env, "subscription_list")).data.total).toBe(1);

      // Confirm: true executes deletion
      const confirmed = await callTool(env, "library_delete_anime", {
        subscriptionId: "sub_del",
        confirm: true,
      });
      expect(confirmed.result.isError).toBeFalsy();
      expect(confirmed.data.confirmed).toBe(true);
      expect(confirmed.data.deletedFolder).toBe(true);
      expect(confirmed.data.deletedTasksCount).toBe(1);
      expect(confirmed.data.removedSubscriptionsCount).toBe(1);

      const urlsAfterConfirm = getAllCalledUrls(fetchMock);
      expect(urlsAfterConfirm.some((u) => u.startsWith(API_ENDPOINTS.U115_OFFLINE_DEL))).toBe(true);
      expect(urlsAfterConfirm.some((u) => u.startsWith(API_ENDPOINTS.U115_FILES_DELETE))).toBe(true);
      expect((await callTool(env, "subscription_list")).data.total).toBe(0);
    });

    it("drive_status_and_auth status/QR login preserves existing UserConfig and never leaks cookie", async () => {
      const { kv, store } = createMockKv();
      await seedKv(kv, {
        config: makeConfig({
          anime_root_cid: "1234",
          anime_root_path: "/MyAnime",
          magnet_root_cid: "5678",
          magnet_root_path: "/MyMagnets",
          worker_domain: "custom.example.com",
          preferred_source: "mikan",
        }),
        subscriptions: [makeSub()],
      });
      const env = createEnv(kv);

      global.fetch = vi.fn(async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u === API_ENDPOINTS.U115_NAV) {
          return jsonHttpResponse({ state: true, data: { user_id: 42, user_name: "OldUser" } });
        }
        if (u === API_ENDPOINTS.U115_QR_TOKEN) {
          return jsonHttpResponse({
            state: 1,
            data: { uid: "qr_uid_1", time: 1700000000, sign: "qr_sign_1" },
          });
        }
        if (u.startsWith(API_ENDPOINTS.U115_QR_STATUS)) {
          return jsonHttpResponse({ state: 1, data: { status: 2, msg: "Confirmed" } });
        }
        if (u === API_ENDPOINTS.U115_QR_LOGIN) {
          return jsonHttpResponse({
            state: 1,
            data: {
              user_name: "NewUser",
              cookie: { UID: "NEW_115_UID", CID: "NEW_115_CID", SEID: "NEW_115_SEID" },
            },
          });
        }
        throw new Error(`Unexpected URL: ${u}`);
      }) as unknown as typeof fetch;

      const statusRes = await callTool(env, "drive_status_and_auth", { action: "status" });
      expect(statusRes.result.isError).toBeFalsy();
      expect(statusRes.data.authenticated).toBe(true);
      expect(statusRes.data.userName).toBe("OldUser");
      expect(statusRes.data.activeSubscriptionsCount).toBe(1);
      expect(statusRes.result.content[0].text).not.toContain(TEST_COOKIE);

      const startQr = await callTool(env, "drive_status_and_auth", { action: "start_qr_login" });
      expect(startQr.data.uid).toBe("qr_uid_1");
      expect(startQr.data.qrImageUrl).toContain("qr_uid_1");

      const pollQr = await callTool(env, "drive_status_and_auth", {
        action: "poll_qr_login",
        uid: "qr_uid_1",
      });
      expect(pollQr.data).toEqual({ status: "authenticated", userName: "NewUser" });
      expect(pollQr.result.content[0].text).not.toContain(TEST_NEW_COOKIE);
      expect(pollQr.result.content[0].text).not.toContain("NEW_115_SEID");

      const saved = JSON.parse(store.get(KV_KEYS.CONFIG)!) as UserConfig;
      expect(saved.cookie).toBe(TEST_NEW_COOKIE);
      expect(saved.user_name).toBe("NewUser");
      expect(saved.anime_root_cid).toBe("1234");
      expect(saved.anime_root_path).toBe("/MyAnime");
      expect(saved.magnet_root_cid).toBe("5678");
      expect(saved.magnet_root_path).toBe("/MyMagnets");
      expect(saved.worker_domain).toBe("custom.example.com");
      expect(saved.preferred_source).toBe("mikan");
      expect(store.has(`${KV_KEYS.LOGIN_SESSION_PREFIX}qr_uid_1`)).toBe(false);
    });

    it("drive_folders supports list, set_anime_root, and set_settings with workerDomain normalization", async () => {
      const { kv, store } = createMockKv();
      await seedKv(kv, { config: makeConfig() });
      const env = createEnv(kv);

      global.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        if (u.startsWith(API_ENDPOINTS.U115_FILES_ADD)) {
          expect(String(init?.body || "")).toContain("cname=NewAnimeRoot");
          return jsonHttpResponse({ state: true, cid: "8800" });
        }
        if (u.startsWith(API_ENDPOINTS.U115_FILES)) {
          const cid = new URL(u).searchParams.get("cid");
          if (cid === "0") {
            return jsonHttpResponse({
              state: true,
              count: 1,
              path: [{ cid: "0", name: "根目录" }],
              data: [{ cid: "1000", n: "Anime" }],
            });
          }
          return jsonHttpResponse({ state: true, count: 0, data: [] });
        }
        throw new Error(`Unexpected URL: ${u}`);
      }) as unknown as typeof fetch;

      const listRes = await callTool(env, "drive_folders", { action: "list", cid: "0" });
      expect(listRes.data.folders).toEqual([{ cid: "1000", name: "Anime" }]);

      const setRootRes = await callTool(env, "drive_folders", {
        action: "set_anime_root",
        path: "/NewAnimeRoot/",
      });
      expect(setRootRes.data.cid).toBe("8800");
      expect(setRootRes.data.path).toBe("/NewAnimeRoot");

      const setSettingsRes = await callTool(env, "drive_folders", {
        action: "set_settings",
        preferredSource: "dmhy",
        workerDomain: "https://media.example.org/watch/",
      });
      expect(setSettingsRes.data.preferredSource).toBe("dmhy");
      expect(setSettingsRes.data.workerDomain).toBe("media.example.org");

      const clearedDomain = await callTool(env, "drive_folders", {
        action: "set_settings",
        workerDomain: "",
      });
      expect(clearedDomain.data.workerDomain).toBeNull();
      expect((JSON.parse(store.get(KV_KEYS.CONFIG)!) as UserConfig).worker_domain).toBeUndefined();
    });
  });

  describe("5. Resources & Prompts", () => {
    it("resources/list returns all 4 URIs, resources/read never leaks secrets, and unknown URI returns -32602", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, {
        config: makeConfig(),
        subscriptions: [makeSub()],
        events: [
          {
            id: "e1",
            type: "organized",
            subscriptionId: "sub_frieren_s2",
            officialTitle: "葬送的芙莉莲 第二季",
            season: 2,
            episodes: [2],
            timestamp: new Date().toISOString(),
          },
        ],
      });
      const env = createEnv(kv, { TG_BOT_TOKEN: TEST_TG_TOKEN });

      const listRes = await rpcCall(env, "resources/list");
      const uris = listRes.json.result.resources.map((r: any) => r.uri);
      expect(uris).toEqual([
        "anime://status",
        "anime://profile",
        "anime://subscriptions",
        "anime://digest/weekly",
      ]);

      for (const uri of uris) {
        const readRes = await rpcCall(env, "resources/read", { uri });
        expect(readRes.json.error).toBeUndefined();
        const item = readRes.json.result.contents[0];
        expect(item.uri).toBe(uri);
        expect(item.mimeType).toBe("application/json");
        for (const secret of [TEST_COOKIE, TEST_MCP_TOKEN, TEST_TG_TOKEN, TEST_STREAM_SECRET]) {
          expect(item.text).not.toContain(secret);
        }
        const parsed = JSON.parse(item.text);
        expect(parsed).toBeTruthy();
      }

      const unknown = await rpcCall(env, "resources/read", { uri: "anime://unknown" });
      expect(unknown.json.error.code).toBe(-32602);
    });

    it("prompts/list returns all 3 prompts, prompts/get renders messages, and unknown prompt returns -32602", async () => {
      const { kv } = createMockKv();
      const env = createEnv(kv);

      const listRes = await rpcCall(env, "prompts/list");
      const names = listRes.json.result.prompts.map((p: any) => p.name);
      expect(names).toEqual([
        "curate_season_anime",
        "weekly_tracking_review",
        "pick_best_release",
      ]);

      const p1 = await rpcCall(env, "prompts/get", {
        name: "curate_season_anime",
        arguments: { mood: "治愈", weekday: "5", min_score: "8.0" },
      });
      expect(p1.json.result.messages[0].role).toBe("user");
      expect(p1.json.result.messages[0].content.text).toContain("治愈");
      expect(p1.json.result.messages[0].content.text).toContain("8.0");

      const p2 = await rpcCall(env, "prompts/get", {
        name: "weekly_tracking_review",
        arguments: { days: "14" },
      });
      expect(p2.json.result.messages[0].content.text).toContain("14 day(s)");

      const p3 = await rpcCall(env, "prompts/get", {
        name: "pick_best_release",
        arguments: { anime_name: "葬送的芙莉莲" },
      });
      expect(p3.json.result.messages[0].content.text).toContain("葬送的芙莉莲");

      const unknown = await rpcCall(env, "prompts/get", { name: "no_such_prompt" });
      expect(unknown.json.error.code).toBe(-32602);
    });
  });

  describe("6. PR #1 Review Regressions (R1-R7, A2, Warm Digest Cache)", () => {
    it("R1: library_delete_anime enforces bound preview plans, exact IDs, no parent fallback, drift detection, and ambiguity rejection", async () => {
      const hashS1 = "1111111111111111111111111111111111111111";
      const hashS2 = "2222222222222222222222222222222222222222";
      const hashS2Extra = "3333333333333333333333333333333333333333";

      // --- Case 1: Unsubscribed S2 missing on drive (only Season 1 + S1 task exist) -> NO parent fallback, ZERO deletes ---
      {
        const { kv } = createMockKv();
        await seedKv(kv, { config: makeConfig(), subscriptions: [] });
        const env = createEnv(kv);

        const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
          const u = String(url);
          if (u === API_ENDPOINTS.BANGUMI_SEARCH) {
            return jsonHttpResponse({ data: [] });
          }
          if (u.startsWith(API_ENDPOINTS.U115_FILES)) {
            const cid = new URL(u).searchParams.get("cid");
            if (cid === "1000") {
              return jsonHttpResponse({ state: true, count: 1, data: [{ cid: "2000", n: "Example" }] });
            }
            if (cid === "2000") {
              return jsonHttpResponse({ state: true, count: 1, data: [{ cid: "2001", n: "Season 1" }] });
            }
            return jsonHttpResponse({ state: true, count: 0, data: [] });
          }
          if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_TASKS)) {
            return jsonHttpResponse({
              state: true,
              count: 1,
              page_count: 1,
              tasks: [{ info_hash: hashS1, name: "[Sub] Example S01E01.mkv", status: 2 }],
            });
          }
          if (u.startsWith(API_ENDPOINTS.U115_FILES_DELETE) || u.startsWith(API_ENDPOINTS.U115_OFFLINE_DEL)) {
            throw new Error(`Destructive endpoint must NOT be called when nothing matches: ${u}`);
          }
          throw new Error(`Unexpected URL: ${u}`);
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const dry = await callTool(env, "library_delete_anime", {
          animeName: "Example",
          season: 2,
          confirm: false,
        });
        expect(dry.result.isError).toBeFalsy();
        expect(dry.data.dryRun).toBe(true);
        expect(dry.data.preview.targetFolderCid).toBeNull();
        expect(dry.data.preview.targetFolderScope).toBe("none");
        expect(dry.data.preview.matchedTaskHashes).toEqual([]);
        expect(dry.data.preview.matchedOfflineTasksCount).toBe(0);
        expect(typeof dry.data.preview.planId).toBe("string");
        expect(dry.data.preview.planId.length).toBeGreaterThan(0);

        const cfm = await callTool(env, "library_delete_anime", {
          animeName: "Example",
          season: 2,
          planId: dry.data.preview.planId,
          confirm: true,
        });
        expect(cfm.result.isError).toBeFalsy();
        expect(cfm.data.confirmed).toBe(true);
        expect(cfm.data.deletedFolder).toBe(false);
        expect(cfm.data.deletedTasksCount).toBe(0);

        const calledUrls = getAllCalledUrls(fetchMock);
        expect(calledUrls.some((u) => u.startsWith(API_ENDPOINTS.U115_FILES_DELETE))).toBe(false);
        expect(calledUrls.some((u) => u.startsWith(API_ENDPOINTS.U115_OFFLINE_DEL))).toBe(false);
      }

      // --- Case 2: Both Season 1 & Season 2 + S1 & S2 tasks -> confirm deletes ONLY fid[0]=2002 and hash[0]=hashS2 ---
      {
        const { kv } = createMockKv();
        await seedKv(kv, { config: makeConfig(), subscriptions: [] });
        const env = createEnv(kv);

        const fileDeleteBodies: string[] = [];
        const offlineDeleteBodies: string[] = [];

        global.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
          const u = String(url);
          if (u === API_ENDPOINTS.BANGUMI_SEARCH) {
            return jsonHttpResponse({ data: [] });
          }
          if (u.startsWith(API_ENDPOINTS.U115_FILES)) {
            const cid = new URL(u).searchParams.get("cid");
            if (cid === "1000") {
              return jsonHttpResponse({ state: true, count: 1, data: [{ cid: "2000", n: "Example" }] });
            }
            if (cid === "2000") {
              return jsonHttpResponse({
                state: true,
                count: 2,
                data: [
                  { cid: "2001", n: "Season 1" },
                  { cid: "2002", n: "Season 2" },
                ],
              });
            }
            return jsonHttpResponse({ state: true, count: 0, data: [] });
          }
          if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_TASKS)) {
            return jsonHttpResponse({
              state: true,
              count: 2,
              page_count: 1,
              tasks: [
                { info_hash: hashS1, name: "[Sub] Example S01E01.mkv", status: 2 },
                { info_hash: hashS2, name: "[Sub] Example S02E01.mkv", status: 2 },
              ],
            });
          }
          if (u.startsWith(API_ENDPOINTS.U115_FILES_DELETE)) {
            fileDeleteBodies.push(String(init?.body || ""));
            return jsonHttpResponse({ state: true });
          }
          if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_DEL)) {
            offlineDeleteBodies.push(String(init?.body || ""));
            return jsonHttpResponse({ state: true });
          }
          throw new Error(`Unexpected URL: ${u}`);
        }) as unknown as typeof fetch;

        const dry = await callTool(env, "library_delete_anime", {
          animeName: "Example",
          season: 2,
          confirm: false,
        });
        expect(dry.result.isError).toBeFalsy();
        expect(dry.data.preview.targetFolderCid).toBe("2002");
        expect(dry.data.preview.targetFolderScope).toBe("season");
        expect(dry.data.preview.matchedTaskHashes).toEqual([hashS2]);

        const mismatchTitle = await callTool(env, "library_delete_anime", {
          animeName: "WrongTitle",
          season: 2,
          planId: dry.data.preview.planId,
          confirm: true,
        });
        expect(mismatchTitle.result.isError).toBe(true);
        expect(mismatchTitle.data.error).toBe("PLAN_MISMATCH");

        const mismatchSeason = await callTool(env, "library_delete_anime", {
          animeName: "Example",
          season: 1,
          planId: dry.data.preview.planId,
          confirm: true,
        });
        expect(mismatchSeason.result.isError).toBe(true);
        expect(mismatchSeason.data.error).toBe("PLAN_MISMATCH");
        expect(fileDeleteBodies).toHaveLength(0);
        expect(offlineDeleteBodies).toHaveLength(0);

        // Confirm with { planId, confirm: true } alone executes the exact bound plan cleanly
        const cfm = await callTool(env, "library_delete_anime", {
          planId: dry.data.preview.planId,
          confirm: true,
        });
        expect(cfm.result.isError).toBeFalsy();
        expect(cfm.data.deletedFolder).toBe(true);
        expect(cfm.data.deletedFolderCid).toBe("2002");
        expect(cfm.data.deletedTaskHashes).toEqual([hashS2]);

        expect(fileDeleteBodies).toHaveLength(1);
        const fileDeleteParams = new URLSearchParams(fileDeleteBodies[0]);
        expect(fileDeleteParams.get("fid[0]")).toBe("2002");
        expect(fileDeleteParams.get("fid[1]")).toBeNull();
        expect(fileDeleteBodies[0]).not.toContain("2000");
        expect(fileDeleteBodies[0]).not.toContain("2001");

        expect(offlineDeleteBodies).toHaveLength(1);
        const offlineDeleteParams = new URLSearchParams(offlineDeleteBodies[0]);
        expect(offlineDeleteParams.get("hash[0]")).toBe(hashS2);
        expect(offlineDeleteParams.get("hash[1]")).toBeNull();
        expect(offlineDeleteBodies[0]).not.toContain(hashS1);
      }

      // --- Case 3 (PLAN_CHANGED), Case 4 (PREVIEW_REQUIRED), Case 5 (AMBIGUOUS_TARGET) ---
      {
        const { kv } = createMockKv();
        await seedKv(kv, { config: makeConfig(), subscriptions: [] });
        const env = createEnv(kv);

        let extraTaskAppeared = false;
        const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
          const u = String(url);
          if (u === API_ENDPOINTS.BANGUMI_SEARCH) {
            return jsonHttpResponse({ data: [] });
          }
          if (u.startsWith(API_ENDPOINTS.U115_FILES)) {
            const cid = new URL(u).searchParams.get("cid");
            if (cid === "1000") {
              return jsonHttpResponse({ state: true, count: 1, data: [{ cid: "2000", n: "Example" }] });
            }
            if (cid === "2000") {
              return jsonHttpResponse({
                state: true,
                count: 2,
                data: [
                  { cid: "2001", n: "Season 1" },
                  { cid: "2002", n: "Season 2" },
                ],
              });
            }
            return jsonHttpResponse({ state: true, count: 0, data: [] });
          }
          if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_TASKS)) {
            const tasks = [{ info_hash: hashS2, name: "[Sub] Example S02E01.mkv", status: 2 }];
            if (extraTaskAppeared) {
              tasks.push({ info_hash: hashS2Extra, name: "[Sub] Example S02E02.mkv", status: 1 });
            }
            return jsonHttpResponse({ state: true, count: tasks.length, page_count: 1, tasks });
          }
          if (u.startsWith(API_ENDPOINTS.U115_FILES_DELETE) || u.startsWith(API_ENDPOINTS.U115_OFFLINE_DEL)) {
            throw new Error(`Destructive call must NOT happen: ${u}`);
          }
          throw new Error(`Unexpected URL: ${u}`);
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        // Case 4: direct confirm=true without prior preview -> PREVIEW_REQUIRED
        const directConfirm = await callTool(env, "library_delete_anime", {
          animeName: "Example",
          season: 2,
          confirm: true,
        });
        expect(directConfirm.result.isError).toBe(true);
        expect(directConfirm.data.error).toBe("PREVIEW_REQUIRED");

        // Case 5: ambiguous multi-season target without season/subscriptionId -> AMBIGUOUS_TARGET
        const ambiguous = await callTool(env, "library_delete_anime", {
          animeName: "Example",
          confirm: false,
        });
        expect(ambiguous.result.isError).toBe(true);
        expect(ambiguous.data.error).toBe("AMBIGUOUS_TARGET");

        // Case 3: preview then state drift before confirm -> PLAN_CHANGED
        const preview = await callTool(env, "library_delete_anime", {
          animeName: "Example",
          season: 2,
          confirm: false,
        });
        expect(preview.result.isError).toBeFalsy();
        extraTaskAppeared = true;

        const drifted = await callTool(env, "library_delete_anime", {
          animeName: "Example",
          season: 2,
          planId: preview.data.preview.planId,
          confirm: true,
        });
        expect(drifted.result.isError).toBe(true);
        expect(drifted.data.error).toBe("PLAN_CHANGED");

        const calledUrls = getAllCalledUrls(fetchMock);
        expect(calledUrls.some((u) => u.startsWith(API_ENDPOINTS.U115_FILES_DELETE))).toBe(false);
        expect(calledUrls.some((u) => u.startsWith(API_ENDPOINTS.U115_OFFLINE_DEL))).toBe(false);
      }
    });

    it("R2: download_episodes never cleans shared targetCid when single-file download lands directly in targetCid", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, {
        config: makeConfig(),
        subscriptions: [makeSub({ id: "sub_single", targetCid: "2002" })],
      });
      const env = createEnv(kv);

      const singleHash = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
      const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_ADD)) {
          return jsonHttpResponse({
            state: true,
            result: [{ state: true, info_hash: singleHash }],
          });
        }
        if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_TASKS)) {
          return jsonHttpResponse({
            state: true,
            count: 1,
            page_count: 1,
            tasks: [
              {
                info_hash: singleHash,
                name: "Example S02E01.mkv",
                status: 2,
                percentDone: 100,
                file_id: "vid_single_1",
              },
            ],
          });
        }
        if (u.startsWith(API_ENDPOINTS.U115_FILES)) {
          const cid = new URL(u).searchParams.get("cid");
          // file_id is a file (not a folder), so listing it yields [] -> falls back to targetCid "2002"
          if (cid === "vid_single_1") {
            return jsonHttpResponse({ state: true, count: 0, data: [] });
          }
          if (cid === "2002") {
            return jsonHttpResponse({
              state: true,
              count: 3,
              data: [
                { fid: "vid_single_1", n: "Example S02E01.mkv", pc: "PC_SINGLE_01", s: 900_000_000 },
                { fid: "nfo_1", n: "S02E01.nfo", pc: "PC_NFO", s: 2048 },
                { fid: "jpg_1", n: "poster.jpg", pc: "PC_JPG", s: 120_000 },
              ],
            });
          }
          return jsonHttpResponse({ state: true, count: 0, data: [] });
        }
        if (u.startsWith(API_ENDPOINTS.U115_FILES_DELETE)) {
          throw new Error("U115_FILES_DELETE must NEVER be called for shared targetCid single-file downloads");
        }
        throw new Error(`Unexpected URL: ${u}`);
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const { result, data } = await callTool(env, "download_episodes", {
        magnets: [`magnet:?xt=urn:btih:${singleHash}&dn=Example%20S02E01.mkv`],
        targetMode: "anime",
        animeName: "葬送的芙莉莲 第二季",
        season: 2,
      });

      expect(result.isError).toBeFalsy();
      expect(data.singleTaskInfo.status).toBe("completed");
      expect(data.singleTaskInfo.taskFolderCid).toBeUndefined();
      expect(data.cleanStats).toBeUndefined();
      expect(data.playUrl).toBeTruthy();

      const playUrl = new URL(data.playUrl);
      expect(playUrl.hostname).toBe(TEST_PLAY_DOMAIN);
      expect(playUrl.pathname).toBe("/play");
      expect(playUrl.searchParams.get("p")).toBe("PC_SINGLE_01");
      expect(
        await verifyStreamToken("PC_SINGLE_01", playUrl.searchParams.get("sign")!, TEST_STREAM_SECRET)
      ).toBe(true);
      expect(getAllCalledUrls(fetchMock).some((u) => u.startsWith(API_ENDPOINTS.U115_FILES_DELETE))).toBe(false);
    });

    it("R3: subscriptionId is authoritative across library_delete_anime, subscription_update, and library_organize", async () => {
      const { kv } = createMockKv();
      const sub1 = makeSub({
        id: "sub_1",
        animeName: "Example",
        officialTitle: "Example",
        season: 1,
        targetCid: "2001",
        targetPath: "/Anime/Example/Season 1",
        status: "active",
      });
      const sub2 = makeSub({
        id: "sub_2",
        animeName: "Example",
        officialTitle: "Example",
        season: 2,
        targetCid: "2002",
        targetPath: "/Anime/Example/Season 2",
        status: "active",
      });
      await seedKv(kv, { config: makeConfig(), subscriptions: [sub1, sub2] });
      const env = createEnv(kv);

      const fileDeleteBodies: string[] = [];
      const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_TASKS)) {
          return jsonHttpResponse({ state: true, count: 0, page_count: 1, tasks: [] });
        }
        if (u.startsWith(API_ENDPOINTS.U115_FILES_DELETE)) {
          fileDeleteBodies.push(String(init?.body || ""));
          return jsonHttpResponse({ state: true });
        }
        throw new Error(`Unexpected URL: ${u}`);
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      // 1. Mismatched animeName or season and stale subscriptionId rejected by library_delete_anime
      const delBadTitle = await callTool(env, "library_delete_anime", {
        subscriptionId: "sub_2",
        animeName: "WrongTitle",
      });
      expect(delBadTitle.result.isError).toBe(true);
      expect(delBadTitle.data.error).toBe("SUBSCRIPTION_MISMATCH");

      const delBadSeason = await callTool(env, "library_delete_anime", {
        subscriptionId: "sub_2",
        season: 1,
      });
      expect(delBadSeason.result.isError).toBe(true);
      expect(delBadSeason.data.error).toBe("SUBSCRIPTION_MISMATCH");

      const delStale = await callTool(env, "library_delete_anime", {
        subscriptionId: "sub_stale",
        animeName: "Example",
      });
      expect(delStale.result.isError).toBe(true);
      expect(delStale.data.error).toBe("NOT_FOUND");

      // 2. subscription_update & library_organize reject stale/mismatched subscriptionId with zero mutations
      const putCallsBefore = (kv.put as ReturnType<typeof vi.fn>).mock.calls.length;
      const fetchCallsBefore = fetchMock.mock.calls.length;

      const updStale = await callTool(env, "subscription_update", {
        subscriptionId: "sub_stale",
        animeName: "Example",
        status: "paused",
      });
      expect(updStale.result.isError).toBe(true);
      expect(updStale.data.error).toBe("NOT_FOUND");

      const updMismatchTitle = await callTool(env, "subscription_update", {
        subscriptionId: "sub_2",
        animeName: "WrongTitle",
        status: "paused",
      });
      expect(updMismatchTitle.result.isError).toBe(true);
      expect(updMismatchTitle.data.error).toBe("SUBSCRIPTION_MISMATCH");

      const updMismatchSeason = await callTool(env, "subscription_update", {
        subscriptionId: "sub_2",
        season: 1,
        status: "paused",
      });
      expect(updMismatchSeason.result.isError).toBe(true);
      expect(updMismatchSeason.data.error).toBe("SUBSCRIPTION_MISMATCH");

      const orgStale = await callTool(env, "library_organize", {
        subscriptionId: "sub_stale",
        animeName: "Example",
      });
      expect(orgStale.result.isError).toBe(true);
      expect(orgStale.data.error).toBe("NOT_FOUND");

      const orgMismatch = await callTool(env, "library_organize", {
        subscriptionId: "sub_2",
        animeName: "WrongTitle",
      });
      expect(orgMismatch.result.isError).toBe(true);
      expect(orgMismatch.data.error).toBe("SUBSCRIPTION_MISMATCH");

      const orgMismatchSeason = await callTool(env, "library_organize", {
        subscriptionId: "sub_2",
        season: 1,
      });
      expect(orgMismatchSeason.result.isError).toBe(true);
      expect(orgMismatchSeason.data.error).toBe("SUBSCRIPTION_MISMATCH");

      const rmStale = await callTool(env, "subscription_remove", {
        subscriptionId: "sub_stale",
        animeName: "Example",
      });
      expect(rmStale.result.isError).toBe(true);
      expect(rmStale.data.error).toBe("NOT_FOUND");

      const rmMismatchTitle = await callTool(env, "subscription_remove", {
        subscriptionId: "sub_2",
        animeName: "WrongTitle",
      });
      expect(rmMismatchTitle.result.isError).toBe(true);
      expect(rmMismatchTitle.data.error).toBe("SUBSCRIPTION_MISMATCH");

      const rmMismatchSeason = await callTool(env, "subscription_remove", {
        subscriptionId: "sub_2",
        season: 1,
      });
      expect(rmMismatchSeason.result.isError).toBe(true);
      expect(rmMismatchSeason.data.error).toBe("SUBSCRIPTION_MISMATCH");

      expect((kv.put as ReturnType<typeof vi.fn>).mock.calls.length).toBe(putCallsBefore);
      expect(fetchMock.mock.calls.length).toBe(fetchCallsBefore);

      // 3. Valid library_delete_anime with subscriptionId="sub_2" previews & deletes ONLY sub_2 (leaving sub_1 intact)
      const dry = await callTool(env, "library_delete_anime", {
        subscriptionId: "sub_2",
        animeName: "Example",
      });
      expect(dry.result.isError).toBeFalsy();
      expect(dry.data.preview.matchedSubscriptionIds).toEqual(["sub_2"]);
      expect(dry.data.preview.targetFolderCid).toBe("2002");

      const cfm = await callTool(env, "library_delete_anime", {
        subscriptionId: "sub_2",
        animeName: "Example",
        planId: dry.data.preview.planId,
        confirm: true,
      });
      expect(cfm.result.isError).toBeFalsy();
      expect(cfm.data.deletedFolderCid).toBe("2002");
      expect(cfm.data.removedSubscriptionIds).toEqual(["sub_2"]);

      expect(fileDeleteBodies).toHaveLength(1);
      expect(new URLSearchParams(fileDeleteBodies[0]).get("fid[0]")).toBe("2002");

      const remaining = await callTool(env, "subscription_list");
      expect(remaining.data.subscriptions.map((s: any) => s.id)).toEqual(["sub_1"]);
      expect(remaining.data.subscriptions[0].status).toBe("active");
    });

    it("R4: library_organize preserves in-progress & failed pendingOrganize items and preserves all on strict rescan failure", async () => {
      const h1 = "1111111111111111111111111111111111111111";
      const h2 = "2222222222222222222222222222222222222222";
      const h3 = "3333333333333333333333333333333333333333";

      const initialPending = [
        { episode: 1, hash: h1, rawTitle: "ep1", pushedAt: "2026-12-25T00:00:00.000Z", attempts: 0 },
        { episode: 2, hash: h2, rawTitle: "ep2", pushedAt: "2026-12-25T01:00:00.000Z", attempts: 0 },
        { episode: 3, hash: h3, rawTitle: "ep3", pushedAt: "2026-12-24T00:00:00.000Z", attempts: 2, failed: true },
      ];

      // --- Part A: Mixed queue -> removes ONLY verified completed+scanned ep 1 ---
      {
        const { kv } = createMockKv();
        await seedKv(kv, {
          config: makeConfig(),
          subscriptions: [
            makeSub({
              id: "sub_r4_ok",
              animeName: "队列测试番",
              officialTitle: "队列测试番",
              season: 1,
              targetCid: "4010",
              targetPath: "/Anime/队列测试番/Season 1",
              downloadedEpisodes: [],
              pendingOrganize: initialPending,
            }),
          ],
        });
        const env = createEnv(kv);

        global.fetch = vi.fn(async (url: RequestInfo | URL) => {
          const u = String(url);
          if (u.startsWith(API_ENDPOINTS.U115_FILES_EDIT)) {
            return jsonHttpResponse({ state: true });
          }
          if (u.startsWith(API_ENDPOINTS.U115_FILES)) {
            const cid = new URL(u).searchParams.get("cid");
            if (cid === "4010") {
              return jsonHttpResponse({
                state: true,
                count: 1,
                data: [{ fid: "f_ep1", n: "[Sub] 队列测试番 - 01 [1080p].mkv", s: 700_000_000, pc: "pc1" }],
              });
            }
            return jsonHttpResponse({ state: true, count: 0, data: [] });
          }
          if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_TASKS)) {
            return jsonHttpResponse({
              state: true,
              count: 2,
              page_count: 1,
              tasks: [
                { info_hash: h1, name: "[Sub] 队列测试番 - 01.mkv", status: 2, percentDone: 100 },
                { info_hash: h2, name: "[Sub] 队列测试番 - 02.mkv", status: 1, percentDone: 10 },
              ],
            });
          }
          throw new Error(`Unexpected URL: ${u}`);
        }) as unknown as typeof fetch;

        const org = await callTool(env, "library_organize", { subscriptionId: "sub_r4_ok" });
        expect(org.result.isError).toBeFalsy();
        expect(org.data.scanSucceeded).toBe(true);
        expect(org.data.downloadedEpisodes).toEqual([1]);
        expect(org.data.pendingOrganizeCount).toBe(2);

        const subsAfter = (await callTool(env, "subscription_list")).data.subscriptions;
        expect(subsAfter[0].pendingOrganize.map((p: any) => p.episode)).toEqual([2, 3]);
        expect(subsAfter[0].pendingOrganize.find((p: any) => p.episode === 3).failed).toBe(true);
      }

      // --- Part B: Strict rescan throws on post-organize scan -> preserves ALL pending items ---
      {
        const { kv } = createMockKv();
        await seedKv(kv, {
          config: makeConfig(),
          subscriptions: [
            makeSub({
              id: "sub_r4_fail",
              animeName: "扫描失败番",
              officialTitle: "扫描失败番",
              season: 1,
              targetCid: "4011",
              targetPath: "/Anime/扫描失败番/Season 1",
              downloadedEpisodes: [],
              pendingOrganize: initialPending,
            }),
          ],
        });
        const env = createEnv(kv);

        let listCallsFor4011 = 0;
        global.fetch = vi.fn(async (url: RequestInfo | URL) => {
          const u = String(url);
          if (u.startsWith(API_ENDPOINTS.U115_FILES_EDIT)) {
            return jsonHttpResponse({ state: true });
          }
          if (u.startsWith(API_ENDPOINTS.U115_FILES)) {
            const cid = new URL(u).searchParams.get("cid");
            if (cid === "4011") {
              listCallsFor4011 += 1;
              // organizeSeasonDir performs 3 strict list calls; the 4th call is scanSeasonEpisodes(..., true)
              if (listCallsFor4011 >= 4) {
                return jsonHttpResponse({ state: false, error: "Temporary 115 API failure" });
              }
              return jsonHttpResponse({
                state: true,
                count: 1,
                data: [{ fid: "f_ep1", n: "[Sub] 扫描失败番 - 01 [1080p].mkv", s: 700_000_000, pc: "pc1" }],
              });
            }
            return jsonHttpResponse({ state: true, count: 0, data: [] });
          }
          if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_TASKS)) {
            return jsonHttpResponse({
              state: true,
              count: 1,
              page_count: 1,
              tasks: [{ info_hash: h1, name: "[Sub] 扫描失败番 - 01.mkv", status: 2, percentDone: 100 }],
            });
          }
          throw new Error(`Unexpected URL: ${u}`);
        }) as unknown as typeof fetch;

        const org = await callTool(env, "library_organize", { subscriptionId: "sub_r4_fail" });
        expect(org.result.isError).toBeFalsy();
        expect(org.data.scanSucceeded).toBe(false);
        expect(org.data.pendingOrganizeCount).toBe(3);

        const subsAfter = (await callTool(env, "subscription_list")).data.subscriptions;
        expect(subsAfter[0].pendingOrganize.map((p: any) => p.episode)).toEqual([1, 2, 3]);
      }
    });

    it("R5: subscription_check and subscription_upsert(checkNow: true) report 115 auth failures cleanly", async () => {
      // 1. subscription_check with missing 115 credentials -> 115_NOT_AUTHENTICATED
      {
        const { kv } = createMockKv();
        const env = createEnv(kv);
        const res = await callTool(env, "subscription_check");
        expect(res.result.isError).toBe(true);
        expect(res.data.error).toBe("115_NOT_AUTHENTICATED");
        expect(res.data.skipped).toBe(true);
      }

      // 2. subscription_check with expired 115 cookie -> 115_AUTH_EXPIRED
      {
        const { kv } = createMockKv();
        await seedKv(kv, {
          config: makeConfig(),
          subscriptions: [makeSub({ id: "sub_expired_chk" })],
        });
        const env = createEnv(kv);

        global.fetch = vi.fn(async (url: RequestInfo | URL) => {
          if (String(url) === API_ENDPOINTS.U115_NAV) {
            return jsonHttpResponse({ state: false });
          }
          throw new Error(`Unexpected URL: ${String(url)}`);
        }) as unknown as typeof fetch;

        const res = await callTool(env, "subscription_check");
        expect(res.result.isError).toBe(true);
        expect(res.data.error).toBe("115_AUTH_EXPIRED");
        expect(res.data.skipped).toBe(true);
      }

      // 3. subscription_upsert(checkNow: true) saves subscription and reports checkError when U115_NAV fails
      {
        const { kv } = createMockKv();
        await seedKv(kv, { config: makeConfig() });
        const env = createEnv(kv);

        global.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
          const u = String(url);
          if (u === API_ENDPOINTS.BANGUMI_SEARCH) {
            return jsonHttpResponse({ data: [] });
          }
          if (u.startsWith(API_ENDPOINTS.U115_FILES_ADD)) {
            const cname = new URLSearchParams(String(init?.body || "")).get("cname");
            return jsonHttpResponse({ state: true, cid: cname === "Season 2" ? "5102" : "5101" });
          }
          if (u.startsWith(API_ENDPOINTS.U115_FILES)) {
            return jsonHttpResponse({ state: true, count: 0, data: [] });
          }
          if (u === API_ENDPOINTS.U115_NAV) {
            return jsonHttpResponse({ state: false });
          }
          throw new Error(`Unexpected URL: ${u}`);
        }) as unknown as typeof fetch;

        const upsert = await callTool(env, "subscription_upsert", {
          animeName: "认证失效测试番",
          season: 2,
          checkNow: true,
        });
        expect(upsert.result.isError).toBeFalsy();
        expect(upsert.data.saved).toBe(true);
        expect(upsert.data.initialCheckRan).toBe(false);
        expect(upsert.data.checkSkipped).toBe(true);
        expect(upsert.data.checkError.error).toBe("115_AUTH_EXPIRED");

        const list = await callTool(env, "subscription_list");
        expect(list.data.total).toBe(1);
        expect(list.data.subscriptions[0].officialTitle).toBe("认证失效测试番");
      }
    });

    it("R6: anime_discover and anime_get_calendar never match conflicting Bangumi subjectIds via title fallback and handle legacy ambiguity", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, {
        subscriptions: [
          makeSub({
            id: "sub_example_s2",
            animeName: "Example",
            officialTitle: "Example",
            season: 2,
            subjectId: 200,
          }),
          makeSub({
            id: "sub_legacy_s1",
            animeName: "LegacyShow",
            officialTitle: "LegacyShow",
            season: 1,
            subjectId: undefined,
          }),
          makeSub({
            id: "sub_ambig_s1",
            animeName: "AmbigShow",
            officialTitle: "AmbigShow",
            season: 1,
            subjectId: undefined,
          }),
          makeSub({
            id: "sub_ambig_s2",
            animeName: "AmbigShow",
            officialTitle: "AmbigShow",
            season: 2,
            subjectId: undefined,
          }),
        ],
      });
      const env = createEnv(kv);

      global.fetch = vi.fn(async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u.startsWith(API_ENDPOINTS.BANGUMI_SEARCH)) {
          return jsonHttpResponse({
            data: [
              {
                id: 300,
                name: "Example",
                name_cn: "Example",
                date: "2027-01-01",
                eps: 12,
                rating: { score: 8.5 },
              },
              {
                id: 401,
                name: "LegacyShow",
                name_cn: "LegacyShow",
                date: "2025-01-01",
                eps: 12,
                rating: { score: 8.0 },
              },
              {
                id: 402,
                name: "LegacyShow 2nd Season",
                name_cn: "LegacyShow",
                date: "2026-01-01",
                eps: 12,
                rating: { score: 8.2 },
              },
            ],
          });
        }
        if (u === `${API_ENDPOINTS.BANGUMI_SUBJECTS}/300/subjects`) {
          return jsonHttpResponse([
            {
              id: 200,
              type: 2,
              relation: "前传",
              name: "Example 2nd Season",
              name_cn: "Example 第二季",
            },
          ]);
        }
        if (u === `${API_ENDPOINTS.BANGUMI_SUBJECTS}/401/subjects`) {
          return jsonHttpResponse([]);
        }
        if (u === API_ENDPOINTS.BANGUMI_CALENDAR) {
          return jsonHttpResponse([
            {
              weekday: { id: 6, cn: "星期六" },
              items: [
                { id: 300, name: "Example", name_cn: "Example", rating: { score: 8.5 } },
                { id: 499, name: "LegacyShow 2nd Season", name_cn: "LegacyShow", rating: { score: 8.2 } },
                { id: 500, name: "AmbigShow", name_cn: "AmbigShow", rating: { score: 7.8 } },
              ],
            },
          ]);
        }
        throw new Error(`Unexpected URL: ${u}`);
      }) as unknown as typeof fetch;

      const disc = await callTool(env, "anime_discover", {
        keyword: "Example",
        evaluateWithProfile: false,
      });
      expect(disc.result.isError).toBeFalsy();

      const exampleS3 = disc.data.items.find((i: any) => i.subjectId === 300);
      expect(exampleS3.season).toBe(3);
      expect(exampleS3.alreadySubscribed).toBe(false);
      expect(exampleS3.subscriptionId).toBeNull();

      // Legacy subscription without subjectId matches same season (S1) but NOT S2
      const legacyS1 = disc.data.items.find((i: any) => i.subjectId === 401);
      expect(legacyS1.alreadySubscribed).toBe(true);
      expect(legacyS1.subscriptionId).toBe("sub_legacy_s1");

      const legacyS2 = disc.data.items.find((i: any) => i.subjectId === 402);
      expect(legacyS2.season).toBe(2);
      expect(legacyS2.alreadySubscribed).toBe(false);
      expect(legacyS2.subscriptionId).toBeNull();

      // Calendar: conflicting subjectId 300, item.name-only S2 marker 499, and ambiguous legacy multi-season AmbigShow all return alreadySubscribed: false
      const cal = await callTool(env, "anime_get_calendar", {
        weekday: 6,
        evaluateWithProfile: false,
      });
      expect(cal.result.isError).toBeFalsy();
      const calItems = cal.data.days[0].items;
      expect(calItems.find((i: any) => i.subjectId === 300).alreadySubscribed).toBe(false);
      expect(calItems.find((i: any) => i.subjectId === 499).alreadySubscribed).toBe(false);
      expect(calItems.find((i: any) => i.subjectId === 499).subscriptionId).toBeNull();
      expect(calItems.find((i: any) => i.subjectId === 500).alreadySubscribed).toBe(false);
      expect(calItems.find((i: any) => i.subjectId === 500).subscriptionId).toBeNull();
    });

    it("R7: subscription_upsert and download_episodes use canonical 'Season N' folder names (never 'Season 02')", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, { config: makeConfig(), subscriptions: [] });
      const env = createEnv(kv);

      const createdCnames: string[] = [];
      const validHash = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";

      global.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        if (u === API_ENDPOINTS.BANGUMI_SEARCH) {
          return jsonHttpResponse({ data: [] });
        }
        if (u.startsWith(API_ENDPOINTS.U115_FILES_ADD)) {
          const cname = new URLSearchParams(String(init?.body || "")).get("cname") || "";
          createdCnames.push(cname);
          return jsonHttpResponse({
            state: true,
            cid: cname === "Season 2" ? `cid_s2_${createdCnames.length}` : `cid_root_${createdCnames.length}`,
          });
        }
        if (u.startsWith(API_ENDPOINTS.U115_FILES)) {
          return jsonHttpResponse({ state: true, count: 0, data: [] });
        }
        if (u.startsWith(API_ENDPOINTS.U115_OFFLINE_ADD)) {
          return jsonHttpResponse({
            state: true,
            result: [{ state: true, info_hash: validHash }],
          });
        }
        throw new Error(`Unexpected URL: ${u}`);
      }) as unknown as typeof fetch;

      const upsert = await callTool(env, "subscription_upsert", {
        animeName: "规范路径测试A",
        season: 2,
      });
      expect(upsert.result.isError).toBeFalsy();
      expect(upsert.data.subscription.targetPath).toBe("/Anime/规范路径测试A/Season 2");
      expect(upsert.data.subscription.targetPath).not.toContain("Season 02");

      const persistedSub = (await callTool(env, "subscription_list")).data.subscriptions[0];
      expect(persistedSub.targetPath).toBe("/Anime/规范路径测试A/Season 2");

      const dl = await callTool(env, "download_episodes", {
        magnets: [`magnet:?xt=urn:btih:${validHash}`],
        targetMode: "anime",
        animeName: "规范路径测试B",
        season: 2,
        checkCompletion: false,
      });
      expect(dl.result.isError).toBeFalsy();
      expect(dl.data.targetPath).toBe("/Anime/规范路径测试B/Season 2");
      expect(dl.data.targetPath).not.toContain("Season 02");

      const seasonCnames = createdCnames.filter((c) => c.toLowerCase().startsWith("season"));
      expect(seasonCnames).toEqual(["Season 2", "Season 2"]);
      expect(createdCnames).not.toContain("Season 02");
    });

    it("A2: pre-dispatch JSON Schema validation rejects invalid tool arguments with INVALID_ARGUMENT and ZERO KV/fetch side effects", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, { config: makeConfig() });
      (kv.put as ReturnType<typeof vi.fn>).mockClear();
      (kv.delete as ReturnType<typeof vi.fn>).mockClear();
      const env = createEnv(kv);

      const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
        throw new Error(`No fetch should be executed on schema validation failure: ${String(url)}`);
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const invalidCalls: Array<{ name: string; args: Record<string, unknown> }> = [
        { name: "subscription_upsert", args: { animeName: "X", preferredQuality: "8K" } },
        { name: "profile_update", args: { unknownKey: 123 } },
        { name: "anime_get_calendar", args: { weekday: 9 } },
        { name: "download_episodes", args: { magnets: [] } },
      ];

      for (const c of invalidCalls) {
        const res = await callTool(env, c.name, c.args);
        expect(res.result.isError).toBe(true);
        expect(res.data.error).toBe("INVALID_ARGUMENT");
        expect(Array.isArray(res.data.details)).toBe(true);
        expect(res.data.details.length).toBeGreaterThan(0);
      }

      expect(kv.put).not.toHaveBeenCalled();
      expect(kv.delete).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("Warm KV cache hit on anime://digest/weekly computes airedEpisodes/missingEpisodes with ZERO outbound fetch calls", async () => {
      const { kv } = createMockKv();
      await seedKv(kv, {
        config: makeConfig(),
        subscriptions: [
          makeSub({
            id: "sub_warm",
            subjectId: 5001,
            downloadedEpisodes: [1],
          }),
          makeSub({
            id: "sub_cold_uncached",
            animeName: "未缓存新番",
            officialTitle: "未缓存新番",
            subjectId: 9999,
            downloadedEpisodes: [1],
          }),
        ],
      });
      await kv.put(
        `${KV_KEYS.BGM_EPISODES_PREFIX}5001`,
        JSON.stringify([
          { id: 1, type: 0, sort: 1, ep: 1, name: "Ep1", nameCn: "第1话", airdate: "2020-01-01" },
          { id: 2, type: 0, sort: 2, ep: 2, name: "Ep2", nameCn: "第2话", airdate: "2020-01-08" },
          { id: 3, type: 0, sort: 3, ep: 3, name: "Ep3", nameCn: "第3话", airdate: "2020-01-15" },
          { id: 4, type: 0, sort: 4, ep: 4, name: "Ep4", nameCn: "第4话", airdate: "2099-01-22" },
        ])
      );
      const env = createEnv(kv);

      const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
        throw new Error(`anime://digest/weekly must NEVER make outbound fetch calls: ${String(url)}`);
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const readRes = await rpcCall(env, "resources/read", { uri: "anime://digest/weekly" });
      expect(readRes.json.error).toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();

      const payload = JSON.parse(readRes.json.result.contents[0].text);
      const warmDiag = payload.diagnostics.find((d: any) => d.subscription.id === "sub_warm");
      expect(warmDiag.airedEpisodes).toEqual([1, 2, 3]);
      expect(warmDiag.missingEpisodes).toEqual([2, 3]);
      expect(warmDiag.nextEpisode.ep).toBe(4);
      expect(payload.summary.missingShows).toBe(1);
    });
  });
});

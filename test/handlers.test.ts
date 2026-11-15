import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
    AnimeRelease,
    AnimeReleaseGroupCluster,
    Env,
    TelegramCallbackQuery,
    TelegramMessage,
    UserConfig,
} from "../src/types";
import type { SearchSessionData } from "../src/types/cluster";
import { StorageService } from "../src/services/storage";
import { SubscriptionService } from "../src/services/subscription";
import { SearchSessionService } from "../src/services/searchSession";
import { U115Client } from "../src/services/u115";
import { MikanProvider } from "../src/services/providers/mikan";
import { DMHYProvider } from "../src/services/dmhy";
import { BangumiService } from "../src/services/bangumi";
import { verifyStreamToken } from "../src/utils/security";
import {
    extractRawMagnetLinks,
    handleMessage,
    parseAnimeAndSubgroupInput,
    parseOrganizeInput,
} from "../src/handlers/message";
import { handleCallback } from "../src/handlers/callback";
import {
    renderClusterSelectionCard,
    renderEpisodePicker,
} from "../src/handlers/card";
import {
    buildPlayerButtonsForVideo,
    getUtf8ByteLength,
} from "../src/handlers/magnetShared";
import { pollMagnetTaskUntilComplete } from "../src/handlers/messages/magnet";

interface RecordedTgCall {
    method: string;
    body: any;
}

class MockKVNamespace {
    private store = new Map<string, string>();

    async get(key: string, options?: any): Promise<any> {
        const val = this.store.get(key);
        if (val === undefined) return null;
        if (options === "json" || (typeof options === "object" && options?.type === "json")) {
            return JSON.parse(val);
        }
        return val;
    }

    async put(key: string, value: string): Promise<void> {
        this.store.set(key, String(value));
    }

    async delete(key: string): Promise<void> {
        this.store.delete(key);
    }

    async list(options?: { prefix?: string }): Promise<{
        keys: Array<{ name: string }>;
        list_complete: boolean;
        cursor: string;
    }> {
        const prefix = options?.prefix || "";
        const keys = Array.from(this.store.keys())
            .filter((k) => k.startsWith(prefix))
            .map((name) => ({ name }));
        return { keys, list_complete: true, cursor: "" };
    }
}

function createEnv(overrides: Partial<Env> = {}): Env {
    return {
        CONFIG_KV: new MockKVNamespace() as unknown as KVNamespace,
        TG_BOT_TOKEN: "test-bot-token",
        TG_ADMIN_ID: "12345678",
        TG_WEBHOOK_SECRET: "test-webhook-secret",
        STREAM_SECRET: "test-stream-secret",
        ...overrides,
    };
}

function createCtx(): { ctx: ExecutionContext; waitUntilPromises: Promise<any>[] } {
    const waitUntilPromises: Promise<any>[] = [];
    const ctx: ExecutionContext = {
        waitUntil: vi.fn((promise: Promise<any>) => {
            waitUntilPromises.push(promise);
        }),
        passThroughOnException: vi.fn(),
        props: {},
    } as unknown as ExecutionContext;
    return { ctx, waitUntilPromises };
}

function makeMessage(
    text: string,
    userId = "12345678",
    chatId = "12345678",
): TelegramMessage {
    return {
        message_id: 42,
        from: { id: Number(userId), is_bot: false, first_name: "Admin" },
        chat: { id: Number(chatId), type: "private" },
        text,
        date: 1700000000,
    };
}

function makeCallback(
    data: string,
    userId = "12345678",
    chatId = "12345678",
    messageId = 99,
): TelegramCallbackQuery {
    return {
        id: "cb-query-1",
        from: { id: Number(userId), is_bot: false, first_name: "Admin" },
        data,
        message: {
            message_id: messageId,
            chat: { id: Number(chatId), type: "private" },
            text: "card",
            date: 1700000000,
        },
    };
}

function collectCallbacks(keyboard?: Array<Array<{ callback_data?: string }>>): string[] {
    if (!keyboard) return [];
    const out: string[] = [];
    for (const row of keyboard) {
        for (const btn of row) {
            if (btn.callback_data !== undefined) {
                out.push(btn.callback_data);
            }
        }
    }
    return out;
}

function makeRelease(overrides: Partial<AnimeRelease> = {}): AnimeRelease {
    return {
        rawTitle: "[SubGroup] Anime - 01 [1080p][CHS]",
        magnet: "magnet:?xt=urn:btih:1111111111111111111111111111111111111111",
        group: "SubGroup",
        episodes: [1],
        isBatch: false,
        quality: "1080p",
        lang: "简日双语",
        size: 500_000_000,
        sizeFormatted: "500 MB",
        pubDate: "2026-01-01",
        source: "mikan",
        ...overrides,
    };
}

describe("Handlers Wave 2 Security, UI & Refactor Tests", () => {
    let tgCalls: RecordedTgCall[] = [];
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        tgCalls = [];
        globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
            if (url.startsWith("https://api.telegram.org/bot")) {
                const method = url.split("/").pop() || "";
                const body = init?.body ? JSON.parse(String(init.body)) : {};
                tgCalls.push({ method, body });
                if (method === "getWebhookInfo") {
                    return new Response(
                        JSON.stringify({ ok: true, result: { url: "https://worker.example.org/webhook" } }),
                        { status: 200, headers: { "Content-Type": "application/json" } },
                    );
                }
                return new Response(
                    JSON.stringify({ ok: true, result: { message_id: 500 + tgCalls.length } }),
                    { status: 200, headers: { "Content-Type": "application/json" } },
                );
            }
            throw new Error(`Unexpected external fetch in unit test: ${url}`);
        }) as typeof fetch;
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
        globalThis.fetch = originalFetch;
    });

    describe("1. Fail-closed TG_ADMIN_ID ACL", () => {
        it("rejects message commands when TG_ADMIN_ID is missing, blank, placeholder, or mismatched", async () => {
            const badAdminValues: Array<string | undefined> = [
                undefined,
                "",
                "   ",
                "YOUR_TELEGRAM_USER_ID",
            ];

            for (const adminId of badAdminValues) {
                tgCalls = [];
                const env = createEnv({ TG_ADMIN_ID: adminId as any });
                await handleMessage(makeMessage("/status", "12345678"), env, "bot.example.com");

                expect(tgCalls.some((c) => c.method === "sendMessage" && String(c.body.text).includes("私有专用"))).toBe(true);
                expect(tgCalls.some((c) => String(c.body.text).includes("115 状态正常"))).toBe(false);
            }

            tgCalls = [];
            const validEnv = createEnv({ TG_ADMIN_ID: "12345678" });
            await handleMessage(makeMessage("/status", "99999999"), validEnv, "bot.example.com");
            expect(tgCalls.length).toBe(1);
            expect(String(tgCalls[0].body.text)).toContain("私有专用");
            expect(String(tgCalls[0].body.text)).not.toContain("115 状态正常");
        });

        it("rejects callback queries fail-closed with answerCallbackQuery alert", async () => {
            const badAdminValues: Array<string | undefined> = [
                undefined,
                "",
                "   ",
                "YOUR_TELEGRAM_USER_ID",
            ];

            for (const adminId of badAdminValues) {
                tgCalls = [];
                const env = createEnv({ TG_ADMIN_ID: adminId as any });
                await handleCallback(makeCallback("list_subs", "12345678"), env, "bot.example.com");

                const answer = tgCalls.find((c) => c.method === "answerCallbackQuery");
                expect(answer).toBeDefined();
                expect(answer?.body.show_alert).toBe(true);
                expect(tgCalls.some((c) => c.method === "editMessageText" || c.method === "sendMessage")).toBe(false);
            }

            tgCalls = [];
            const validEnv = createEnv({ TG_ADMIN_ID: "12345678" });
            await handleCallback(makeCallback("menu_source", "99999999"), validEnv, "bot.example.com");
            const answer = tgCalls.find((c) => c.method === "answerCallbackQuery");
            expect(answer).toBeDefined();
            expect(answer?.body.show_alert).toBe(true);
            expect(String(answer?.body.text)).toContain("无权");
            expect(tgCalls.some((c) => c.method === "editMessageText" || c.method === "sendMessage")).toBe(false);
        });
    });

    describe("2. Command Parsing, BotUsername Stripping, Boundaries & Multi-word Titles", () => {
        it("parses multi-word anime titles, season markers, quotes, and pipe separators accurately", () => {
            expect(parseAnimeAndSubgroupInput("SPY x FAMILY")).toEqual({
                animeName: "SPY x FAMILY",
                subgroup: "",
            });
            expect(parseAnimeAndSubgroupInput("葬送的芙莉莲 第二季")).toEqual({
                animeName: "葬送的芙莉莲 第二季",
                subgroup: "",
            });
            expect(parseAnimeAndSubgroupInput("Re Zero")).toEqual({
                animeName: "Re Zero",
                subgroup: "",
            });
            expect(parseAnimeAndSubgroupInput("Overlord S2")).toEqual({
                animeName: "Overlord S2",
                subgroup: "",
            });
            expect(parseAnimeAndSubgroupInput("Overlord Season 2")).toEqual({
                animeName: "Overlord Season 2",
                subgroup: "",
            });
            expect(parseAnimeAndSubgroupInput('"SPY x FAMILY" 喵萌奶茶屋')).toEqual({
                animeName: "SPY x FAMILY",
                subgroup: "喵萌奶茶屋",
            });
            expect(parseAnimeAndSubgroupInput("「葬送的芙莉莲 第二季」 ANi")).toEqual({
                animeName: "葬送的芙莉莲 第二季",
                subgroup: "ANi",
            });
            expect(parseAnimeAndSubgroupInput("Re Zero | LoliHouse")).toEqual({
                animeName: "Re Zero",
                subgroup: "LoliHouse",
            });
            expect(parseOrganizeInput("SPY x FAMILY 第二季")).toEqual({
                name: "SPY x FAMILY 第二季",
                season: 2,
            });
            expect(parseOrganizeInput("SPY x FAMILY 2")).toEqual({
                name: "SPY x FAMILY",
                season: 2,
            });
        });

        it("strips @BotUsername, differentiates /sub vs /subs, prevents startsWith collisions, and shows usage on empty args", async () => {
            const env = createEnv();
            const storage = new StorageService(env.CONFIG_KV);
            await storage.saveUserConfig({
                cookie: "UID=ok",
                updated_at: new Date().toISOString(),
            });
            vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue({ user_name: "Tester" });

            // /status@MyAnimeBot
            await handleMessage(makeMessage("/status@MyAnimeBot"), env, "bot.example.com");
            expect(tgCalls.some((c) => c.method === "sendMessage" && String(c.body.text).includes("115 状态正常"))).toBe(true);

            // /deleteall should NOT trigger /delete
            tgCalls = [];
            const deleteSpy = vi.spyOn(U115Client.prototype, "deleteAnimeAndTasks");
            await handleMessage(makeMessage("/deleteall"), env, "bot.example.com");
            expect(deleteSpy).not.toHaveBeenCalled();
            expect(tgCalls.length).toBe(1);
            expect(String(tgCalls[0].body.text)).toContain("未知指令");

            // /sub without args -> usage hint (NOT opening subs list)
            tgCalls = [];
            await handleMessage(makeMessage("/sub"), env, "bot.example.com");
            expect(tgCalls.length).toBe(1);
            expect(String(tgCalls[0].body.text)).toContain("请输入");
            expect(String(tgCalls[0].body.text)).toContain("/subs");

            // /subs & /sublist -> opens subscription list
            tgCalls = [];
            await handleMessage(makeMessage("/subs@MyAnimeBot"), env, "bot.example.com");
            expect(tgCalls.length).toBe(1);
            expect(String(tgCalls[0].body.text)).toContain("当前暂无追更订阅");

            tgCalls = [];
            await handleMessage(makeMessage("/sublist@MyAnimeBot"), env, "bot.example.com");
            expect(tgCalls.length).toBe(1);
            expect(String(tgCalls[0].body.text)).toContain("当前暂无追更订阅");

            // Empty /dl, /unsub, /organize, /delete, /search -> show helpful usage messages
            for (const cmd of ["/dl", "/unsub", "/organize", "/delete", "/search"]) {
                tgCalls = [];
                await handleMessage(makeMessage(cmd), env, "bot.example.com");
                expect(tgCalls.length).toBe(1);
                expect(String(tgCalls[0].body.text)).toContain("请输入");
            }

            // /dl@MyBot SPY x FAMILY passes full multi-word query instead of slicing off "FAMILY"
            tgCalls = [];
            const mikanSpy = vi.spyOn(MikanProvider.prototype, "search").mockResolvedValue([]);
            const dmhySpy = vi.spyOn(DMHYProvider.prototype, "search").mockResolvedValue([]);
            vi.spyOn(BangumiService, "matchAnime").mockResolvedValue(null);
            await handleMessage(makeMessage("/dl@MyBot SPY x FAMILY"), env, "bot.example.com");
            expect(mikanSpy).toHaveBeenCalledWith("SPY x FAMILY", "");
            expect(dmhySpy).toHaveBeenCalledWith("SPY x FAMILY", "");
        });

        it("passes TG_WEBHOOK_SECRET and uses detectedHost in /setwebhook without hardcoded domains", async () => {
            const env = createEnv({ TG_WEBHOOK_SECRET: "super-secret-token" });
            await handleMessage(makeMessage("/setwebhook"), env, "worker.example.org");

            const setHookCall = tgCalls.find((c) => c.method === "setWebhook");
            expect(setHookCall).toBeDefined();
            expect(setHookCall?.body.url).toBe("https://worker.example.org/webhook");
            expect(setHookCall?.body.secret_token).toBe("super-secret-token");
            const webhookMsg = tgCalls.find((c) => c.method === "sendMessage");
            expect(String(webhookMsg?.body.text)).toContain("worker.example.org");
        });
    });

    describe("3. /status Domain Handling & Callback Routes (list_subs, menu_source)", () => {
        it("renders /status with detectedHost, config.worker_domain, getPlayDomain, and valid callback buttons", async () => {
            const env = createEnv({ WORKER_DOMAIN: "play.example.org" });
            const storage = new StorageService(env.CONFIG_KV);
            await storage.saveUserConfig({
                cookie: "UID=abc",
                user_name: "Tester",
                anime_root_cid: "100",
                anime_root_path: "/动漫",
                magnet_root_cid: "200",
                magnet_root_path: "/磁力",
                preferred_source: "mikan",
                worker_domain: "worker.example.org",
                updated_at: new Date().toISOString(),
            });
            vi.spyOn(U115Client.prototype, "getUserInfo").mockResolvedValue({ user_name: "Tester" });

            await handleMessage(makeMessage("/status"), env, "detected.example.org");

            const msg = tgCalls.find((c) => c.method === "sendMessage");
            expect(msg).toBeDefined();
            expect(msg?.body.parse_mode).toBe("HTML");
            expect(String(msg?.body.text)).toContain("detected.example.org");
            expect(String(msg?.body.text)).toContain("worker.example.org");
            expect(String(msg?.body.text)).toContain("play.example.org");

            const callbacks = collectCallbacks(msg?.body.reply_markup?.inline_keyboard);
            expect(callbacks).toContain("list_subs");
            expect(callbacks).toContain("menu_source");

            // Route list_subs
            tgCalls = [];
            const subSvc = new SubscriptionService(env.CONFIG_KV);
            await subSvc.addSubscription({
                animeName: "Test <Anime> & Co",
                officialTitle: "Test <Anime> & Co",
                subgroup: "Sub_Group",
                season: 1,
                targetCid: "100",
                targetPath: "/动漫/Test",
                downloadedEpisodes: [1, 2, 3],
                source: "mikan",
                status: "active",
            });
            await handleCallback(makeCallback("list_subs"), env, "detected.example.org");
            const subMsg = tgCalls.find((c) => c.method === "sendMessage");
            expect(subMsg).toBeDefined();
            expect(subMsg?.body.parse_mode).toBe("HTML");
            expect(String(subMsg?.body.text)).toContain("Test &lt;Anime&gt; &amp; Co");

            // Route menu_source
            tgCalls = [];
            await handleCallback(makeCallback("menu_source"), env, "detected.example.org");
            const srcMsg = tgCalls.find((c) => c.method === "sendMessage");
            expect(srcMsg).toBeDefined();
            expect(srcMsg?.body.parse_mode).toBe("HTML");
            const srcCallbacks = collectCallbacks(srcMsg?.body.reply_markup?.inline_keyboard);
            expect(srcCallbacks).toContain("set_source:auto");
            expect(srcCallbacks).toContain("set_source:mikan");
            expect(srcCallbacks).toContain("set_source:dmhy");
        });
    });

    describe("4. QR Login Preserves UserConfig & Fixes KV Wording", () => {
        it("preserves all existing UserConfig fields after QR login and says 凭证已保存至 Cloudflare KV", async () => {
            const env = createEnv();
            const storage = new StorageService(env.CONFIG_KV);
            const existing: UserConfig = {
                cookie: "OLD_COOKIE",
                user_name: "OldUser",
                anime_root_cid: "11111",
                anime_root_path: "/Anime",
                magnet_root_cid: "22222",
                magnet_root_path: "/Magnet",
                preferred_source: "dmhy",
                worker_domain: "custom.worker.dev",
                updated_at: "2026-01-01T00:00:00.000Z",
            };
            await storage.saveUserConfig(existing);
            await storage.saveLoginSession({
                uid: "qr-uid-1",
                time: 1700000000,
                sign: "qr-sign-1",
                created_at: Date.now(),
            });

            vi.spyOn(U115Client, "getQrStatus").mockResolvedValue({ status: 2 });
            vi.spyOn(U115Client, "loginWithQr").mockResolvedValue({
                cookie: "UID=NEW_COOKIE; CID=NEW",
                user_name: "NewUser",
            });

            await handleCallback(makeCallback("check_login:qr-uid-1"), env, "bot.example.com");

            const updated = await storage.getUserConfig();
            expect(updated).not.toBeNull();
            expect(updated?.cookie).toBe("UID=NEW_COOKIE; CID=NEW");
            expect(updated?.user_name).toBe("NewUser");
            expect(updated?.anime_root_cid).toBe("11111");
            expect(updated?.anime_root_path).toBe("/Anime");
            expect(updated?.magnet_root_cid).toBe("22222");
            expect(updated?.magnet_root_path).toBe("/Magnet");
            expect(updated?.preferred_source).toBe("dmhy");
            expect(updated?.worker_domain).toBe("custom.worker.dev");

            const sendCall = tgCalls.find((c) => c.method === "sendMessage");
            expect(sendCall).toBeDefined();
            expect(String(sendCall?.body.text)).toContain("凭证已保存至 Cloudflare KV");
            expect(String(sendCall?.body.text)).not.toContain("安全加密保存");
        });
    });

    describe("5. Raw Magnet Extraction, Pending Names, STREAM_SECRET, Error Branches & Bounded Polling", () => {
        it("extracts magnets in any parameter order (dn before xt) and Base32 hashes", () => {
            const hex = "0123456789abcdef0123456789abcdef01234567";
            const b32 = "AEBAGBAFAYDQQCIKBMGA2DQPCAIREEYU";
            const text = [
                `First: magnet:?dn=Frieren%20Ep01&xt=urn:btih:${hex}&tr=http://tracker.example.com`,
                `Second: magnet:?xt=urn:btih:${b32}&dn=Dungeon`,
            ].join("\n");

            const rawLinks = extractRawMagnetLinks(text);
            expect(rawLinks).toHaveLength(2);
            expect(rawLinks[0]).toContain("dn=Frieren%20Ep01");
            expect(rawLinks[0]).toContain(`xt=urn:btih:${hex}`);
            expect(rawLinks[1]).toContain(`xt=urn:btih:${b32}`);
        });

        it("rejects invalid magnet hashes cleanly without calling 115 offline API", async () => {
            const env = createEnv();
            const storage = new StorageService(env.CONFIG_KV);
            await storage.saveUserConfig({
                cookie: "UID=ok",
                magnet_root_cid: "555",
                magnet_root_path: "/磁力下载",
                updated_at: new Date().toISOString(),
            });

            const pushSpy = vi.spyOn(U115Client.prototype, "addOfflineTasks");
            await handleMessage(
                makeMessage("magnet:?dn=BadHash&xt=urn:btih:tooshort123"),
                env,
                "bot.example.com",
            );

            expect(pushSpy).not.toHaveBeenCalled();
            const errMsg = tgCalls.find((c) => c.method === "sendMessage" && String(c.body.text).includes("未能识别到有效"));
            expect(errMsg).toBeDefined();
        });

        it("saves magnet dn before cleanMagnet during first-time setup and handles set_mag_quick errors + success without duplicate clean", async () => {
            const env = createEnv();
            const storage = new StorageService(env.CONFIG_KV);
            await storage.saveUserConfig({
                cookie: "UID=ok",
                updated_at: new Date().toISOString(),
            });
            vi.spyOn(U115Client.prototype, "listSubFolders").mockResolvedValue({
                folders: [],
                currentPath: "/",
                parentCid: "0",
            });

            const hex = "0123456789abcdef0123456789abcdef01234567";
            await handleMessage(
                makeMessage(`magnet:?dn=Frieren%20S01E01%20%5B1080p%5D&xt=urn:btih:${hex}`),
                env,
                "bot.example.com",
            );

            const pending = await storage.getPendingMagnetsDetailed("12345678");
            expect(pending).not.toBeNull();
            expect(pending?.magnets).toEqual([`magnet:?xt=urn:btih:${hex}`]);
            expect(pending?.names).toEqual(["Frieren S01E01 [1080p]"]);

            // First test set_mag_quick error handling when ensureDirectDownloadDir fails
            tgCalls = [];
            vi.spyOn(U115Client.prototype, "ensureDirectDownloadDir").mockRejectedValueOnce(
                new Error("115 Cookie expired"),
            );
            await handleCallback(makeCallback("set_mag_quick"), env, "bot.example.com");
            const failEdit = tgCalls.find((c) => c.method === "editMessageText");
            expect(failEdit).toBeDefined();
            expect(String(failEdit?.body.text)).toContain("115 Cookie expired");

            // Pending magnets should still exist for retry -> now succeed via select_mag_dir:777
            tgCalls = [];
            const cleanSpy = vi.spyOn(U115Client.prototype, "cleanJunkAndEmptyFolders").mockResolvedValue({
                deletedJunkCount: 1,
                deletedEmptyDirsCount: 0,
                preservedVideosCount: 1,
                preservedSubsCount: 0,
            });
            vi.spyOn(U115Client.prototype, "addOfflineTasks").mockResolvedValue({
                state: true,
                result: [{ state: true, info_hash: hex }],
            });

            const { ctx, waitUntilPromises } = createCtx();
            vi.spyOn(U115Client.prototype, "findTaskVideoFile").mockResolvedValue({
                status: "completed",
                percentDone: 100,
                taskFolderCid: "9001",
                video: {
                    fid: "5001",
                    name: "Frieren S01E01.mkv",
                    pickcode: "pc123",
                    size: 1024 * 1024 * 500,
                },
            });

            await handleCallback(makeCallback("select_mag_dir:777"), env, "bot.example.com", ctx);
            await Promise.all(waitUntilPromises);

            // Cleaned once (at most) inside executeMagnetOfflinePush — NOT duplicated in callbacks/browser.ts
            expect(cleanSpy).toHaveBeenCalledTimes(1);
            const pushedText = tgCalls
                .filter((c) => c.method === "editMessageText")
                .map((c) => String(c.body.text))
                .join("\n");
            expect(pushedText).toContain("Frieren S01E01.mkv");
        });

        it("signs player links with STREAM_SECRET || TG_BOT_TOKEN and uses real UserConfig.worker_domain", async () => {
            const env = createEnv({
                STREAM_SECRET: "dedicated-stream-secret",
                TG_BOT_TOKEN: "different-bot-token",
            });
            const config: UserConfig = {
                cookie: "UID=ok",
                worker_domain: "media.example.org",
                updated_at: new Date().toISOString(),
            };

            const res = await buildPlayerButtonsForVideo(
                { pickcode: "pick999", name: "Episode_01.mkv" },
                env,
                config,
                "fallback.example.org",
            );

            expect(res.playBase).toBeDefined();
            const parsedUrl = new URL(res.playBase!);
            expect(parsedUrl.origin).toBe("https://media.example.org");
            const token = parsedUrl.searchParams.get("sign");
            expect(token).toBeTruthy();

            const verifiedWithStreamSecret = await verifyStreamToken("pick999", token!, "dedicated-stream-secret");
            const verifiedWithBotToken = await verifyStreamToken("pick999", token!, "different-bot-token");
            expect(verifiedWithStreamSecret).toBe(true);
            expect(verifiedWithBotToken).toBe(false);
        });

        it("bounds pollMagnetTaskUntilComplete to <= 22s wait budget and uses real config on completion", async () => {
            vi.useFakeTimers();
            const env = createEnv({ STREAM_SECRET: "poll-stream-secret" });
            const storage = new StorageService(env.CONFIG_KV);
            const config: UserConfig = {
                cookie: "UID=ok",
                worker_domain: "play-from-kv.example.org",
                updated_at: new Date().toISOString(),
            };

            const findSpy = vi.spyOn(U115Client.prototype, "findTaskVideoFile").mockResolvedValue({
                status: "downloading",
                percentDone: 50,
            });

            const mockTg = {
                editMessageText: vi.fn().mockResolvedValue(true),
            } as any;
            const client = new U115Client("UID=ok");

            const startTime = Date.now();
            const pollPromise = pollMagnetTaskUntilComplete(
                mockTg,
                client,
                "12345678",
                88,
                "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "777",
                "/磁力",
                "Test Show",
                env,
                "detected.example.org",
                config,
                storage,
            );

            await vi.runAllTimersAsync();
            await pollPromise;
            const elapsed = Date.now() - startTime;

            // Default maxAttempts=4 * intervalMs=5000 => 20s polling + 2s initial delay <= 22s
            expect(elapsed).toBeLessThanOrEqual(20000);
            expect(findSpy).toHaveBeenCalledTimes(4);
            expect(mockTg.editMessageText).not.toHaveBeenCalled();

            // When completion occurs on 2nd attempt, uses real config.worker_domain & STREAM_SECRET
            findSpy.mockReset();
            findSpy
                .mockResolvedValueOnce({ status: "downloading", percentDone: 60 })
                .mockResolvedValueOnce({
                    status: "completed",
                    percentDone: 100,
                    taskFolderCid: "777",
                    video: { fid: "55", name: "Ep01.mkv", pickcode: "pkpoll1", size: 123456789 },
                });
            vi.spyOn(U115Client.prototype, "cleanJunkAndEmptyFolders").mockResolvedValue({
                deletedJunkCount: 0,
                deletedEmptyDirsCount: 0,
                preservedVideosCount: 1,
                preservedSubsCount: 0,
            });

            const completePromise = pollMagnetTaskUntilComplete(
                mockTg,
                client,
                "12345678",
                88,
                "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "777",
                "/磁力",
                "Test Show",
                env,
                "detected.example.org",
                config,
                storage,
            );
            await vi.runAllTimersAsync();
            await completePromise;

            expect(findSpy).toHaveBeenCalledTimes(2);
            expect(mockTg.editMessageText).toHaveBeenCalledTimes(1);
            const [editedChat, editedMsgId, editedText, editedOpts] = mockTg.editMessageText.mock.calls[0];
            expect(editedChat).toBe("12345678");
            expect(editedMsgId).toBe(88);
            expect(editedOpts.parse_mode).toBe("HTML");
            expect(String(editedText)).toContain("离线下载已完成");
            const playUrlStr = editedOpts.reply_markup.inline_keyboard[0][0].url;
            const parsedPlayUrl = new URL(playUrlStr);
            expect(parsedPlayUrl.origin).toBe("https://play-from-kv.example.org");
            expect(await verifyStreamToken("pkpoll1", parsedPlayUrl.searchParams.get("sign")!, "poll-stream-secret")).toBe(true);
        });
    });

    describe("6. Telegram <= 64-byte callback_data Enforcement & KV Action Sessions", () => {
        it("keeps every callback_data <= 64 UTF-8 bytes even with long CJK/emoji titles and multiple hashes", async () => {
            const env = createEnv();
            const storage = new StorageService(env.CONFIG_KV);
            const subSvc = new SubscriptionService(env.CONFIG_KV);

            const longTitle = "关于我转生变成史莱姆这档事 第三季 超长无敌副标题版本 🎬🔥";
            const longGroup = "超长中文多字幕组联合发布_SubGroup_VeryLongName";
            const clusters: AnimeReleaseGroupCluster[] = [
                {
                    clusterId: "c0",
                    groupName: longGroup,
                    quality: "1080p",
                    lang: "简日双语",
                    isBatch: false,
                    episodeCount: 2,
                    totalSizeBytes: 1_020_000_000,
                    totalSizeFormatted: "1.02 GB",
                    releases: [
                        makeRelease({
                            rawTitle: `${longTitle} - 01`,
                            episodes: [1],
                            magnet: "magnet:?xt=urn:btih:1111111111111111111111111111111111111111",
                            group: longGroup,
                        }),
                        makeRelease({
                            rawTitle: `${longTitle} - 02`,
                            episodes: [2],
                            magnet: "magnet:?xt=urn:btih:2222222222222222222222222222222222222222",
                            group: longGroup,
                        }),
                    ],
                },
            ];
            const longSession = await SearchSessionService.saveSession(env.CONFIG_KV, {
                animeName: longTitle,
                officialTitle: longTitle,
                originalTitle: "転生したらスライムだった件 第3期",
                season: 3,
                totalEps: 24,
                clusters,
            });
            const sid = longSession.sessionId;

            const clusterCard = renderClusterSelectionCard(longSession);
            const epCard = renderEpisodePicker(longSession, "c0");
            for (const cb of [...collectCallbacks(clusterCard.inline_keyboard), ...collectCallbacks(epCard.inline_keyboard)]) {
                expect(getUtf8ByteLength(cb)).toBeLessThanOrEqual(64);
            }

            // Test sel_cls emitting sub_q:<id> and ask_del:<id> <= 64 bytes
            await storage.saveUserConfig({
                cookie: "UID=ok",
                anime_root_cid: "100",
                anime_root_path: "/Anime",
                updated_at: new Date().toISOString(),
            });
            vi.spyOn(U115Client.prototype, "ensureAnimeDir").mockResolvedValue("88888");
            vi.spyOn(U115Client.prototype, "addOfflineTasks").mockResolvedValue({
                state: true,
                result: [
                    { state: true, info_hash: "1111111111111111111111111111111111111111" },
                    { state: true, info_hash: "2222222222222222222222222222222222222222" },
                ],
            });
            vi.spyOn(U115Client.prototype, "organizeSeasonDir").mockResolvedValue({
                moved: 2,
                renamed: 2,
                sampleNames: ["01.mkv", "02.mkv"],
                officialTitle: longTitle,
                season: 3,
            });

            await handleCallback(makeCallback(`sel_cls:${sid}:c0`), env, "bot.example.com");
            const selEdit = tgCalls.filter((c) => c.method === "editMessageText").at(-1);
            const selCallbacks = collectCallbacks(selEdit?.body.reply_markup?.inline_keyboard);
            const subQ = selCallbacks.find((c) => c.startsWith("sub_q:"));
            const askDel = selCallbacks.find((c) => c.startsWith("ask_del:"));
            expect(subQ).toBeDefined();
            expect(askDel).toBeDefined();
            for (const cb of selCallbacks) {
                expect(getUtf8ByteLength(cb)).toBeLessThanOrEqual(64);
            }

            // Round-trip sub_q:<id>
            tgCalls = [];
            await handleCallback(makeCallback(subQ!), env, "bot.example.com");
            const addedSub = await subSvc.getSubscription(longTitle, 3);
            expect(addedSub).not.toBeNull();
            expect(addedSub?.subgroup).toBe(longGroup);
            expect(addedSub?.japaneseName).toBe("転生したらスライムだった件 第3期");

            // Round-trip ask_del:<id> -> cfm_del:<id>
            tgCalls = [];
            await handleCallback(makeCallback(askDel!), env, "bot.example.com");
            const askEdit = tgCalls.find((c) => c.method === "editMessageText");
            const askCallbacks = collectCallbacks(askEdit?.body.reply_markup?.inline_keyboard);
            const cfmDel = askCallbacks.find((c) => c.startsWith("cfm_del:"));
            expect(cfmDel).toBeDefined();
            expect(askCallbacks).toContain("cxl_del");
            for (const cb of askCallbacks) {
                expect(getUtf8ByteLength(cb)).toBeLessThanOrEqual(64);
            }

            const deleteFolderSpy = vi.spyOn(U115Client.prototype, "deleteAnimeAndTasks").mockResolvedValue({
                deletedFolder: true,
                deletedTasksCount: 2,
                officialTitle: longTitle,
            });
            tgCalls = [];
            await handleCallback(makeCallback(cfmDel!), env, "bot.example.com");
            expect(deleteFolderSpy).toHaveBeenCalledWith(longTitle, "100", "88888");

            // Multi-hash magnet push uses del_t:<id> <= 64 bytes, and /checkmag uses compact check callbacks
            await storage.saveUserConfig({
                cookie: "UID=ok",
                anime_root_cid: "100",
                anime_root_path: "/Anime",
                magnet_root_cid: "777",
                magnet_root_path: "/磁力下载",
                updated_at: new Date().toISOString(),
            });
            vi.spyOn(U115Client.prototype, "cleanJunkAndEmptyFolders").mockResolvedValue({
                deletedJunkCount: 0,
                deletedEmptyDirsCount: 0,
                preservedVideosCount: 0,
                preservedSubsCount: 0,
            });
            vi.spyOn(U115Client.prototype, "addOfflineTasks").mockResolvedValue({
                state: true,
                result: [
                    { state: true, info_hash: "1111111111111111111111111111111111111111" },
                    { state: true, info_hash: "2222222222222222222222222222222222222222" },
                    { state: true, info_hash: "3333333333333333333333333333333333333333" },
                ],
            });
            tgCalls = [];
            await handleMessage(
                makeMessage(
                    [
                        "magnet:?xt=urn:btih:1111111111111111111111111111111111111111",
                        "magnet:?xt=urn:btih:2222222222222222222222222222222222222222",
                        "magnet:?xt=urn:btih:3333333333333333333333333333333333333333",
                    ].join("\n"),
                ),
                env,
                "bot.example.com",
            );
            const pushDoneMsg = tgCalls.filter((c) => c.method === "sendMessage").at(-1);
            const pushCallbacks = collectCallbacks(pushDoneMsg?.body.reply_markup?.inline_keyboard);
            const delT = pushCallbacks.find((c) => c.startsWith("del_t:"));
            expect(delT).toBeDefined();
            for (const cb of pushCallbacks) {
                expect(getUtf8ByteLength(cb)).toBeLessThanOrEqual(64);
            }

            // Round-trip del_t:<id> deletes all 3 hashes
            const delTasksSpy = vi.spyOn(U115Client.prototype, "deleteOfflineTasks").mockResolvedValue(true);
            tgCalls = [];
            await handleCallback(makeCallback(delT!), env, "bot.example.com");
            expect(delTasksSpy).toHaveBeenCalledWith(
                [
                    "1111111111111111111111111111111111111111",
                    "2222222222222222222222222222222222222222",
                    "3333333333333333333333333333333333333333",
                ],
                true,
            );

            // /checkmag renders compact callbacks <= 64 bytes
            tgCalls = [];
            vi.spyOn(U115Client.prototype, "getOfflineTasks").mockResolvedValue([
                { info_hash: "1111111111111111111111111111111111111111", name: "Ep_01_[1080p].mkv", status: 1, percentDone: 40 },
                { info_hash: "2222222222222222222222222222222222222222", name: "Ep_02_[1080p].mkv", status: 1, percentDone: 80 },
            ]);
            await handleMessage(makeMessage("/checkmag"), env, "bot.example.com");
            const checkMagMsg = tgCalls.find((c) => c.method === "sendMessage");
            const magCallbacks = collectCallbacks(checkMagMsg?.body.reply_markup?.inline_keyboard);
            expect(magCallbacks.length).toBe(2);
            for (const cb of magCallbacks) {
                expect(getUtf8ByteLength(cb)).toBeLessThanOrEqual(64);
            }

            // Expired action session shows alert cleanly
            tgCalls = [];
            await handleCallback(makeCallback("sub_q:a_expired_nonexistent"), env, "bot.example.com");
            const expiredAns = tgCalls.find((c) => c.method === "answerCallbackQuery");
            expect(expiredAns?.body.show_alert).toBe(true);
            expect(String(expiredAns?.body.text)).toContain("过期");
        }, 10000);
    });

    describe("7. sub_cls Metadata Preservation & Per-item Offline Push Failure Checking", () => {
        it("resolves real targetCid via ensureAnimeDir when cookie is set, falls back to empty string without cookie, and saves totalEps & japaneseName", async () => {
            const env = createEnv();
            const storage = new StorageService(env.CONFIG_KV);
            const subSvc = new SubscriptionService(env.CONFIG_KV);

            const savedSession = await SearchSessionService.saveSession(env.CONFIG_KV, {
                animeName: "Frieren",
                officialTitle: "葬送的芙莉莲",
                originalTitle: "葬送のフリーレン",
                season: 1,
                totalEps: 28,
                clusters: [
                    {
                        clusterId: "c0",
                        groupName: "ANi",
                        quality: "1080p",
                        lang: "简中",
                        isBatch: false,
                        episodeCount: 1,
                        totalSizeBytes: 400_000_000,
                        totalSizeFormatted: "400 MB",
                        releases: [
                            makeRelease({
                                rawTitle: "Frieren - 28",
                                episodes: [28],
                                magnet: "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                                group: "ANi",
                            }),
                        ],
                    },
                ],
            });
            const sid = savedSession.sessionId;

            // Case A: Without cookie -> targetCid = "" (NOT "0"), preserves totalEps & japaneseName
            await handleCallback(makeCallback(`sub_cls:${sid}:c0`), env, "bot.example.com");
            let sub = await subSvc.getSubscription("葬送的芙莉莲", 1);
            expect(sub).not.toBeNull();
            expect(sub?.targetCid).toBe("");
            expect(sub?.totalEps).toBe(28);
            expect(sub?.japaneseName).toBe("葬送のフリーレン");

            // Case B: With cookie -> resolves targetCid via ensureAnimeDir
            await storage.saveUserConfig({
                cookie: "UID=ok",
                anime_root_cid: "100",
                updated_at: new Date().toISOString(),
            });
            vi.spyOn(U115Client.prototype, "ensureAnimeDir").mockResolvedValue("real-cid-987");
            await handleCallback(makeCallback(`sub_cls:${sid}:c0`), env, "bot.example.com");
            sub = await subSvc.getSubscription("葬送的芙莉莲", 1);
            expect(sub?.targetCid).toBe("real-cid-987");
            expect(sub?.totalEps).toBe(28);
            expect(sub?.japaneseName).toBe("葬送のフリーレン");
        });

        it("checks per-item offline push failures and already-exists items accurately in pick_ep & sel_cls", async () => {
            const env = createEnv();
            const storage = new StorageService(env.CONFIG_KV);
            await storage.saveUserConfig({
                cookie: "UID=ok",
                anime_root_cid: "100",
                updated_at: new Date().toISOString(),
            });

            const savedSession = await SearchSessionService.saveSession(env.CONFIG_KV, {
                animeName: "Dungeon",
                officialTitle: "迷宫饭",
                season: 1,
                clusters: [
                    {
                        clusterId: "c0",
                        groupName: "LoliHouse",
                        quality: "1080p",
                        lang: "简日双语",
                        isBatch: false,
                        episodeCount: 1,
                        totalSizeBytes: 500_000_000,
                        totalSizeFormatted: "500 MB",
                        releases: [
                            makeRelease({
                                rawTitle: "Dungeon - 01",
                                episodes: [1],
                                magnet: "magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                                group: "LoliHouse",
                            }),
                        ],
                    },
                ],
            });
            const sid = savedSession.sessionId;

            vi.spyOn(U115Client.prototype, "ensureAnimeDir").mockResolvedValue("333");
            const organizeSpy = vi.spyOn(U115Client.prototype, "organizeSeasonDir");

            // Per-item failure inside outer state=true
            vi.spyOn(U115Client.prototype, "addOfflineTasks").mockResolvedValueOnce({
                state: true,
                result: [{ state: false, errtype: 999, error_msg: "磁力解析超时" }],
            });
            await handleCallback(makeCallback(`pick_ep:${sid}:c0:1`), env, "bot.example.com");
            expect(organizeSpy).not.toHaveBeenCalled();
            const errEdit = tgCalls.filter((c) => c.method === "editMessageText").at(-1);
            expect(String(errEdit?.body.text)).toContain("磁力解析超时");

            // Already-exists task in sel_cls
            tgCalls = [];
            vi.spyOn(U115Client.prototype, "addOfflineTasks").mockResolvedValueOnce({
                state: true,
                result: [{ state: false, errcode: 10008, error_msg: "任务已存在" }],
            });
            organizeSpy.mockResolvedValueOnce({
                moved: 0,
                renamed: 0,
                sampleNames: [],
                officialTitle: "迷宫饭",
                season: 1,
            });
            await handleCallback(makeCallback(`sel_cls:${sid}:c0`), env, "bot.example.com");
            const existsEdit = tgCalls.filter((c) => c.method === "editMessageText").at(-1);
            expect(String(existsEdit?.body.text)).toContain("已存在于 115 离线队列");
        }, 10000);
    });

    describe("8. HTML Escaping Safety across Card UI, /checkmag & /dl", () => {
        it("escapes HTML special characters and handles _, *, [, ] safely in HTML mode", async () => {
            const env = createEnv();
            const storage = new StorageService(env.CONFIG_KV);
            await storage.saveUserConfig({
                cookie: "UID=ok",
                updated_at: new Date().toISOString(),
            });

            // 1) renderClusterSelectionCard escapes HTML entities without Markdown errors
            const cardSession: SearchSessionData = {
                sessionId: "s_123",
                animeName: "A < B & C",
                officialTitle: "Show <Special> & Friends",
                season: 1,
                createdAt: Date.now(),
                clusters: [
                    {
                        clusterId: "c0",
                        groupName: "Sub_Group*[v2]",
                        quality: "1080p",
                        lang: "简日双语",
                        isBatch: false,
                        episodeCount: 1,
                        totalSizeBytes: 100_000_000,
                        totalSizeFormatted: "100 MB",
                        releases: [],
                    },
                ],
            };
            const card = renderClusterSelectionCard(cardSession);
            expect(card.text).toContain("Show &lt;Special&gt; &amp; Friends");
            expect(card.text).toContain("Sub_Group*[v2]");

            // 2) /checkmag escapes HTML characters and leaves _, *, [, ] intact in HTML mode
            vi.spyOn(U115Client.prototype, "getOfflineTasks").mockResolvedValue([
                {
                    info_hash: "cccccccccccccccccccccccccccccccccccccccc",
                    name: "Show_Name <1080p> & [RAW]*.mkv",
                    status: 1,
                    percentDone: 65,
                },
            ]);
            await handleMessage(makeMessage("/checkmag"), env, "bot.example.com");
            const checkMagCall = tgCalls.find((c) => c.method === "sendMessage");
            expect(checkMagCall?.body.parse_mode).toBe("HTML");
            expect(String(checkMagCall?.body.text)).toContain("Show_Name &lt;1080p&gt; &amp; [RAW]*.mkv");

            // 3) /dl error / match message uses HTML escaping
            tgCalls = [];
            vi.spyOn(BangumiService, "matchAnime").mockResolvedValue(null);
            vi.spyOn(MikanProvider.prototype, "search").mockResolvedValue([]);
            vi.spyOn(DMHYProvider.prototype, "search").mockResolvedValue([]);
            await handleMessage(makeMessage("/dl <Bad> & Input"), env, "bot.example.com");
            const dlCall = tgCalls.find((c) => c.method === "sendMessage");
            expect(dlCall?.body.parse_mode).toBe("HTML");
            expect(String(dlCall?.body.text)).toContain("&lt;Bad&gt; &amp; Input");
        });
    });
});

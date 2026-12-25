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
import { SubscriptionScheduler } from "../src/services/scheduler";
import { verifyStreamToken } from "../src/utils/security";
import {
    extractRawMagnetLinks,
    handleMessage,
    parseAnimeAndSubgroupInput,
    parseOrganizeInput,
} from "../src/handlers/message";
import {
    handleCallback,
    renderSubscriptionDetail,
    renderSubscriptionEditor,
    renderSubscriptionList,
    renderSubWizardCard,
} from "../src/handlers/callback";
import { ensureCompactSubscriptionKeyboard } from "../src/handlers/callbacks/subscription";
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

    describe("9. Wave 3 Smart Wizard, Enhanced /subs UI, /summary, /subedit & <=64-byte Guard", () => {
        it("runs /sub smart wizard (sw_s switch, sw_c confirm, sw_a auto, sw_x cancel) and fast-subscribe with dual-source sync", async () => {
            const env = createEnv();
            const storage = new StorageService(env.CONFIG_KV);
            const subSvc = new SubscriptionService(env.CONFIG_KV);
            await storage.saveUserConfig({
                cookie: "UID=ok",
                anime_root_cid: "100",
                anime_root_path: "/Anime",
                preferred_source: "mikan",
                updated_at: new Date().toISOString(),
            });

            const searchCandSpy = vi.spyOn(BangumiService, "searchAnimeCandidates").mockResolvedValue([
                {
                    subjectId: 101,
                    name: "Steins;Gate",
                    nameCn: "命运石之门",
                    officialTitle: "命运石之门",
                    season: 1,
                    airDate: "2026-10-02", // Friday -> 5
                    totalEps: 24,
                    score: 9.0,
                },
                {
                    subjectId: 202,
                    name: "Steins;Gate 0",
                    nameCn: "命运石之门 0",
                    officialTitle: "命运石之门 0",
                    season: 2,
                    airDate: "2026-10-05", // Monday -> 1
                    totalEps: 23,
                    score: 8.5,
                },
            ]);
            const mikanSpy = vi.spyOn(MikanProvider.prototype, "search").mockImplementation(async (query: string) => {
                if (query === "Steins;Gate 0" || query === "命运石之门 0") {
                    return [
                        makeRelease({
                            rawTitle: "[ANi] Steins;Gate 0 - 01 [4K][简繁内封]",
                            group: "ANi",
                            quality: "4K",
                            lang: "简繁内封",
                            langTag: "CHS_CHT",
                            episodes: [1],
                        }),
                    ];
                }
                if (query === "Steins;Gate") {
                    return [
                        makeRelease({
                            rawTitle: "[LoliHouse] Steins;Gate - 01 [1080p][简日双语]",
                            group: "LoliHouse",
                            quality: "1080p",
                            lang: "简日双语",
                            langTag: "CHS_JP",
                            episodes: [1],
                        }),
                    ];
                }
                return [];
            });
            vi.spyOn(U115Client.prototype, "ensureAnimeDir").mockResolvedValue("cid-sg-2");
            const scanSpy = vi.spyOn(U115Client.prototype, "scanSeasonEpisodes").mockResolvedValue([1, 2]);

            // Multi-candidate triggers smart wizard even when subgroup omitted
            await handleMessage(makeMessage("/sub 命运石之门"), env, "bot.example.com");
            const wizMsg = tgCalls.filter((c) => c.method === "sendMessage").at(-1);
            expect(wizMsg?.body.parse_mode).toBe("HTML");
            expect(String(wizMsg?.body.text)).toContain("智能订阅向导");
            const wizCallbacks = collectCallbacks(wizMsg?.body.reply_markup?.inline_keyboard);
            const swS1 = wizCallbacks.find((c) => /^sw_s:[^:]+:1$/.test(c));
            expect(swS1).toBeDefined();
            expect(wizCallbacks.some((c) => c.startsWith("sw_c:"))).toBe(true);
            expect(wizCallbacks.some((c) => c.startsWith("sw_a:"))).toBe(true);
            expect(wizCallbacks.some((c) => c.startsWith("sw_x:"))).toBe(true);
            for (const cb of wizCallbacks) {
                expect(getUtf8ByteLength(cb)).toBeLessThanOrEqual(64);
            }

            // Switch candidate to index 1
            tgCalls = [];
            mikanSpy.mockClear();
            await handleCallback(makeCallback(swS1!), env, "bot.example.com");
            expect(mikanSpy).toHaveBeenCalledWith("命运石之门 0", "");
            expect(mikanSpy).toHaveBeenCalledWith("Steins;Gate 0", "");
            const switchedEdit = tgCalls.find((c) => c.method === "editMessageText");
            expect(String(switchedEdit?.body.text)).toContain("命运石之门 0");
            const switchedCallbacks = collectCallbacks(switchedEdit?.body.reply_markup?.inline_keyboard);
            const swC0 = switchedCallbacks.find((c) => /^sw_c:[^:]+:0$/.test(c));
            const swA = switchedCallbacks.find((c) => c.startsWith("sw_a:"));
            const swX = switchedCallbacks.find((c) => c.startsWith("sw_x:"));
            expect(swC0).toBeDefined();
            expect(swA).toBeDefined();
            expect(swX).toBeDefined();

            // Confirm cluster (sw_c)
            tgCalls = [];
            await handleCallback(makeCallback(swC0!), env, "bot.example.com");
            const savedClusterSub = await subSvc.getSubscription("命运石之门 0", 2);
            expect(savedClusterSub).not.toBeNull();
            expect(savedClusterSub?.subjectId).toBe(202);
            expect(savedClusterSub?.airDate).toBe("2026-10-05");
            expect(savedClusterSub?.airWeekday).toBe(1);
            expect(savedClusterSub?.subgroup).toBe("ANi");
            expect(savedClusterSub?.preferredQuality).toBe("4K");
            expect(savedClusterSub?.preferredLang).toBe("CHS_CHT");
            expect(savedClusterSub?.downloadedEpisodes).toEqual([1, 2]);
            const confirmEdit = tgCalls.find((c) => c.method === "editMessageText");
            expect(String(confirmEdit?.body.text)).toContain("4 小时");
            const confirmCallbacks = collectCallbacks(confirmEdit?.body.reply_markup?.inline_keyboard);
            expect(confirmCallbacks.some((c) => c.startsWith("sd:"))).toBe(true);
            expect(confirmCallbacks.some((c) => c.startsWith("sc:"))).toBe(true);

            // Confirm auto (sw_a) clears subgroup lock
            tgCalls = [];
            await handleCallback(makeCallback(swA!), env, "bot.example.com");
            const savedAutoSub = await subSvc.getSubscription("命运石之门 0", 2);
            expect(savedAutoSub?.subgroup).toBeUndefined();
            expect(savedAutoSub?.preferredQuality).toBe("any");
            expect(savedAutoSub?.preferredLang).toBe("any");

            // Cancel (sw_x)
            tgCalls = [];
            await handleCallback(makeCallback(swX!), env, "bot.example.com");
            expect(String(tgCalls.find((c) => c.method === "editMessageText")?.body.text)).toContain("已取消");

            // Unambiguous single candidate + subgroup => fast subscribe immediately
            searchCandSpy.mockResolvedValueOnce([
                {
                    subjectId: 400602,
                    name: "葬送のフリーレン",
                    nameCn: "葬送的芙莉莲",
                    officialTitle: "葬送的芙莉莲",
                    season: 1,
                    airDate: "2026-10-02",
                    totalEps: 28,
                },
            ]);
            scanSpy.mockResolvedValueOnce([1, 3]);
            tgCalls = [];
            await handleMessage(makeMessage("/sub 葬送的芙莉莲 喵萌奶茶屋"), env, "bot.example.com");
            const fastSub = await subSvc.getSubscription("葬送的芙莉莲", 1);
            expect(fastSub).not.toBeNull();
            expect(fastSub?.subjectId).toBe(400602);
            expect(fastSub?.airWeekday).toBe(5);
            expect(fastSub?.subgroup).toBe("喵萌奶茶屋");
            expect(fastSub?.downloadedEpisodes).toEqual([1, 3]);
            const fastMsg = tgCalls.filter((c) => c.method === "sendMessage").at(-1);
            expect(String(fastMsg?.body.text)).toContain("4 小时");
            expect(String(fastMsg?.body.text)).not.toContain("智能订阅向导");
        });

        it("inherits pushedEpisodes, preferredQuality, preferredLang, subjectId, and airDate from sel_cls to sub_q", async () => {
            const env = createEnv();
            const storage = new StorageService(env.CONFIG_KV);
            const subSvc = new SubscriptionService(env.CONFIG_KV);
            await storage.saveUserConfig({
                cookie: "UID=ok",
                anime_root_cid: "100",
                anime_root_path: "/Anime",
                updated_at: new Date().toISOString(),
            });

            const session = await SearchSessionService.saveSession(env.CONFIG_KV, {
                animeName: "Frieren",
                officialTitle: "葬送的芙莉莲",
                originalTitle: "葬送のフリーレン",
                season: 1,
                subjectId: 400602,
                airDate: "2026-10-02", // Friday -> 5
                totalEps: 28,
                clusters: [
                    {
                        clusterId: "c0",
                        groupName: "LoliHouse",
                        quality: "4K",
                        lang: "简日双语",
                        isBatch: false,
                        episodeCount: 2,
                        totalSizeBytes: 2_000_000_000,
                        totalSizeFormatted: "2.00 GB",
                        releases: [
                            makeRelease({
                                rawTitle: "[LoliHouse] Frieren - 01 [2160p][简日双语]",
                                episodes: [1],
                                quality: "4K",
                                langTag: "CHS_JP",
                                magnet: "magnet:?xt=urn:btih:1111111111111111111111111111111111111111",
                                group: "LoliHouse",
                            }),
                            makeRelease({
                                rawTitle: "[LoliHouse] Frieren - 02 [2160p][简日双语]",
                                episodes: [2],
                                quality: "4K",
                                langTag: "CHS_JP",
                                magnet: "magnet:?xt=urn:btih:2222222222222222222222222222222222222222",
                                group: "LoliHouse",
                            }),
                        ],
                    },
                ],
            });

            vi.spyOn(U115Client.prototype, "ensureAnimeDir").mockResolvedValue("cid-frieren-1");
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
                sampleNames: [],
                officialTitle: "葬送的芙莉莲",
                season: 1,
            });
            vi.spyOn(U115Client.prototype, "scanSeasonEpisodes").mockResolvedValue([3]);

            await handleCallback(makeCallback(`sel_cls:${session.sessionId}:c0`), env, "bot.example.com");
            const edit = tgCalls.filter((c) => c.method === "editMessageText").at(-1);
            const subQ = collectCallbacks(edit?.body.reply_markup?.inline_keyboard).find((c) =>
                c.startsWith("sub_q:")
            );
            expect(subQ).toBeDefined();

            tgCalls = [];
            await handleCallback(makeCallback(subQ!), env, "bot.example.com");
            const sub = await subSvc.getSubscription("葬送的芙莉莲", 1);
            expect(sub).not.toBeNull();
            expect(sub?.subjectId).toBe(400602);
            expect(sub?.airDate).toBe("2026-10-02");
            expect(sub?.airWeekday).toBe(5);
            expect(sub?.preferredQuality).toBe("4K");
            expect(sub?.preferredLang).toBe("CHS_JP");
            expect(sub?.downloadedEpisodes).toEqual([1, 2, 3]);
            const subMsg = tgCalls.find((c) => c.method === "sendMessage");
            expect(String(subMsg?.body.text)).toContain("4 小时");
        }, 10000);

        it("supports /subs filter tabs, pagination (10 subs), detail view, editor patches, sync, organize, toggle, delete, and checksub merge", async () => {
            const env = createEnv();
            const storage = new StorageService(env.CONFIG_KV);
            const subSvc = new SubscriptionService(env.CONFIG_KV);
            await storage.saveUserConfig({
                cookie: "UID=ok",
                anime_root_cid: "100",
                anime_root_path: "/Anime",
                updated_at: new Date().toISOString(),
            });

            vi.spyOn(BangumiService, "getEpisodes").mockRejectedValue(new Error("skip network"));

            const createdIds: string[] = [];
            for (let i = 1; i <= 10; i++) {
                const sub = await subSvc.addSubscription({
                    animeName: `Show ${i}`,
                    officialTitle: `番剧 ${i}`,
                    subgroup: i === 1 ? "LoliHouse" : undefined,
                    lastSubgroup: i === 2 ? "ANi" : undefined,
                    season: 1,
                    targetCid: `cid-${i}`,
                    targetPath: `/Anime/Show ${i}/Season 1/`,
                    downloadedEpisodes: i === 1 ? [1, 2] : [1],
                    totalEps: i === 1 ? 3 : 12,
                    source: "auto",
                    status: "active",
                });
                createdIds.push(sub.id);
            }
            // Mark sub 3 paused, sub 4 finished, sub 5 unhealthy, sub 1 pendingOrganize
            await subSvc.updateSubscriptionProgress(createdIds[2], { status: "paused" });
            await subSvc.updateSubscriptionProgress(createdIds[3], { status: "finished" });
            await subSvc.updateSubscriptionProgress(createdIds[4], {
                consecutiveFailures: 3,
                lastError: "Timeout",
            });
            await subSvc.updateSubscriptionProgress(createdIds[0], {
                pendingOrganize: [
                    {
                        episode: 3,
                        hash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                        rawTitle: "Show 1 - 03",
                        pushedAt: new Date(Date.now() - 2 * 3600 * 1000).toISOString(),
                        attempts: 1,
                    },
                ],
            });

            // Page 0
            await handleMessage(makeMessage("/subs"), env, "bot.example.com");
            const page0Msg = tgCalls.find((c) => c.method === "sendMessage");
            expect(page0Msg?.body.parse_mode).toBe("HTML");
            expect(String(page0Msg?.body.text)).toContain("追更中 8 | 暂停 1 | 完结 1 | 异常/待整理 2");
            expect(String(page0Msg?.body.text)).toContain("番剧 1");
            expect(String(page0Msg?.body.text)).not.toContain("番剧 6");
            const page0Cbs = collectCallbacks(page0Msg?.body.reply_markup?.inline_keyboard);
            expect(page0Cbs).toContain("sl:a:1");
            expect(page0Cbs).toContain("sub_sum");
            expect(page0Cbs).toContain("check_subs_now");
            for (const cb of page0Cbs) expect(getUtf8ByteLength(cb)).toBeLessThanOrEqual(64);

            // Page 1
            tgCalls = [];
            await handleCallback(makeCallback("sl:a:1"), env, "bot.example.com");
            const page1Edit = tgCalls.find((c) => c.method === "editMessageText");
            expect(String(page1Edit?.body.text)).toContain("番剧 6");
            expect(String(page1Edit?.body.text)).toContain("番剧 10");
            expect(String(page1Edit?.body.text)).not.toContain("《番剧 1》");

            // Paused filter
            tgCalls = [];
            await handleCallback(makeCallback("sl:p:0"), env, "bot.example.com");
            const pausedEdit = tgCalls.find((c) => c.method === "editMessageText");
            expect(String(pausedEdit?.body.text)).toContain("番剧 3");
            expect(String(pausedEdit?.body.text)).not.toContain("番剧 1");

            // Issue filter
            tgCalls = [];
            await handleCallback(makeCallback("sl:e:0"), env, "bot.example.com");
            const issueEdit = tgCalls.find((c) => c.method === "editMessageText");
            expect(String(issueEdit?.body.text)).toContain("番剧 1");
            expect(String(issueEdit?.body.text)).toContain("番剧 5");
            expect(String(issueEdit?.body.text)).not.toContain("番剧 2");

            // Detail view (sd:)
            const sub1Id = createdIds[0];
            tgCalls = [];
            await handleCallback(makeCallback(`sd:${sub1Id}`), env, "bot.example.com");
            const detailEdit = tgCalls.find((c) => c.method === "editMessageText");
            expect(String(detailEdit?.body.text)).toContain("番剧 1");
            expect(String(detailEdit?.body.text)).toContain("待整理队列");
            const detailCbs = collectCallbacks(detailEdit?.body.reply_markup?.inline_keyboard);
            expect(detailCbs).toContain(`sc:${sub1Id}`);
            expect(detailCbs).toContain(`so:${sub1Id}`);
            expect(detailCbs).toContain(`sy:${sub1Id}`);
            expect(detailCbs).toContain(`se:${sub1Id}`);
            expect(detailCbs).toContain(`st:${sub1Id}`);
            expect(detailCbs).toContain(`su:${sub1Id}`);
            expect(detailCbs).toContain("sl:a:0");

            // Preference editor (se: -> sp:)
            tgCalls = [];
            await handleCallback(makeCallback(`se:${sub1Id}`), env, "bot.example.com");
            const editorEdit = tgCalls.find((c) => c.method === "editMessageText");
            const editorRows = editorEdit?.body.reply_markup?.inline_keyboard || [];
            const allEditorBtns = editorRows.flat() as Array<{ text: string; callback_data?: string }>;
            for (const btn of allEditorBtns) {
                if (btn.callback_data) expect(getUtf8ByteLength(btn.callback_data)).toBeLessThanOrEqual(64);
            }
            const btn4k = allEditorBtns.find((b) => b.text.includes("4K"));
            const btnAutoGroup = allEditorBtns.find((b) => b.text.includes("多源自动"));
            expect(btn4k?.callback_data).toMatch(/^sp:/);
            expect(btnAutoGroup?.callback_data).toMatch(/^sp:/);

            tgCalls = [];
            await handleCallback(makeCallback(btn4k!.callback_data!), env, "bot.example.com");
            expect((await subSvc.getSubscription(sub1Id))?.preferredQuality).toBe("4K");

            tgCalls = [];
            await handleCallback(makeCallback(btnAutoGroup!.callback_data!), env, "bot.example.com");
            expect((await subSvc.getSubscription(sub1Id))?.subgroup).toBeUndefined();

            // Sync 115 (sy:)
            vi.spyOn(U115Client.prototype, "scanSeasonEpisodes").mockResolvedValueOnce([1, 2, 3]);
            tgCalls = [];
            await handleCallback(makeCallback(`sy:${sub1Id}`), env, "bot.example.com");
            expect((await subSvc.getSubscription(sub1Id))?.downloadedEpisodes).toEqual([1, 2, 3]);
            expect(String(tgCalls.find((c) => c.method === "answerCallbackQuery")?.body.text)).toContain("新增 1 集");

            // Organize single sub (so:) clears pendingOrganize and auto-finishes when totalEps met
            vi.spyOn(U115Client.prototype, "organizeSeasonDir").mockResolvedValueOnce({
                moved: 1,
                renamed: 1,
                sampleNames: ["S01E03.mkv"],
                officialTitle: "番剧 1",
                season: 1,
            });
            tgCalls = [];
            await handleCallback(makeCallback(`so:${sub1Id}`), env, "bot.example.com");
            const afterOrg = await subSvc.getSubscription(sub1Id);
            expect(afterOrg?.pendingOrganize).toEqual([]);
            expect(afterOrg?.status).toBe("finished");

            // Toggle detail (st:)
            tgCalls = [];
            await handleCallback(makeCallback(`st:${sub1Id}`), env, "bot.example.com");
            expect((await subSvc.getSubscription(sub1Id))?.status).toBe("active");
            expect(tgCalls.some((c) => c.method === "editMessageText")).toBe(true);

            // Delete detail (su:)
            tgCalls = [];
            await handleCallback(makeCallback(`su:${sub1Id}`), env, "bot.example.com");
            expect(await subSvc.getSubscription(sub1Id)).toBeNull();
            expect(String(tgCalls.find((c) => c.method === "editMessageText")?.body.text)).toContain("共 9 部");

            // /checksub & check_subs_now pass suppressSummaryMessage: true and merge counts
            const runCheckSpy = vi.spyOn(SubscriptionScheduler, "runCheck").mockResolvedValue({
                total: 9,
                checked: 5,
                updated: 1,
                newEpisodesCount: 2,
                deferred: 4,
                organizedCount: 1,
                finishedCount: 1,
                alertsCount: 1,
                details: ["《番剧 2》: 第 02, 03 集"],
                updates: [
                    {
                        subscriptionId: createdIds[1],
                        officialTitle: "番剧 2",
                        season: 1,
                        episodes: [2, 3],
                        subgroup: "ANi",
                        organizedNow: true,
                        pendingCount: 0,
                        finishedNow: false,
                    },
                ],
                organizedDetails: [],
                finishedTitles: ["番剧 4"],
                alertDetails: [{ subscriptionId: createdIds[4], officialTitle: "番剧 5", season: 1, reason: "Timeout" }],
            });
            tgCalls = [];
            await handleMessage(makeMessage("/checksub"), env, "bot.example.com");
            expect(runCheckSpy).toHaveBeenCalledWith(env, 12345678, { suppressSummaryMessage: true });
            const checkMsg = tgCalls.filter((c) => c.method === "sendMessage").at(-1);
            expect(String(checkMsg?.body.text)).toContain("顺延 4 部");
            expect(String(checkMsg?.body.text)).toContain("补整理完成");
            expect(String(checkMsg?.body.text)).toContain("自动完结");
            expect(String(checkMsg?.body.text)).toContain("4 小时");
        });

        it("supports /summary, /report, sub_sum, and /subedit with validation and season disambiguation", async () => {
            const env = createEnv();
            const subSvc = new SubscriptionService(env.CONFIG_KV);

            const s1 = await subSvc.addSubscription({
                animeName: "SPY x FAMILY",
                officialTitle: "间谍过家家",
                subgroup: "LoliHouse",
                season: 1,
                targetCid: "cid-1",
                targetPath: "/Anime/SPY/Season 1/",
                downloadedEpisodes: [1, 2],
                source: "auto",
                status: "active",
            });
            const s2 = await subSvc.addSubscription({
                animeName: "SPY x FAMILY",
                officialTitle: "间谍过家家",
                subgroup: "喵萌奶茶屋",
                season: 2,
                targetCid: "cid-2",
                targetPath: "/Anime/SPY/Season 2/",
                downloadedEpisodes: [1],
                source: "auto",
                status: "active",
            });

            // /summary & /report & sub_sum
            await handleMessage(makeMessage("/summary"), env, "bot.example.com");
            const sumMsg = tgCalls.find((c) => c.method === "sendMessage");
            expect(sumMsg?.body.parse_mode).toBe("HTML");
            expect(String(sumMsg?.body.text)).toContain("追更总览");
            const sumCbs = collectCallbacks(sumMsg?.body.reply_markup?.inline_keyboard);
            expect(sumCbs).toContain("list_subs");
            expect(sumCbs).toContain("check_subs_now");

            tgCalls = [];
            await handleMessage(makeMessage("/report"), env, "bot.example.com");
            expect(String(tgCalls[0]?.body.text)).toContain("追更总览");

            tgCalls = [];
            await handleCallback(makeCallback("sub_sum"), env, "bot.example.com");
            expect(String(tgCalls.find((c) => c.method === "sendMessage")?.body.text)).toContain("追更总览");

            // /subedit empty usage
            tgCalls = [];
            await handleMessage(makeMessage("/subedit"), env, "bot.example.com");
            expect(String(tgCalls[0]?.body.text)).toContain("group=auto");

            // /subedit validation errors
            for (const badCmd of [
                "/subedit 间谍过家家 quality=8K",
                "/subedit 间谍过家家 lang=JP",
                "/subedit 间谍过家家 offset=-1",
                "/subedit 间谍过家家 start=0",
                "/subedit 间谍过家家 unknown=1",
            ]) {
                tgCalls = [];
                await handleMessage(makeMessage(badCmd), env, "bot.example.com");
                expect(String(tgCalls[0]?.body.text)).toContain("❌");
            }

            // /subedit valid patch targeting season=2 only + group=auto unlock
            tgCalls = [];
            await handleMessage(
                makeMessage('/subedit "SPY x FAMILY" group=auto quality=1080p lang=简日 offset=12 start=2 season=2'),
                env,
                "bot.example.com"
            );
            const updatedS1 = await subSvc.getSubscription(s1.id);
            const updatedS2 = await subSvc.getSubscription(s2.id);
            expect(updatedS1?.subgroup).toBe("LoliHouse");
            expect(updatedS1?.episodeOffset).toBe(0);
            expect(updatedS2?.subgroup).toBeUndefined();
            expect(updatedS2?.preferredQuality).toBe("1080p");
            expect(updatedS2?.preferredLang).toBe("CHS_JP");
            expect(updatedS2?.episodeOffset).toBe(12);
            expect(updatedS2?.startEpisode).toBe(2);
            expect(String(tgCalls[0]?.body.text)).toContain("Season 2");
        });

        it("enforces <= 64 UTF-8 bytes across all new renderers with long CJK + emoji IDs and round-trips compacted callbacks", async () => {
            const env = createEnv();
            const storage = new StorageService(env.CONFIG_KV);
            const subSvc = new SubscriptionService(env.CONFIG_KV);

            const longSub = await subSvc.addSubscription({
                animeName: "超长标题🎬🔥",
                officialTitle: "关于我转生变成史莱姆这档事第三季超长副标题🎬🔥",
                subgroup: "超长中文联合字幕组发布名称_VeryLong",
                season: 3,
                targetCid: "cid-long",
                targetPath: "/Anime/Long/",
                downloadedEpisodes: [1],
                source: "auto",
                status: "active",
            });
            // Force an oversized CJK+emoji ID into KV to test compaction round-trip
            const longId = `sub_超长中文测试🎬🔥_${"啊".repeat(20)}`;
            const storedRaw = await env.CONFIG_KV.get("anime_subscriptions");
            const parsed = JSON.parse(storedRaw!);
            parsed.subscriptions[0].id = longId;
            await env.CONFIG_KV.put("anime_subscriptions", JSON.stringify(parsed));

            const loaded = (await subSvc.getSubscription(longId))!;
            expect(loaded).not.toBeNull();

            const listKb = await ensureCompactSubscriptionKeyboard(
                renderSubscriptionList([loaded]).inline_keyboard,
                storage
            );
            const detailKb = await ensureCompactSubscriptionKeyboard(
                renderSubscriptionDetail(loaded).inline_keyboard,
                storage
            );
            const editorRendered = await renderSubscriptionEditor(loaded, storage);
            const wizardRendered = renderSubWizardCard("a_12345678_abcd", {
                query: "超长标题🎬🔥",
                candidates: [
                    {
                        subjectId: 1,
                        name: "長いタイトル🔥",
                        nameCn: "超长中文标题🎬🔥",
                        officialTitle: "超长中文标题🎬🔥",
                        season: 1,
                    },
                    {
                        subjectId: 2,
                        name: "長いタイトル2🔥",
                        nameCn: "超长中文标题2🎬🔥",
                        officialTitle: "超长中文标题2🎬🔥",
                        season: 2,
                    },
                ],
                selectedCandidateIdx: 0,
                clusters: [
                    {
                        clusterId: "c0",
                        groupName: "超长中文联合字幕组🎬🔥",
                        quality: "1080p",
                        lang: "简日双语",
                        isBatch: false,
                        episodeCount: 1,
                        totalSizeFormatted: "500 MB",
                        releases: [],
                    },
                ],
                createdAt: Date.now(),
            });

            const allCbs = [
                ...collectCallbacks(listKb),
                ...collectCallbacks(detailKb),
                ...collectCallbacks(editorRendered.inline_keyboard),
                ...collectCallbacks(wizardRendered.inline_keyboard),
            ];
            for (const cb of allCbs) {
                expect(getUtf8ByteLength(cb)).toBeLessThanOrEqual(64);
            }

            // Round-trip compacted sd_a:, se_a:, st_a:, su_a:
            const sdA = collectCallbacks(listKb).find((c) => c.startsWith("sd_a:"));
            const seA = collectCallbacks(detailKb).find((c) => c.startsWith("se_a:"));
            const stA = collectCallbacks(detailKb).find((c) => c.startsWith("st_a:"));
            const suA = collectCallbacks(detailKb).find((c) => c.startsWith("su_a:"));
            expect(sdA).toBeDefined();
            expect(seA).toBeDefined();
            expect(stA).toBeDefined();
            expect(suA).toBeDefined();

            tgCalls = [];
            await handleCallback(makeCallback(sdA!), env, "bot.example.com");
            expect(String(tgCalls.find((c) => c.method === "editMessageText")?.body.text)).toContain("史莱姆");

            tgCalls = [];
            await handleCallback(makeCallback(seA!), env, "bot.example.com");
            expect(String(tgCalls.find((c) => c.method === "editMessageText")?.body.text)).toContain("编辑订阅偏好");

            tgCalls = [];
            await handleCallback(makeCallback(stA!), env, "bot.example.com");
            expect((await subSvc.getSubscription(longId))?.status).toBe("paused");

            tgCalls = [];
            await handleCallback(makeCallback(suA!), env, "bot.example.com");
            expect(await subSvc.getSubscription(longId)).toBeNull();
            expect(longSub.id).toBeTruthy();
        });

        it("preserves existing downloadedEpisodes and applies episodeOffset on re-subscribe across all 4 entry points", async () => {
            const env = createEnv();
            const storage = new StorageService(env.CONFIG_KV);
            const subSvc = new SubscriptionService(env.CONFIG_KV);
            await storage.saveUserConfig({
                cookie: "UID=ok",
                anime_root_cid: "100",
                anime_root_path: "/Anime",
                updated_at: new Date().toISOString(),
            });

            await subSvc.addSubscription({
                animeName: "OffsetShow",
                officialTitle: "偏移番剧",
                subgroup: "LoliHouse",
                season: 2,
                targetCid: "cid-offset-2",
                targetPath: "/Anime/偏移番剧/Season 2/",
                downloadedEpisodes: [1, 2, 3],
                episodeOffset: 12,
                source: "mikan",
                status: "active",
            });

            vi.spyOn(U115Client.prototype, "ensureAnimeDir").mockResolvedValue("cid-offset-2");
            const scanSpy = vi.spyOn(U115Client.prototype, "scanSeasonEpisodes").mockResolvedValue([4]);

            // 1) sub_q: with pushedEpisodes=[5]
            const subQActionId = await storage.saveActionSession({
                cid: "cid-offset-2",
                animeName: "OffsetShow",
                officialTitle: "偏移番剧",
                season: 2,
                subgroup: "ANi",
                pushedEpisodes: [5],
            });
            await handleCallback(makeCallback(`sub_q:${subQActionId}`), env, "bot.example.com");
            expect(scanSpy).toHaveBeenLastCalledWith("cid-offset-2", 12);
            expect((await subSvc.getSubscription("偏移番剧", 2))?.downloadedEpisodes).toEqual([1, 2, 3, 4, 5]);

            // 2) sub_cls: with subset scan [6]
            scanSpy.mockResolvedValueOnce([6]);
            const session = await SearchSessionService.saveSession(env.CONFIG_KV, {
                animeName: "OffsetShow",
                officialTitle: "偏移番剧",
                season: 2,
                clusters: [
                    {
                        clusterId: "c0",
                        groupName: "ANi",
                        quality: "1080p",
                        lang: "简日双语",
                        isBatch: false,
                        episodeCount: 1,
                        totalSizeFormatted: "500 MB",
                        releases: [makeRelease({ group: "ANi", episodes: [6] })],
                    },
                ],
            });
            await handleCallback(makeCallback(`sub_cls:${session.sessionId}:c0`), env, "bot.example.com");
            expect(scanSpy).toHaveBeenLastCalledWith("cid-offset-2", 12);
            expect((await subSvc.getSubscription("偏移番剧", 2))?.downloadedEpisodes).toEqual([1, 2, 3, 4, 5, 6]);

            // 3) sw_a: wizard confirm with subset scan [7]
            scanSpy.mockResolvedValueOnce([7]);
            const wizId = await storage.saveActionSession({
                query: "OffsetShow",
                candidates: [
                    {
                        subjectId: 999,
                        name: "OffsetShow",
                        nameCn: "偏移番剧",
                        officialTitle: "偏移番剧",
                        season: 2,
                    },
                ],
                selectedCandidateIdx: 0,
                clusters: [],
                createdAt: Date.now(),
            });
            await handleCallback(makeCallback(`sw_a:${wizId}`), env, "bot.example.com");
            expect(scanSpy).toHaveBeenLastCalledWith("cid-offset-2", 12);
            expect((await subSvc.getSubscription("偏移番剧", 2))?.downloadedEpisodes).toEqual([1, 2, 3, 4, 5, 6, 7]);

            // 4) /sub fast-subscribe with subset scan [8]
            vi.spyOn(BangumiService, "searchAnimeCandidates").mockResolvedValueOnce([
                {
                    subjectId: 999,
                    name: "OffsetShow",
                    nameCn: "偏移番剧",
                    officialTitle: "偏移番剧",
                    season: 2,
                },
            ]);
            scanSpy.mockResolvedValueOnce([8]);
            await handleMessage(makeMessage("/sub 偏移番剧 喵萌奶茶屋"), env, "bot.example.com");
            expect(scanSpy).toHaveBeenLastCalledWith("cid-offset-2", 12);
            expect((await subSvc.getSubscription("偏移番剧", 2))?.downloadedEpisodes).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        });

        it("avoids contradictory completion messages when 115 cookie is missing or expired in sc:, check_subs_now, and /checksub", async () => {
            const env = createEnv();
            const storage = new StorageService(env.CONFIG_KV);
            const subSvc = new SubscriptionService(env.CONFIG_KV);
            const sub = await subSvc.addSubscription({
                animeName: "GuardShow",
                officialTitle: "门禁番剧",
                season: 1,
                targetCid: "cid-guard",
                targetPath: "/Anime/GuardShow/Season 1/",
                downloadedEpisodes: [],
                source: "auto",
                status: "active",
            });

            // A) Missing cookie -> alerts/prompts login without calling runCheck
            const runCheckSpy = vi.spyOn(SubscriptionScheduler, "runCheck");

            tgCalls = [];
            await handleCallback(makeCallback(`sc:${sub.id}`), env, "bot.example.com");
            expect(runCheckSpy).not.toHaveBeenCalled();
            expect(tgCalls.find((c) => c.method === "answerCallbackQuery")?.body.show_alert).toBe(true);
            expect(tgCalls.some((c) => c.method === "sendMessage")).toBe(false);

            tgCalls = [];
            await handleCallback(makeCallback("check_subs_now"), env, "bot.example.com");
            expect(runCheckSpy).not.toHaveBeenCalled();
            expect(tgCalls.find((c) => c.method === "answerCallbackQuery")?.body.show_alert).toBe(true);
            expect(tgCalls.some((c) => c.method === "sendMessage")).toBe(false);

            tgCalls = [];
            await handleMessage(makeMessage("/checksub"), env, "bot.example.com");
            expect(runCheckSpy).not.toHaveBeenCalled();
            expect(String(tgCalls[0]?.body.text)).toContain("/login");

            // B) Cookie exists but expired -> runCheck returns total: 0 while subs exist => no contradictory summary
            await storage.saveUserConfig({
                cookie: "UID=expired",
                updated_at: new Date().toISOString(),
            });
            runCheckSpy.mockResolvedValue({
                total: 0,
                checked: 0,
                updated: 0,
                newEpisodesCount: 0,
                details: [],
            });

            tgCalls = [];
            await handleCallback(makeCallback(`sc:${sub.id}`), env, "bot.example.com");
            expect(tgCalls.some((c) => String(c.body.text || "").includes("暂无新剧集"))).toBe(false);
            expect(tgCalls.some((c) => c.method === "editMessageText")).toBe(false);

            tgCalls = [];
            await handleCallback(makeCallback("check_subs_now"), env, "bot.example.com");
            expect(tgCalls.some((c) => String(c.body.text || "").includes("追更巡检完成"))).toBe(false);

            tgCalls = [];
            await handleMessage(makeMessage("/checksub"), env, "bot.example.com");
            expect(tgCalls.some((c) => String(c.body.text || "").includes("追更巡检完成"))).toBe(false);
        });
    });
});

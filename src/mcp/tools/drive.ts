import { DEFAULT_DIRECT_DOWNLOAD_DIR } from "../../config/constants";
import {
  analyzeOfflinePushResult,
  extractInfoHashFromCleanMagnet,
} from "../../handlers/magnetShared";
import { getPlayDomain } from "../../handlers/stream";
import { BangumiService } from "../../services/bangumi";
import { StorageService } from "../../services/storage";
import { SubscriptionService } from "../../services/subscription";
import { U115Client, sanitizeDriveName } from "../../services/u115";
import { extractExplicitSeason, isTaskMatchingAnime } from "../../services/u115/organize";
import type {
  AnimeSubscription,
  McpRegisteredTool,
  SourceType,
  UserConfig,
} from "../../types";
import { cleanMagnet, extractMagnetDn } from "../../utils/parser";
import { generateStreamToken } from "../../utils/security";

const VALID_SOURCES: ReadonlySet<SourceType> = new Set(["auto", "mikan", "dmhy"]);
const NORMALIZED_MAGNET_REGEX = /^magnet:\?xt=urn:btih:[a-f0-9]{40}$/i;

function asOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asOptionalFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function normalizeWorkerDomain(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return trimmed
    .replace(/^https?:\/\//i, "")
    .split("/")[0]
    .trim();
}

function buildSeasonPath(
  rootPath: string | undefined,
  officialTitle: string,
  season: number
): string {
  const safeRoot = (rootPath || "/").trim().replace(/\/+$/, "");
  const folderName = sanitizeDriveName(officialTitle) || officialTitle;
  const seasonLabel = `Season ${String(season).padStart(2, "0")}`;
  return safeRoot ? `${safeRoot}/${folderName}/${seasonLabel}` : `/${folderName}/${seasonLabel}`;
}

function notAuthenticatedResult() {
  return {
    isError: true,
    data: {
      error: "115_NOT_AUTHENTICATED",
      message: "请先通过 drive_status_and_auth 完成 115 扫码登录",
    },
  };
}

function findAllMatchingSubscriptions(
  allSubs: AnimeSubscription[],
  subscriptionId?: string,
  animeName?: string,
  season?: number
): AnimeSubscription[] {
  const matches: AnimeSubscription[] = [];
  const seenIds = new Set<string>();
  const lowerName = animeName?.trim().toLowerCase();

  for (const sub of allSubs) {
    if (season !== undefined && sub.season !== season) continue;

    let hit = false;
    if (subscriptionId && sub.id === subscriptionId) {
      hit = true;
    } else if (lowerName) {
      const names = [sub.animeName, sub.officialTitle, sub.japaneseName];
      hit = names.some((n) => typeof n === "string" && n.trim().toLowerCase() === lowerName);
    }

    if (hit && !seenIds.has(sub.id)) {
      seenIds.add(sub.id);
      matches.push(sub);
    }
  }

  return matches;
}

function mergeSortedUniqueEpisodes(a: number[], b: number[]): number[] {
  const merged = new Set<number>();
  for (const ep of a) {
    if (typeof ep === "number" && Number.isFinite(ep)) merged.add(ep);
  }
  for (const ep of b) {
    if (typeof ep === "number" && Number.isFinite(ep)) merged.add(ep);
  }
  return Array.from(merged).sort((x, y) => x - y);
}

async function buildSignedPlayUrl(
  video: { pickcode: string; name: string },
  env: Parameters<McpRegisteredTool["handler"]>[1]["env"],
  config: UserConfig,
  detectedHost: string
): Promise<string | undefined> {
  const streamSecret = env.STREAM_SECRET || env.TG_BOT_TOKEN;
  const playDomain = getPlayDomain(env, config, detectedHost);
  if (!streamSecret || !playDomain || !video.pickcode) {
    return undefined;
  }
  const token = await generateStreamToken(video.pickcode, streamSecret);
  return `https://${playDomain}/play?p=${encodeURIComponent(video.pickcode)}&sign=${encodeURIComponent(token)}&n=${encodeURIComponent(video.name)}`;
}

export function getDriveTools(): McpRegisteredTool[] {
  const downloadEpisodes: McpRegisteredTool = {
    definition: {
      name: "download_episodes",
      description:
        "向 115 离线队列推送一条或多条磁力链接（自动完成 Base32->40 位 Hex SHA1 校验，不阻塞等待），单任务已完成时可选清洗杂鱼并生成签名播放直链。",
      inputSchema: {
        type: "object",
        properties: {
          magnets: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
            description: "磁力链接数组（先提取 dn 再规范化为 40 位 Hex SHA1）。",
          },
          targetMode: {
            type: "string",
            enum: ["anime", "magnet"],
            default: "anime",
            description: "保存模式：anime（番剧季度目录）或 magnet（磁力直下目录）。",
          },
          animeName: {
            type: "string",
            description: "targetMode 为 anime 时必填，用于定位或创建番剧季度目录。",
          },
          season: {
            type: "integer",
            minimum: 1,
            description: "可选季数。",
          },
          checkCompletion: {
            type: "boolean",
            default: true,
            description: "单条磁力推送成功后是否立即检查一次秒传完成状态。",
          },
        },
        required: ["magnets"],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      const storage = new StorageService(ctx.env.CONFIG_KV);
      const config = await storage.getUserConfig();
      if (!config?.cookie) {
        return notAuthenticatedResult();
      }

      const rawMagnets = Array.isArray(args.magnets) ? args.magnets : [];
      const cleanMagnets: string[] = [];
      const magnetNames: Array<string | undefined> = [];
      const invalidMagnets: string[] = [];

      for (const item of rawMagnets) {
        if (typeof item !== "string") continue;
        const raw = item.trim();
        if (!raw) continue;
        // CRITICAL: extract dn BEFORE cleanMagnet strips query parameters
        const dn = extractMagnetDn(raw);
        const cleaned = cleanMagnet(raw);
        if (NORMALIZED_MAGNET_REGEX.test(cleaned)) {
          cleanMagnets.push(cleaned);
          magnetNames.push(dn);
        } else {
          invalidMagnets.push(raw);
        }
      }

      if (cleanMagnets.length === 0) {
        return {
          isError: true,
          data: {
            error: "INVALID_MAGNETS",
            message: "未检测到任何有效的 40 位 Hex SHA1（或可转换 Base32）磁力链接",
            invalidMagnets,
          },
        };
      }

      const targetMode = asOptionalString(args.targetMode) === "magnet" ? "magnet" : "anime";
      const animeName = asOptionalString(args.animeName);
      const seasonArg = asOptionalFiniteNumber(args.season);
      const explicitSeason =
        seasonArg !== undefined && seasonArg >= 1 ? Math.floor(seasonArg) : undefined;
      const client = new U115Client(config.cookie);
      const rootCid = config.anime_root_cid || "0";

      let targetCid: string;
      let targetPath: string;

      if (targetMode === "anime") {
        if (!animeName) {
          return {
            isError: true,
            data: {
              error: "INVALID_ARGUMENT",
              message: "targetMode 为 anime 时必须提供 animeName",
            },
          };
        }

        const subService = new SubscriptionService(ctx.env.CONFIG_KV);
        const existingSub = await subService.getSubscription(animeName, explicitSeason);
        if (existingSub && existingSub.targetCid && existingSub.targetCid !== "0") {
          targetCid = existingSub.targetCid;
          targetPath =
            existingSub.targetPath ||
            buildSeasonPath(config.anime_root_path, existingSub.officialTitle, existingSub.season);
        } else {
          let officialTitle = animeName;
          let resolvedSeason = explicitSeason ?? extractExplicitSeason(animeName) ?? 1;
          const bgmMeta = await BangumiService.matchAnime(animeName, ctx.env.CONFIG_KV);
          if (bgmMeta) {
            officialTitle = bgmMeta.officialTitle;
            if (explicitSeason === undefined) {
              resolvedSeason = bgmMeta.season;
            }
          }
          targetCid = await client.ensureAnimeDir(officialTitle, resolvedSeason, rootCid);
          if (!targetCid || targetCid === "0") {
            return {
              isError: true,
              data: {
                error: "INVALID_TARGET_CID",
                message: "无法创建或定位有效的 115 番剧季度目录（拒绝写入根目录 CID 0）",
              },
            };
          }
          targetPath = buildSeasonPath(config.anime_root_path, officialTitle, resolvedSeason);
        }
      } else {
        if (config.magnet_root_cid && config.magnet_root_cid !== "0") {
          targetCid = config.magnet_root_cid;
          targetPath = config.magnet_root_path || `/${DEFAULT_DIRECT_DOWNLOAD_DIR}`;
        } else {
          const dir = await client.ensureDirectDownloadDir(rootCid, DEFAULT_DIRECT_DOWNLOAD_DIR);
          targetCid = dir.cid;
          targetPath = dir.path;
        }
      }

      const pushRes = await client.addOfflineTasks(cleanMagnets, targetCid);
      const hashes = cleanMagnets
        .map((m) => extractInfoHashFromCleanMagnet(m))
        .filter(Boolean);
      const analysis = analyzeOfflinePushResult(pushRes, cleanMagnets.length);

      let singleTaskInfo:
        | Awaited<ReturnType<U115Client["findTaskVideoFile"]>>
        | undefined;
      let cleanStats:
        | Awaited<ReturnType<U115Client["cleanJunkAndEmptyFolders"]>>
        | undefined;
      let playUrl: string | undefined;

      if (
        analysis.overallOk &&
        args.checkCompletion !== false &&
        cleanMagnets.length === 1 &&
        hashes[0]
      ) {
        singleTaskInfo = await client.findTaskVideoFile(hashes[0], targetCid, magnetNames[0]);
        if (singleTaskInfo.status === "completed") {
          cleanStats = await client.cleanJunkAndEmptyFolders(
            singleTaskInfo.taskFolderCid || targetCid
          );
          if (singleTaskInfo.video?.pickcode) {
            playUrl = await buildSignedPlayUrl(
              singleTaskInfo.video,
              ctx.env,
              config,
              ctx.detectedHost
            );
          }
        }
      }

      return {
        isError: !analysis.overallOk,
        data: {
          ok: analysis.overallOk,
          targetCid,
          targetPath,
          submittedCount: cleanMagnets.length,
          invalidMagnets,
          analysis,
          hashes,
          ...(singleTaskInfo ? { singleTaskInfo } : {}),
          ...(cleanStats ? { cleanStats } : {}),
          ...(playUrl ? { playUrl } : {}),
        },
      };
    },
  };

  const offlineTasksStatus: McpRegisteredTool = {
    definition: {
      name: "offline_tasks_status",
      description:
        "查询 115 离线下载任务列表与状态；指定 hash 且已完成时可自动定位主视频并生成签名播放直链。",
      inputSchema: {
        type: "object",
        properties: {
          hash: { type: "string", description: "按 40 位 info_hash 筛选单个任务。" },
          statusFilter: {
            type: "string",
            enum: ["all", "downloading", "completed", "failed"],
            default: "all",
            description: "任务状态筛选。",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 100,
            default: 20,
            description: "返回数量上限 (1..100)。",
          },
        },
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
      },
    },
    handler: async (args, ctx) => {
      const storage = new StorageService(ctx.env.CONFIG_KV);
      const config = await storage.getUserConfig();
      if (!config?.cookie) {
        return notAuthenticatedResult();
      }

      const hashFilter = asOptionalString(args.hash)?.toLowerCase();
      const statusFilter = asOptionalString(args.statusFilter) || "all";
      const rawLimit = asOptionalFiniteNumber(args.limit);
      const limit = rawLimit !== undefined ? Math.max(1, Math.min(100, Math.floor(rawLimit))) : 20;

      const client = new U115Client(config.cookie);
      const rawTasks = await client.getOfflineTasks();

      const mapped = rawTasks.map((t: any) => {
        const percentDone = typeof t?.percentDone === "number" ? t.percentDone : 0;
        let state: "completed" | "failed" | "downloading";
        if (t?.status === 2 || percentDone === 100) {
          state = "completed";
        } else if (t?.status === -1) {
          state = "failed";
        } else {
          state = "downloading";
        }
        return {
          raw: t,
          hash: t?.info_hash ? String(t.info_hash).toLowerCase() : "",
          name: String(t?.name || ""),
          status: state,
          percentDone,
          cid: t?.cid ? String(t.cid) : undefined,
          fileId: t?.file_id ? String(t.file_id) : undefined,
          size: typeof t?.size === "number" ? t.size : undefined,
          errorMsg: t?.error_msg ? String(t.error_msg) : undefined,
        };
      });

      const filtered = mapped.filter((t) => {
        if (hashFilter && t.hash !== hashFilter) return false;
        if (statusFilter !== "all" && t.status !== statusFilter) return false;
        return true;
      });

      const sliced = filtered.slice(0, limit);
      const tasks = sliced.map(({ raw: _raw, ...rest }) => rest);

      let taskVideoInfo:
        | Awaited<ReturnType<U115Client["findTaskVideoFile"]>>
        | undefined;
      let playUrl: string | undefined;

      if (hashFilter) {
        const matchedCompleted = sliced.find(
          (t) => t.hash === hashFilter && t.status === "completed"
        );
        if (matchedCompleted) {
          const searchCid =
            matchedCompleted.cid || config.magnet_root_cid || config.anime_root_cid || "0";
          taskVideoInfo = await client.findTaskVideoFile(
            hashFilter,
            searchCid,
            matchedCompleted.name
          );
          if (taskVideoInfo.video?.pickcode) {
            playUrl = await buildSignedPlayUrl(
              taskVideoInfo.video,
              ctx.env,
              config,
              ctx.detectedHost
            );
          }
        }
      }

      return {
        data: {
          totalMatched: filtered.length,
          returned: tasks.length,
          tasks,
          ...(taskVideoInfo ? { taskVideoInfo } : {}),
          ...(playUrl ? { playUrl } : {}),
        },
      };
    },
  };

  const libraryOrganize: McpRegisteredTool = {
    definition: {
      name: "library_organize",
      description:
        "整理指定番剧的 115 季度目录：递归展平子目录、清除杂鱼与空目录、按 Emby/Infuse 规范重命名，并在关联订阅时同步已下载集数与清理待整理队列。",
      inputSchema: {
        type: "object",
        properties: {
          animeName: { type: "string", description: "番剧名称。" },
          subscriptionId: { type: "string", description: "关联订阅 ID（优先）。" },
          season: { type: "integer", minimum: 1, description: "季数。" },
          episodeOffset: { type: "integer", description: "绝对集数偏移量。" },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      const storage = new StorageService(ctx.env.CONFIG_KV);
      const config = await storage.getUserConfig();
      if (!config?.cookie) {
        return notAuthenticatedResult();
      }

      const subscriptionId = asOptionalString(args.subscriptionId);
      const animeName = asOptionalString(args.animeName);
      const seasonArg = asOptionalFiniteNumber(args.season);
      const explicitSeason =
        seasonArg !== undefined && seasonArg >= 1 ? Math.floor(seasonArg) : undefined;
      const offsetArg = asOptionalFiniteNumber(args.episodeOffset);
      const explicitOffset = offsetArg !== undefined ? Math.trunc(offsetArg) : undefined;

      if (!subscriptionId && !animeName) {
        return {
          isError: true,
          data: {
            error: "INVALID_ARGUMENT",
            message: "请提供 subscriptionId 或 animeName",
          },
        };
      }

      const subService = new SubscriptionService(ctx.env.CONFIG_KV);
      const linkedSub = await subService.getSubscription(
        subscriptionId || animeName!,
        explicitSeason
      );

      let animeNameArg = animeName || linkedSub?.officialTitle || linkedSub?.animeName;
      if (!animeNameArg) {
        return {
          isError: true,
          data: {
            error: "NOT_FOUND",
            message: `未找到订阅 ${subscriptionId}`,
          },
        };
      }

      let explicitOfficialTitle = linkedSub?.officialTitle;
      let effectiveSeason =
        explicitSeason ?? linkedSub?.season ?? extractExplicitSeason(animeNameArg) ?? 1;

      if (!linkedSub) {
        const bgmMeta = await BangumiService.matchAnime(animeNameArg, ctx.env.CONFIG_KV);
        if (bgmMeta) {
          explicitOfficialTitle = bgmMeta.officialTitle;
          if (explicitSeason === undefined) {
            effectiveSeason = bgmMeta.season;
          }
        }
      }

      const effectiveOffset = explicitOffset ?? linkedSub?.episodeOffset ?? 0;
      const rootCid = config.anime_root_cid || "0";

      // Never pass root CID "0" as an explicit target; leave undefined so organizeSeasonDir resolves/creates the anime season folder (and rejects CID "0" downstream).
      const explicitTargetCid =
        linkedSub?.targetCid && linkedSub.targetCid !== "0" ? linkedSub.targetCid : undefined;

      const client = new U115Client(config.cookie);
      const organizeResult = await client.organizeSeasonDir(
        animeNameArg,
        effectiveSeason,
        explicitTargetCid,
        rootCid,
        explicitOfficialTitle,
        effectiveOffset
      );

      let syncedEpisodes: number[] | undefined;
      if (linkedSub) {
        const subTargetCid = explicitTargetCid;
        if (subTargetCid && subTargetCid !== "0") {
          try {
            const scanned = await client.scanSeasonEpisodes(subTargetCid, effectiveOffset);
            syncedEpisodes = mergeSortedUniqueEpisodes(linkedSub.downloadedEpisodes, scanned);
          } catch (err) {
            console.warn("[MCP library_organize] Failed to rescan season episodes:", err);
            syncedEpisodes = linkedSub.downloadedEpisodes;
          }
        }
        const remainingPending = (linkedSub.pendingOrganize || []).filter(
          (item) => item.failed === true
        );
        await subService.updateSubscriptionProgress(linkedSub.id, {
          ...(syncedEpisodes ? { downloadedEpisodes: syncedEpisodes } : {}),
          pendingOrganize: remainingPending,
        });
      }

      return {
        data: {
          ...organizeResult,
          ...(linkedSub ? { subscriptionId: linkedSub.id } : {}),
          ...(syncedEpisodes ? { downloadedEpisodes: syncedEpisodes } : {}),
        },
      };
    },
  };

  const libraryDeleteAnime: McpRegisteredTool = {
    definition: {
      name: "library_delete_anime",
      description:
        "删除番剧 115 目录（移入回收站）、取消关联离线任务并移除追更订阅。强制两步确认：默认 confirm=false 仅执行 Dry-Run 预览，必须经用户明确确认后才可传 confirm=true。",
      inputSchema: {
        type: "object",
        properties: {
          animeName: { type: "string", description: "番剧名称。" },
          subscriptionId: { type: "string", description: "订阅 ID。" },
          season: { type: "integer", minimum: 1, description: "可选季数。" },
          confirm: {
            type: "boolean",
            default: false,
            description: "危险操作开关：false（默认）仅预览，true 才实际执行删除。",
          },
        },
        additionalProperties: false,
      },
      annotations: {
        destructiveHint: true,
      },
    },
    handler: async (args, ctx) => {
      const subscriptionId = asOptionalString(args.subscriptionId);
      const animeName = asOptionalString(args.animeName);
      const seasonArg = asOptionalFiniteNumber(args.season);
      const explicitSeason =
        seasonArg !== undefined && seasonArg >= 1 ? Math.floor(seasonArg) : undefined;
      const confirm = args.confirm === true;

      if (!subscriptionId && !animeName) {
        return {
          isError: true,
          data: {
            error: "INVALID_ARGUMENT",
            message: "请提供 subscriptionId 或 animeName",
          },
        };
      }

      const storage = new StorageService(ctx.env.CONFIG_KV);
      const subService = new SubscriptionService(ctx.env.CONFIG_KV);
      const [config, allSubs] = await Promise.all([
        storage.getUserConfig(),
        subService.getAllSubscriptions(),
      ]);

      const matchedSubs = findAllMatchingSubscriptions(
        allSubs,
        subscriptionId,
        animeName,
        explicitSeason
      );

      const primarySub = matchedSubs[0];
      const officialTitle = primarySub?.officialTitle || animeName || subscriptionId || "";
      const resolvedSeason =
        explicitSeason ??
        primarySub?.season ??
        (animeName ? extractExplicitSeason(animeName) ?? undefined : undefined);

      // Mandatory Two-Step Guard: Dry-Run when confirm !== true
      if (!confirm) {
        let matchedOfflineTasksCount = 0;
        if (config?.cookie) {
          try {
            const client = new U115Client(config.cookie);
            const tasks = await client.getOfflineTasks();
            const candidates: Array<string | undefined> = [animeName, officialTitle];
            for (const s of matchedSubs) {
              candidates.push(s.animeName, s.officialTitle, s.japaneseName);
            }
            matchedOfflineTasksCount = tasks.filter((t: any) =>
              isTaskMatchingAnime(String(t?.name || ""), candidates, resolvedSeason)
            ).length;
          } catch (err) {
            console.warn("[MCP library_delete_anime] Dry-run offline task inspection failed:", err);
          }
        }

        return {
          data: {
            confirmed: false,
            dryRun: true,
            preview: {
              officialTitle,
              season: resolvedSeason ?? null,
              matchedSubscriptions: matchedSubs.map((s) => ({
                id: s.id,
                officialTitle: s.officialTitle,
                season: s.season,
                targetPath: s.targetPath,
                status: s.status,
              })),
              matchedOfflineTasksCount,
              warning:
                "Pass confirm: true only after explicit user approval to permanently move the 115 folder to recycle bin, cancel tasks, and remove subscriptions.",
            },
          },
        };
      }

      if (!config?.cookie) {
        return notAuthenticatedResult();
      }

      const client = new U115Client(config.cookie);
      const rootCid = config.anime_root_cid || "0";
      const targetName = primarySub?.officialTitle || animeName || officialTitle;
      const explicitCid =
        matchedSubs.length === 1 && primarySub?.targetCid && primarySub.targetCid !== "0"
          ? primarySub.targetCid
          : undefined;

      const deleteResult = await client.deleteAnimeAndTasks(targetName, rootCid, explicitCid);

      let removedSubscriptionsCount = 0;
      for (const s of matchedSubs) {
        const ok = await subService.removeSubscription(s.id);
        if (ok) removedSubscriptionsCount += 1;
      }

      return {
        data: {
          confirmed: true,
          deletedFolder: deleteResult.deletedFolder,
          deletedTasksCount: deleteResult.deletedTasksCount,
          removedSubscriptionsCount,
          officialTitle: deleteResult.officialTitle,
        },
      };
    },
  };

  const driveStatusAndAuth: McpRegisteredTool = {
    definition: {
      name: "drive_status_and_auth",
      description:
        "检查 115 登录状态与安全配置摘要，或发起/轮询 115 手机 App 扫码登录（绝不返回 Cookie）。",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["status", "start_qr_login", "poll_qr_login"],
            default: "status",
            description: "执行动作。",
          },
          uid: {
            type: "string",
            description: "poll_qr_login 时必填的扫码会话 UID。",
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      const action = asOptionalString(args.action) || "status";
      const storage = new StorageService(ctx.env.CONFIG_KV);

      if (action === "status") {
        const subService = new SubscriptionService(ctx.env.CONFIG_KV);
        const [config, activeSubs] = await Promise.all([
          storage.getUserConfig(),
          subService.getActiveSubscriptions(),
        ]);

        let authenticated = false;
        let userName: string | null = config?.user_name || null;

        if (config?.cookie) {
          const client = new U115Client(config.cookie);
          const userInfo = await client.getUserInfo();
          if (userInfo) {
            authenticated = true;
            userName = userInfo.user_name || userName;
          }
        }

        return {
          data: {
            authenticated,
            userName,
            animeRootPath: config?.anime_root_path || "/",
            magnetRootPath: config?.magnet_root_path || null,
            preferredSource: config?.preferred_source || "auto",
            workerDomain: config?.worker_domain || ctx.env.WORKER_DOMAIN || null,
            activeSubscriptionsCount: activeSubs.length,
          },
        };
      }

      if (action === "start_qr_login") {
        const token = await U115Client.requestQrToken();
        if (!token) {
          return {
            isError: true,
            data: {
              error: "QR_TOKEN_FAILED",
              message: "请求 115 登录二维码失败，请稍后重试",
            },
          };
        }

        await storage.saveLoginSession({
          uid: token.uid,
          time: token.time,
          sign: token.sign,
          created_at: Date.now(),
        });

        return {
          data: {
            uid: token.uid,
            qrImageUrl: U115Client.getQrImageUrl(token.uid),
            expiresInSeconds: 300,
            instructions:
              "请使用 115 手机 App 扫描 qrImageUrl 对应的二维码并点击确认登录，然后携带该 uid 调用 poll_qr_login。",
          },
        };
      }

      if (action === "poll_qr_login") {
        const uid = asOptionalString(args.uid);
        if (!uid) {
          return {
            isError: true,
            data: {
              error: "INVALID_ARGUMENT",
              message: "poll_qr_login 必须提供 uid",
            },
          };
        }

        const session = await storage.getLoginSession(uid);
        if (!session) {
          return {
            data: {
              status: "expired",
              msg: "登录会话不存在或已过期，请重新发起 start_qr_login",
            },
          };
        }

        const qrStatus = await U115Client.getQrStatus(session);
        if (qrStatus.status === 0) {
          return {
            data: {
              status: "waiting_scan",
              msg: qrStatus.msg,
            },
          };
        }
        if (qrStatus.status === 1) {
          return {
            data: {
              status: "scanned_waiting_confirm",
              msg: qrStatus.msg,
            },
          };
        }
        if (qrStatus.status === 2) {
          const loginResult = await U115Client.loginWithQr(uid);
          if (!loginResult) {
            return {
              isError: true,
              data: {
                error: "QR_LOGIN_EXCHANGE_FAILED",
                message: "扫码已确认但换取 115 登录凭证失败，请重试",
              },
            };
          }

          const existingConfig = await storage.getUserConfig();
          await storage.saveUserConfig({
            ...(existingConfig || {}),
            cookie: loginResult.cookie,
            user_name: loginResult.user_name,
            updated_at: new Date().toISOString(),
          });
          await storage.deleteLoginSession(uid);

          return {
            data: {
              status: "authenticated",
              userName: loginResult.user_name,
            },
          };
        }

        await storage.deleteLoginSession(uid);
        return {
          data: {
            status: "expired",
            msg: qrStatus.msg || "二维码已过期或已取消",
          },
        };
      }

      return {
        isError: true,
        data: {
          error: "INVALID_ARGUMENT",
          message: `不支持的 action: ${action}`,
        },
      };
    },
  };

  const driveFolders: McpRegisteredTool = {
    definition: {
      name: "drive_folders",
      description:
        "浏览 115 子目录、设置动漫保存根目录或磁力直下目录，以及更新默认数据源与播放域名。",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["list", "set_anime_root", "set_magnet_root", "set_settings"],
            description: "执行动作。",
          },
          cid: { type: "string", description: "list 操作的父目录 CID，默认 0。" },
          path: { type: "string", description: "set_anime_root / set_magnet_root 的目标路径。" },
          preferredSource: {
            type: "string",
            enum: ["auto", "mikan", "dmhy"],
            description: "set_settings 的默认资源检索源。",
          },
          workerDomain: {
            type: "string",
            description: "set_settings 的播放域名；传空字符串清除自定义域名。",
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      const action = asOptionalString(args.action);
      const storage = new StorageService(ctx.env.CONFIG_KV);
      const config = await storage.getUserConfig();

      if (action === "list") {
        if (!config?.cookie) {
          return notAuthenticatedResult();
        }
        const cid = asOptionalString(args.cid) || "0";
        const client = new U115Client(config.cookie);
        const result = await client.listSubFolders(cid);
        return {
          data: result,
        };
      }

      if (action === "set_anime_root" || action === "set_magnet_root") {
        if (!config?.cookie) {
          return notAuthenticatedResult();
        }
        const path = asOptionalString(args.path);
        if (!path) {
          return {
            isError: true,
            data: {
              error: "INVALID_ARGUMENT",
              message: `${action} 必须提供非空 path`,
            },
          };
        }

        const client = new U115Client(config.cookie);
        const resolved = await client.resolvePathToCid(path);
        const updated: UserConfig = {
          ...config,
          ...(action === "set_anime_root"
            ? { anime_root_cid: resolved.cid, anime_root_path: resolved.path }
            : { magnet_root_cid: resolved.cid, magnet_root_path: resolved.path }),
          updated_at: new Date().toISOString(),
        };
        await storage.saveUserConfig(updated);

        return {
          data: {
            action,
            cid: resolved.cid,
            path: resolved.path,
            animeRootPath: updated.anime_root_path || "/",
            magnetRootPath: updated.magnet_root_path || null,
          },
        };
      }

      if (action === "set_settings") {
        const next: UserConfig = {
          ...(config || { cookie: "", updated_at: new Date().toISOString() }),
          updated_at: new Date().toISOString(),
        };

        if (Object.prototype.hasOwnProperty.call(args, "preferredSource")) {
          const rawSource = asOptionalString(args.preferredSource);
          if (!rawSource || !VALID_SOURCES.has(rawSource as SourceType)) {
            return {
              isError: true,
              data: {
                error: "INVALID_ARGUMENT",
                message: `无效的 preferredSource: ${String(args.preferredSource)}`,
              },
            };
          }
          next.preferred_source = rawSource as SourceType;
        }

        if (Object.prototype.hasOwnProperty.call(args, "workerDomain")) {
          if (typeof args.workerDomain !== "string") {
            return {
              isError: true,
              data: {
                error: "INVALID_ARGUMENT",
                message: "workerDomain 必须是字符串",
              },
            };
          }
          const normalized = normalizeWorkerDomain(args.workerDomain);
          if (normalized) {
            next.worker_domain = normalized;
          } else {
            delete next.worker_domain;
          }
        }

        await storage.saveUserConfig(next);
        return {
          data: {
            preferredSource: next.preferred_source || "auto",
            workerDomain: next.worker_domain || null,
            animeRootPath: next.anime_root_path || "/",
            magnetRootPath: next.magnet_root_path || null,
          },
        };
      }

      return {
        isError: true,
        data: {
          error: "INVALID_ARGUMENT",
          message: `不支持的 action: ${String(args.action)}`,
        },
      };
    },
  };

  return [
    downloadEpisodes,
    offlineTasksStatus,
    libraryOrganize,
    libraryDeleteAnime,
    driveStatusAndAuth,
    driveFolders,
  ];
}

import { DEFAULT_DIRECT_DOWNLOAD_DIR, KV_KEYS } from "../../config/constants";
import {
  analyzeOfflinePushResult,
  extractInfoHashFromCleanMagnet,
} from "../../handlers/magnetShared";
import { getPlayDomain } from "../../handlers/stream";
import { BangumiService } from "../../services/bangumi";
import {
  type AnimeDeletePlan,
  areDeletePlansEqual,
  buildAnimeSeasonPath,
  buildDeletePlanRequestKey,
  mergeSortedUniqueEpisodes,
  reconcilePendingOrganizeAfterScan,
  resolveAnimeDeletePlan,
  resolveSubscriptionTarget,
} from "../../services/libraryRules";
import { StorageService } from "../../services/storage";
import { SubscriptionService } from "../../services/subscription";
import { U115Client } from "../../services/u115";
import { extractExplicitSeason } from "../../services/u115/organize";
import type {
  McpRegisteredTool,
  SourceType,
  UserConfig,
} from "../../types";
import { cleanMagnet, extractMagnetDn } from "../../utils/parser";
import { generateStreamToken } from "../../utils/security";

const VALID_SOURCES: ReadonlySet<SourceType> = new Set(["auto", "mikan", "dmhy"]);
const NORMALIZED_MAGNET_REGEX = /^magnet:\?xt=urn:btih:[a-f0-9]{40}$/i;
const DELETE_PLAN_TTL_SECONDS = 900; // 15 minutes

interface StoredDeletePlan {
  planId: string;
  requestKey: string;
  request: { subscriptionId?: string; animeName?: string; season?: number };
  plan: AnimeDeletePlan;
  createdAt: string;
}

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

function notAuthenticatedResult() {
  return {
    isError: true,
    data: {
      error: "115_NOT_AUTHENTICATED",
      message: "请先通过 drive_status_and_auth 完成 115 扫码登录",
    },
  };
}

function generateDeletePlanId(): string {
  const ts = Date.now().toString(36).slice(-8);
  let rand = "";
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    rand = Array.from(bytes, (b) => (b % 36).toString(36)).join("");
  } else {
    rand = Math.random().toString(36).slice(2, 8).padEnd(6, "0").slice(0, 6);
  }
  return `dp_${ts}_${rand}`;
}

async function readStoredDeletePlan(
  kv: KVNamespace,
  key: string
): Promise<StoredDeletePlan | null> {
  try {
    const raw = await kv.get(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDeletePlan;
    if (!parsed || typeof parsed !== "object" || !parsed.planId || !parsed.plan) {
      return null;
    }
    return parsed;
  } catch (err) {
    console.warn(`[MCP library_delete_anime] Failed to read stored delete plan (${key}):`, err);
    return null;
  }
}

async function deleteStoredDeletePlanKeys(
  kv: KVNamespace,
  stored: Pick<StoredDeletePlan, "planId" | "requestKey">
): Promise<void> {
  await Promise.all([
    kv.delete(`${KV_KEYS.DELETE_PLAN_PREFIX}${stored.planId}`),
    kv.delete(`${KV_KEYS.DELETE_PLAN_LATEST_PREFIX}${stored.requestKey}`),
  ]);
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
            buildAnimeSeasonPath(
              config.anime_root_path,
              existingSub.officialTitle,
              existingSub.season
            );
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
          targetPath = buildAnimeSeasonPath(config.anime_root_path, officialTitle, resolvedSeason);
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
          const taskFolderCid = singleTaskInfo.taskFolderCid?.trim();
          if (
            taskFolderCid &&
            taskFolderCid !== "0" &&
            taskFolderCid !== targetCid &&
            taskFolderCid !== rootCid
          ) {
            cleanStats = await client.cleanJunkAndEmptyFolders(taskFolderCid);
          }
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

      const subService = new SubscriptionService(ctx.env.CONFIG_KV);
      const allSubs = await subService.getAllSubscriptions();
      const resolution = resolveSubscriptionTarget(allSubs, {
        subscriptionId,
        animeName,
        season: explicitSeason,
      });
      if (!resolution.ok) {
        return {
          isError: true,
          data: {
            error: resolution.error,
            message: resolution.message,
          },
        };
      }
      if (resolution.subscriptions.length > 1) {
        return {
          isError: true,
          data: {
            error: "AMBIGUOUS_SUBSCRIPTION",
            message: "匹配到多个季度的订阅，请指定 season 或 subscriptionId",
          },
        };
      }

      const linkedSub = resolution.subscriptions[0];

      const animeNameArg = animeName || linkedSub?.officialTitle || linkedSub?.animeName;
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
      let pendingOrganizeCount: number | undefined;
      let scanSucceeded: boolean | undefined;
      if (linkedSub) {
        const organizedCid = explicitTargetCid || organizeResult.targetCid;
        scanSucceeded = false;
        let scannedEpisodes: number[] | null = null;
        if (organizedCid && organizedCid !== "0") {
          try {
            scannedEpisodes = await client.scanSeasonEpisodes(
              organizedCid,
              effectiveOffset,
              true
            );
            scanSucceeded = true;
          } catch (err) {
            console.warn("[MCP library_organize] Strict season episode scan failed:", err);
          }
        }
        let offlineTasks: any[] = [];
        try {
          offlineTasks = await client.getOfflineTasks();
        } catch (err) {
          console.warn(
            "[MCP library_organize] Failed to fetch offline tasks for reconciliation:",
            err
          );
        }
        syncedEpisodes =
          scanSucceeded && scannedEpisodes
            ? mergeSortedUniqueEpisodes(linkedSub.downloadedEpisodes, scannedEpisodes)
            : linkedSub.downloadedEpisodes;
        const remainingPending = reconcilePendingOrganizeAfterScan(
          linkedSub.pendingOrganize || [],
          { scanSucceeded, scannedEpisodes, offlineTasks }
        );
        pendingOrganizeCount = remainingPending.length;

        await subService.updateSubscriptionProgress(linkedSub.id, {
          downloadedEpisodes: syncedEpisodes,
          pendingOrganize: remainingPending,
          ...(organizedCid &&
          organizedCid !== "0" &&
          (!linkedSub.targetCid || linkedSub.targetCid === "0")
            ? { targetCid: organizedCid }
            : {}),
        });
      }

      return {
        data: {
          ...organizeResult,
          ...(linkedSub
            ? {
                subscriptionId: linkedSub.id,
                downloadedEpisodes: syncedEpisodes,
                pendingOrganizeCount,
                scanSucceeded,
              }
            : {}),
        },
      };
    },
  };

  const libraryDeleteAnime: McpRegisteredTool = {
    definition: {
      name: "library_delete_anime",
      description:
        "删除番剧 115 目录（移入回收站）、取消关联离线任务并移除追更订阅。强制绑定预览计划的两步确认：默认 confirm=false 执行 Dry-Run 预览并持久化删除计划（返回 planId），经用户明确确认后携带 planId 与 confirm=true 执行；执行前会实时复核目标状态，若发生漂移将返回 PLAN_CHANGED 并中止删除。",
      inputSchema: {
        type: "object",
        properties: {
          animeName: { type: "string", description: "番剧名称。" },
          subscriptionId: { type: "string", description: "订阅 ID。" },
          season: { type: "integer", minimum: 1, description: "可选季数。" },
          planId: {
            type: "string",
            description: "由 confirm=false 预览返回的删除计划 ID（确认执行时推荐传入以绑定计划）。",
          },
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
      const planIdArg = asOptionalString(args.planId);
      const seasonArg = asOptionalFiniteNumber(args.season);
      const explicitSeason =
        seasonArg !== undefined && seasonArg >= 1 ? Math.floor(seasonArg) : undefined;
      const confirm = args.confirm === true;

      if (!confirm && !subscriptionId && !animeName) {
        return {
          isError: true,
          data: {
            error: "INVALID_ARGUMENT",
            message: "请提供 subscriptionId 或 animeName",
          },
        };
      }

      if (confirm && !planIdArg && !subscriptionId && !animeName) {
        return {
          isError: true,
          data: {
            error: "INVALID_ARGUMENT",
            message: "请提供 planId、subscriptionId 或 animeName",
          },
        };
      }

      const storage = new StorageService(ctx.env.CONFIG_KV);
      const subService = new SubscriptionService(ctx.env.CONFIG_KV);
      const [config, allSubs] = await Promise.all([
        storage.getUserConfig(),
        subService.getAllSubscriptions(),
      ]);

      if (!config?.cookie) {
        return notAuthenticatedResult();
      }

      const client = new U115Client(config.cookie);
      const rootCid = config.anime_root_cid || "0";

      // Mandatory Two-Step Guard: Dry-Run when confirm !== true
      if (!confirm) {
        const resolved = await resolveAnimeDeletePlan({
          subscriptionId,
          animeName,
          season: explicitSeason,
          allSubs,
          rootCid,
          rootPath: config.anime_root_path,
          client,
          kv: ctx.env.CONFIG_KV,
        });
        if (!resolved.ok) {
          return {
            isError: true,
            data: {
              error: resolved.error,
              message: resolved.message,
            },
          };
        }

        const plan = resolved.plan;
        const planId = generateDeletePlanId();
        const request: StoredDeletePlan["request"] = {
          ...(subscriptionId ? { subscriptionId } : {}),
          ...(animeName ? { animeName } : {}),
          ...(explicitSeason !== undefined ? { season: explicitSeason } : {}),
        };
        const requestKey = buildDeletePlanRequestKey(request);
        const storedPlan: StoredDeletePlan = {
          planId,
          requestKey,
          request,
          plan,
          createdAt: new Date().toISOString(),
        };
        const serialized = JSON.stringify(storedPlan);

        await Promise.all([
          ctx.env.CONFIG_KV.put(`${KV_KEYS.DELETE_PLAN_PREFIX}${planId}`, serialized, {
            expirationTtl: DELETE_PLAN_TTL_SECONDS,
          }),
          ctx.env.CONFIG_KV.put(`${KV_KEYS.DELETE_PLAN_LATEST_PREFIX}${requestKey}`, serialized, {
            expirationTtl: DELETE_PLAN_TTL_SECONDS,
          }),
        ]);

        return {
          data: {
            confirmed: false,
            dryRun: true,
            preview: {
              planId,
              officialTitle: plan.officialTitle,
              season: plan.season,
              targetFolderCid: plan.folderCid,
              targetFolderPath: plan.folderPath,
              targetFolderScope: plan.folderScope,
              matchedTaskHashes: plan.taskHashes,
              matchedOfflineTasksCount: plan.taskHashes.length,
              matchedOfflineTasks: plan.taskSummaries,
              matchedSubscriptionIds: plan.subscriptionIds,
              matchedSubscriptions: plan.subscriptions,
              warning:
                "Pass confirm: true (with planId) only after explicit user approval to permanently move the previewed 115 folder to recycle bin, cancel the previewed tasks, and remove the previewed subscriptions.",
            },
          },
        };
      }

      // Confirmed Execution: resolve bound preview plan from KV
      let storedPlan: StoredDeletePlan | null = null;
      if (planIdArg) {
        storedPlan = await readStoredDeletePlan(
          ctx.env.CONFIG_KV,
          `${KV_KEYS.DELETE_PLAN_PREFIX}${planIdArg}`
        );
        if (!storedPlan) {
          return {
            isError: true,
            data: {
              error: "PREVIEW_REQUIRED",
              message: "未找到对应的删除预览计划或计划已过期，请先执行 confirm=false 重新预览。",
            },
          };
        }

        const subscriptionIdMismatch =
          subscriptionId !== undefined && subscriptionId !== storedPlan.request.subscriptionId;
        const animeNameMismatch =
          animeName !== undefined &&
          animeName.toLowerCase() !== storedPlan.request.animeName?.toLowerCase();
        const seasonMismatch =
          explicitSeason !== undefined && explicitSeason !== storedPlan.request.season;

        if (subscriptionIdMismatch || animeNameMismatch || seasonMismatch) {
          return {
            isError: true,
            data: {
              error: "PLAN_MISMATCH",
              message: "确认参数与预览计划不一致，请重新预览确认。",
            },
          };
        }
      } else {
        const requestKey = buildDeletePlanRequestKey({
          subscriptionId,
          animeName,
          season: explicitSeason,
        });
        storedPlan = await readStoredDeletePlan(
          ctx.env.CONFIG_KV,
          `${KV_KEYS.DELETE_PLAN_LATEST_PREFIX}${requestKey}`
        );
        if (!storedPlan) {
          return {
            isError: true,
            data: {
              error: "PREVIEW_REQUIRED",
              message: "请先执行 confirm=false 预览删除范围，确认后再执行 confirm=true。",
            },
          };
        }
      }

      // Live Drift Check before mutating anything
      const liveResolved = await resolveAnimeDeletePlan({
        subscriptionId: storedPlan.request.subscriptionId,
        animeName: storedPlan.request.animeName,
        season: storedPlan.request.season,
        allSubs,
        rootCid,
        rootPath: config.anime_root_path,
        client,
        kv: ctx.env.CONFIG_KV,
      });
      if (!liveResolved.ok) {
        await deleteStoredDeletePlanKeys(ctx.env.CONFIG_KV, storedPlan);
        return {
          isError: true,
          data: {
            error: liveResolved.error,
            message: liveResolved.message,
          },
        };
      }
      if (!areDeletePlansEqual(storedPlan.plan, liveResolved.plan)) {
        await deleteStoredDeletePlanKeys(ctx.env.CONFIG_KV, storedPlan);
        return {
          isError: true,
          data: {
            error: "PLAN_CHANGED",
            message:
              "删除目标状态自预览后已发生变化，已中止删除，请重新执行 confirm=false 预览确认。",
            previewedPlan: storedPlan.plan,
            currentPlan: liveResolved.plan,
          },
        };
      }

      // Execute ONLY the exact targets approved in storedPlan.plan
      const plan = storedPlan.plan;

      let deletedTasksCount = 0;
      let deletedTaskHashes: string[] = [];
      if (plan.taskHashes.length > 0) {
        const tasksDeleted = await client.deleteOfflineTasks(plan.taskHashes, true);
        if (tasksDeleted) {
          deletedTasksCount = plan.taskHashes.length;
          deletedTaskHashes = [...plan.taskHashes];
        }
      }

      let deletedFolder = false;
      if (plan.folderCid && plan.folderCid !== "0") {
        deletedFolder = await client.deleteFiles([plan.folderCid]);
      }

      let removedSubscriptionsCount = 0;
      const removedSubscriptionIds: string[] = [];
      for (const subId of plan.subscriptionIds) {
        if (await subService.removeSubscription(subId)) {
          removedSubscriptionsCount += 1;
          removedSubscriptionIds.push(subId);
        }
      }

      await deleteStoredDeletePlanKeys(ctx.env.CONFIG_KV, storedPlan);

      return {
        data: {
          confirmed: true,
          planId: storedPlan.planId,
          deletedFolder,
          deletedFolderCid: deletedFolder ? plan.folderCid : null,
          deletedTasksCount,
          deletedTaskHashes,
          removedSubscriptionsCount,
          removedSubscriptionIds,
          officialTitle: plan.officialTitle,
          season: plan.season,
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

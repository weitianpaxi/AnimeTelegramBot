import type {
  AnimeSubscription,
  LangPreference,
  McpRegisteredTool,
  QualityPreference,
  SourceType,
  SubscriptionStatus,
} from "../../types";
import { AgentProfileService } from "../../services/agentProfile";
import { BangumiService } from "../../services/bangumi";
import {
  buildAnimeSeasonPath,
  mergeSortedUniqueEpisodes,
  resolveSubscriptionTarget,
} from "../../services/libraryRules";
import { SubscriptionScheduler } from "../../services/scheduler";
import { StorageService } from "../../services/storage";
import { SubscriptionService, computeWeekdayFromDate } from "../../services/subscription";
import {
  diagnoseSubscriptions,
  formatWeekdayLabel,
  getShanghaiDateParts,
} from "../../services/subscriptionDigest";
import { U115Client } from "../../services/u115";
import { extractExplicitSeason } from "../../services/u115/organize";

const VALID_QUALITIES: ReadonlySet<QualityPreference> = new Set([
  "any",
  "1080p",
  "4K",
  "720p",
]);
const VALID_LANGS: ReadonlySet<LangPreference> = new Set([
  "any",
  "CHS_JP",
  "CHS_CHT",
  "CHS",
  "CHT",
]);
const VALID_SOURCES: ReadonlySet<SourceType> = new Set(["auto", "mikan", "dmhy"]);
const VALID_STATUSES: ReadonlySet<SubscriptionStatus> = new Set([
  "active",
  "paused",
  "finished",
]);

function asOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asOptionalFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function getSubscriptionTools(): McpRegisteredTool[] {
  const subscriptionList: McpRegisteredTool = {
    definition: {
      name: "subscription_list",
      description: "查询追更订阅列表，支持按状态筛选及附加缺集/健康度诊断。",
      inputSchema: {
        type: "object",
        properties: {
          status: {
            type: "string",
            enum: ["all", "active", "paused", "finished", "unhealthy"],
            default: "all",
            description: "状态筛选条件。",
          },
          includeDiagnostics: {
            type: "boolean",
            default: false,
            description: "是否附加 Bangumi 已播出集数与缺集/待整理诊断信息。",
          },
        },
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
      },
    },
    handler: async (args, ctx) => {
      const subService = new SubscriptionService(ctx.env.CONFIG_KV);
      const allSubs = await subService.getAllSubscriptions();
      const statusFilter = asOptionalString(args.status) || "all";
      const includeDiagnostics = args.includeDiagnostics === true;

      const now = new Date();
      const nowMs = now.getTime();

      const filtered = allSubs.filter((sub) => {
        if (statusFilter === "all") return true;
        if (statusFilter === "unhealthy") {
          return SubscriptionService.isSubscriptionUnhealthy(sub, nowMs);
        }
        return sub.status === statusFilter;
      });

      if (includeDiagnostics) {
        const diagnostics = await diagnoseSubscriptions(filtered, ctx.env.CONFIG_KV, now, {
          fetchBangumi: true,
          maxBangumiFetches: 6,
        });
        return {
          data: {
            total: filtered.length,
            statusFilter,
            items: diagnostics.map((d) => ({
              subscription: d.subscription,
              airedEpisodes: d.airedEpisodes,
              missingEpisodes: d.missingEpisodes,
              pendingCount: d.pendingCount,
              stalePendingCount: d.stalePendingCount,
              failedPendingCount: d.failedPendingCount,
              unhealthy: d.unhealthy,
              nextEpisode: d.nextEpisode ?? null,
              airWeekday: d.airWeekday ?? null,
            })),
          },
        };
      }

      return {
        data: {
          total: filtered.length,
          statusFilter,
          subscriptions: filtered.map((sub) => ({
            ...sub,
            unhealthy: SubscriptionService.isSubscriptionUnhealthy(sub, nowMs),
          })),
        },
      };
    },
  };

  const subscriptionUpsert: McpRegisteredTool = {
    definition: {
      name: "subscription_upsert",
      description:
        "新增或更新番剧追更订阅，自动创建 115 番剧季度目录、同步网盘已有集数，并可选立即巡检一次。",
      inputSchema: {
        type: "object",
        properties: {
          animeName: { type: "string", description: "番剧名称（与 subjectId 至少填一项）。" },
          subjectId: {
            type: "integer",
            minimum: 1,
            description: "Bangumi 条目 ID（可选，优先用于精确元数据匹配）。",
          },
          season: {
            type: "integer",
            minimum: 1,
            description: "季数（可选，未传时由 Bangumi 前传图谱或标题自动推导）。",
          },
          subgroup: { type: "string", description: "锁定字幕组关键词（可选）。" },
          preferredQuality: {
            type: "string",
            enum: ["any", "1080p", "4K", "720p"],
            description: "画质偏好，省略时沿用观影品味档案默认值。",
          },
          preferredLang: {
            type: "string",
            enum: ["any", "CHS_JP", "CHS_CHT", "CHS", "CHT"],
            description: "语言偏好，省略时沿用观影品味档案默认值。",
          },
          source: {
            type: "string",
            enum: ["auto", "mikan", "dmhy"],
            description: "资源检索源。",
          },
          episodeOffset: {
            type: "integer",
            description: "绝对集数偏移量（如总第 25 集对应 S2E01 时填 24）。",
          },
          startEpisode: {
            type: "integer",
            minimum: 1,
            description: "起始追更集数。",
          },
          agentNote: { type: "string", description: "Agent 推荐/订阅备注。" },
          tags: {
            type: "array",
            items: { type: "string" },
            description: "自定义标签列表。",
          },
          syncFromDrive: {
            type: "boolean",
            default: true,
            description: "是否扫描目标 115 目录合并已有集数。",
          },
          checkNow: {
            type: "boolean",
            default: false,
            description: "保存后是否立即对该订阅执行一次巡检。",
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      const storage = new StorageService(ctx.env.CONFIG_KV);
      const config = await storage.getUserConfig();
      if (!config?.cookie) {
        return {
          isError: true,
          data: {
            error: "115_NOT_AUTHENTICATED",
            message: "请先通过 drive_status_and_auth 完成 115 扫码登录",
          },
        };
      }

      const animeNameArg = asOptionalString(args.animeName);
      const subjectIdArg = asOptionalFiniteNumber(args.subjectId);
      const validSubjectId =
        subjectIdArg !== undefined && subjectIdArg > 0 ? Math.floor(subjectIdArg) : undefined;

      let bgmOfficialTitle: string | undefined;
      let bgmJapaneseName: string | undefined;
      let bgmSeason: number | undefined;
      let bgmSubjectId: number | undefined;
      let bgmTotalEps: number | undefined;
      let bgmAirDate: string | undefined;

      if (validSubjectId !== undefined) {
        const detail = await BangumiService.getSubjectDetail(validSubjectId, ctx.env.CONFIG_KV);
        if (detail) {
          bgmOfficialTitle = detail.officialTitle;
          bgmJapaneseName = detail.name || undefined;
          bgmSeason = detail.season;
          bgmSubjectId = detail.subjectId;
          bgmTotalEps = detail.totalEps;
          bgmAirDate = detail.airDate;
        }
      } else if (animeNameArg) {
        const meta = await BangumiService.matchAnime(animeNameArg, ctx.env.CONFIG_KV);
        if (meta) {
          bgmOfficialTitle = meta.officialTitle;
          bgmJapaneseName = meta.name || undefined;
          bgmSeason = meta.season;
          bgmSubjectId = meta.subjectId;
          bgmTotalEps = meta.totalEps;
          bgmAirDate = meta.airDate;
        }
      }

      const officialTitle = bgmOfficialTitle || animeNameArg;
      if (!officialTitle) {
        return {
          isError: true,
          data: {
            error: "INVALID_ARGUMENT",
            message: "未能解析番剧名称，请提供有效的 animeName 或可查询的 subjectId",
          },
        };
      }

      const explicitSeasonArg = asOptionalFiniteNumber(args.season);
      const resolvedSeason =
        explicitSeasonArg !== undefined && explicitSeasonArg >= 1
          ? Math.floor(explicitSeasonArg)
          : bgmSeason ?? (animeNameArg ? extractExplicitSeason(animeNameArg) : null) ?? 1;

      const profileService = new AgentProfileService(ctx.env.CONFIG_KV);
      const subService = new SubscriptionService(ctx.env.CONFIG_KV);
      const [profile, allSubs] = await Promise.all([
        profileService.getProfile(),
        subService.getAllSubscriptions(),
      ]);

      const existing = allSubs.find(
        (s) =>
          s.officialTitle.toLowerCase() === officialTitle.toLowerCase() &&
          s.season === resolvedSeason
      );

      const rawQuality = asOptionalString(args.preferredQuality);
      const preferredQuality: QualityPreference =
        rawQuality && VALID_QUALITIES.has(rawQuality as QualityPreference)
          ? (rawQuality as QualityPreference)
          : profile.preferredQuality;

      const rawLang = asOptionalString(args.preferredLang);
      const preferredLang: LangPreference =
        rawLang && VALID_LANGS.has(rawLang as LangPreference)
          ? (rawLang as LangPreference)
          : profile.preferredLang;

      const rawSource = asOptionalString(args.source);
      const source: SourceType =
        rawSource && VALID_SOURCES.has(rawSource as SourceType)
          ? (rawSource as SourceType)
          : config.preferred_source || "auto";

      const episodeOffsetArg = asOptionalFiniteNumber(args.episodeOffset);
      const episodeOffset =
        episodeOffsetArg !== undefined ? Math.trunc(episodeOffsetArg) : undefined;
      const startEpisodeArg = asOptionalFiniteNumber(args.startEpisode);
      const startEpisode =
        startEpisodeArg !== undefined && startEpisodeArg >= 1
          ? Math.floor(startEpisodeArg)
          : undefined;

      const subgroup = asOptionalString(args.subgroup);
      const agentNote = asOptionalString(args.agentNote);
      const tags = Array.isArray(args.tags)
        ? args.tags
            .filter((t): t is string => typeof t === "string")
            .map((t) => t.trim())
            .filter(Boolean)
        : undefined;

      const rootCid = config.anime_root_cid || "0";
      const client = new U115Client(config.cookie);
      const targetCid = await client.ensureAnimeDir(officialTitle, resolvedSeason, rootCid);
      if (!targetCid || targetCid === "0") {
        return {
          isError: true,
          data: {
            error: "INVALID_TARGET_CID",
            message: "无法创建或定位有效的 115 番剧季度目录（拒绝使用根目录 CID 0）",
          },
        };
      }

      const targetPath = buildAnimeSeasonPath(config.anime_root_path, officialTitle, resolvedSeason);

      let downloadedEpisodes = existing?.downloadedEpisodes ? [...existing.downloadedEpisodes] : [];
      if (args.syncFromDrive !== false) {
        try {
          const scanned = await client.scanSeasonEpisodes(
            targetCid,
            episodeOffset ?? existing?.episodeOffset ?? 0
          );
          if (scanned.length > 0) {
            downloadedEpisodes = mergeSortedUniqueEpisodes(downloadedEpisodes, scanned);
          }
        } catch (err) {
          console.warn("[MCP subscription_upsert] Drive episode scan failed:", err);
        }
      }

      const airDate = bgmAirDate ?? existing?.airDate;
      const saved = await subService.addSubscription({
        animeName: animeNameArg || officialTitle,
        officialTitle,
        japaneseName: bgmJapaneseName ?? existing?.japaneseName,
        subgroup: subgroup !== undefined ? subgroup : existing?.subgroup,
        season: resolvedSeason,
        targetCid,
        targetPath,
        downloadedEpisodes,
        totalEps: bgmTotalEps ?? existing?.totalEps,
        source,
        status: "active",
        subjectId: bgmSubjectId ?? validSubjectId ?? existing?.subjectId,
        airDate,
        airWeekday: computeWeekdayFromDate(airDate) ?? existing?.airWeekday,
        preferredQuality,
        preferredLang,
        episodeOffset: episodeOffset ?? existing?.episodeOffset ?? 0,
        startEpisode: startEpisode ?? existing?.startEpisode ?? 1,
        ...(agentNote !== undefined ? { agentNote } : {}),
        ...(tags !== undefined ? { tags } : {}),
      });

      if (args.checkNow === true) {
        const outcome = await SubscriptionScheduler.runCheckDetailed(ctx.env, undefined, {
          subscriptionId: saved.id,
          suppressSummaryMessage: true,
        });
        const refreshed = (await subService.getSubscription(saved.id)) || saved;
        if (!outcome.authOk) {
          return {
            data: {
              subscription: refreshed,
              saved: true,
              initialCheckRan: false,
              checkSkipped: true,
              checkError: {
                error: outcome.authError || "115_NOT_AUTHENTICATED",
                message:
                  outcome.authMessage || "订阅已保存，但因 115 认证失败未执行首次巡检",
              },
              checkResult: outcome.result,
            },
          };
        }
        return {
          data: {
            subscription: refreshed,
            saved: true,
            initialCheckRan: true,
            checkSkipped: false,
            checkResult: outcome.result,
          },
        };
      }

      return {
        data: {
          subscription: saved,
        },
      };
    },
  };

  const subscriptionUpdate: McpRegisteredTool = {
    definition: {
      name: "subscription_update",
      description: "修改现有订阅的偏好、字幕组锁定、偏移量、状态、源或 Agent 备注/标签。",
      inputSchema: {
        type: "object",
        properties: {
          subscriptionId: { type: "string", description: "订阅 ID（优先）。" },
          animeName: { type: "string", description: "番剧名称。" },
          season: { type: "integer", minimum: 1, description: "季数（消歧用）。" },
          subgroup: { type: "string", description: "锁定字幕组关键词。" },
          clearSubgroup: {
            type: "boolean",
            description: "传 true 清除字幕组锁定（恢复自动择优）。",
          },
          preferredQuality: {
            type: "string",
            enum: ["any", "1080p", "4K", "720p"],
          },
          preferredLang: {
            type: "string",
            enum: ["any", "CHS_JP", "CHS_CHT", "CHS", "CHT"],
          },
          episodeOffset: { type: "integer" },
          startEpisode: { type: "integer", minimum: 1 },
          status: {
            type: "string",
            enum: ["active", "paused", "finished"],
          },
          source: {
            type: "string",
            enum: ["auto", "mikan", "dmhy"],
          },
          agentNote: { type: "string" },
          tags: {
            type: "array",
            items: { type: "string" },
          },
        },
        additionalProperties: false,
      },
      annotations: {
        idempotentHint: true,
      },
    },
    handler: async (args, ctx) => {
      const subscriptionId = asOptionalString(args.subscriptionId);
      const animeName = asOptionalString(args.animeName);
      const seasonArg = asOptionalFiniteNumber(args.season);
      const season = seasonArg !== undefined && seasonArg >= 1 ? Math.floor(seasonArg) : undefined;

      const subService = new SubscriptionService(ctx.env.CONFIG_KV);
      const allSubs = await subService.getAllSubscriptions();
      const resolution = resolveSubscriptionTarget(allSubs, {
        subscriptionId,
        animeName,
        season,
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
      if (resolution.subscriptions.length === 0) {
        return {
          isError: true,
          data: {
            error: "NOT_FOUND",
            message: `未找到匹配的订阅: ${subscriptionId || animeName}`,
          },
        };
      }
      if (resolution.subscriptions.length > 1) {
        return {
          isError: true,
          data: {
            error: "AMBIGUOUS_SUBSCRIPTION",
            message: "匹配到多个季度的订阅，请提供 season 或 subscriptionId",
          },
        };
      }

      const existing = resolution.subscriptions[0];

      const patch: Partial<AnimeSubscription> = {};

      if (args.clearSubgroup === true) {
        patch.subgroup = undefined;
      } else if (Object.prototype.hasOwnProperty.call(args, "subgroup")) {
        const subGroupVal = asOptionalString(args.subgroup);
        patch.subgroup = subGroupVal;
      }

      if (typeof args.preferredQuality === "string") {
        if (!VALID_QUALITIES.has(args.preferredQuality as QualityPreference)) {
          return {
            isError: true,
            data: { error: "INVALID_ARGUMENT", message: `无效的 preferredQuality: ${args.preferredQuality}` },
          };
        }
        patch.preferredQuality = args.preferredQuality as QualityPreference;
      }

      if (typeof args.preferredLang === "string") {
        if (!VALID_LANGS.has(args.preferredLang as LangPreference)) {
          return {
            isError: true,
            data: { error: "INVALID_ARGUMENT", message: `无效的 preferredLang: ${args.preferredLang}` },
          };
        }
        patch.preferredLang = args.preferredLang as LangPreference;
      }

      const episodeOffsetArg = asOptionalFiniteNumber(args.episodeOffset);
      if (episodeOffsetArg !== undefined) {
        patch.episodeOffset = Math.trunc(episodeOffsetArg);
      }

      const startEpisodeArg = asOptionalFiniteNumber(args.startEpisode);
      if (startEpisodeArg !== undefined && startEpisodeArg >= 1) {
        patch.startEpisode = Math.floor(startEpisodeArg);
      }

      if (typeof args.status === "string") {
        if (!VALID_STATUSES.has(args.status as SubscriptionStatus)) {
          return {
            isError: true,
            data: { error: "INVALID_ARGUMENT", message: `无效的 status: ${args.status}` },
          };
        }
        patch.status = args.status as SubscriptionStatus;
      }

      if (typeof args.source === "string") {
        if (!VALID_SOURCES.has(args.source as SourceType)) {
          return {
            isError: true,
            data: { error: "INVALID_ARGUMENT", message: `无效的 source: ${args.source}` },
          };
        }
        patch.source = args.source as SourceType;
      }

      if (Object.prototype.hasOwnProperty.call(args, "agentNote")) {
        patch.agentNote = asOptionalString(args.agentNote);
      }

      if (Array.isArray(args.tags)) {
        patch.tags = args.tags
          .filter((t): t is string => typeof t === "string")
          .map((t) => t.trim())
          .filter(Boolean);
      }

      await subService.updateSubscriptionProgress(existing.id, patch);
      const updated = (await subService.getSubscription(existing.id)) || {
        ...existing,
        ...patch,
      };

      return {
        data: {
          subscription: updated,
        },
      };
    },
  };

  const subscriptionRemove: McpRegisteredTool = {
    definition: {
      name: "subscription_remove",
      description: "仅从 KV 中移除追更订阅记录（不会删除 115 网盘文件或离线任务）。",
      inputSchema: {
        type: "object",
        properties: {
          subscriptionId: { type: "string", description: "订阅 ID。" },
          animeName: { type: "string", description: "番剧名称。" },
          season: { type: "integer", minimum: 1, description: "季数（消歧用）。" },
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
      const season = seasonArg !== undefined && seasonArg >= 1 ? Math.floor(seasonArg) : undefined;

      const subService = new SubscriptionService(ctx.env.CONFIG_KV);
      const allSubs = await subService.getAllSubscriptions();
      const resolution = resolveSubscriptionTarget(allSubs, {
        subscriptionId,
        animeName,
        season,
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
      if (resolution.subscriptions.length === 0) {
        return {
          data: {
            removed: false,
          },
        };
      }
      if (resolution.subscriptions.length > 1) {
        return {
          isError: true,
          data: {
            error: "AMBIGUOUS_SUBSCRIPTION",
            message: "匹配到多个季度的订阅，请提供 season 或 subscriptionId",
          },
        };
      }

      const existing = resolution.subscriptions[0];
      const removed = await subService.removeSubscription(existing.id);
      return {
        data: {
          removed,
          matched: {
            id: existing.id,
            officialTitle: existing.officialTitle,
            season: existing.season,
          },
        },
      };
    },
  };

  const subscriptionCheck: McpRegisteredTool = {
    definition: {
      name: "subscription_check",
      description: "立即执行全量或单条追更巡检并返回结构化 CheckSubResult。",
      inputSchema: {
        type: "object",
        properties: {
          subscriptionId: {
            type: "string",
            description: "可选；指定后仅巡检该订阅。",
          },
          notifyTelegram: {
            type: "boolean",
            default: false,
            description: "是否同时推送 Telegram 巡检汇总消息。",
          },
          maxSubrequests: {
            type: "integer",
            minimum: 1,
            maximum: 100,
            description: "可选；本轮巡检子请求预算上限。",
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      const subscriptionId = asOptionalString(args.subscriptionId);
      const notifyTelegram = args.notifyTelegram === true;
      const maxSubrequestsArg = asOptionalFiniteNumber(args.maxSubrequests);
      const maxSubrequests =
        maxSubrequestsArg !== undefined && maxSubrequestsArg >= 1
          ? Math.floor(maxSubrequestsArg)
          : undefined;

      const outcome = await SubscriptionScheduler.runCheckDetailed(ctx.env, undefined, {
        subscriptionId,
        suppressSummaryMessage: !notifyTelegram,
        maxSubrequests,
      });

      if (!outcome.authOk) {
        return {
          isError: true,
          data: {
            error: outcome.authError || "115_NOT_AUTHENTICATED",
            message: outcome.authMessage || "115 认证不可用，未能执行追更巡检",
            skipped: true,
            checkResult: outcome.result,
          },
        };
      }

      return {
        data: outcome.result,
      };
    },
  };

  const subscriptionSummary: McpRegisteredTool = {
    definition: {
      name: "subscription_summary",
      description: "获取追更全局统计、每部番缺集与健康诊断、按星期分组的播出表及近期活动日志。",
      inputSchema: {
        type: "object",
        properties: {
          days: {
            type: "integer",
            minimum: 1,
            maximum: 14,
            default: 7,
            description: "统计近几天的活动日志 (1..14)。",
          },
          fetchBangumi: {
            type: "boolean",
            default: true,
            description: "缺集诊断时是否拉取 Bangumi 单集播出日期（带 KV 缓存）。",
          },
        },
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
      },
    },
    handler: async (args, ctx) => {
      const rawDays = asOptionalFiniteNumber(args.days);
      const clampedDays = rawDays !== undefined ? Math.max(1, Math.min(14, Math.floor(rawDays))) : 7;
      const fetchBangumi = args.fetchBangumi !== false;

      const now = new Date();
      const parts = getShanghaiDateParts(now);
      const sinceIso = new Date(now.getTime() - clampedDays * 86400_000).toISOString();

      const subService = new SubscriptionService(ctx.env.CONFIG_KV);
      const [allSubs, recentEvents] = await Promise.all([
        subService.getAllSubscriptions(),
        subService.getActivityEvents(sinceIso),
      ]);

      const diagnostics = await diagnoseSubscriptions(allSubs, ctx.env.CONFIG_KV, now, {
        fetchBangumi,
        maxBangumiFetches: 6,
      });

      const counts = {
        total: allSubs.length,
        active: allSubs.filter((s) => s.status === "active").length,
        paused: allSubs.filter((s) => s.status === "paused").length,
        finished: allSubs.filter((s) => s.status === "finished").length,
        unhealthy: diagnostics.filter((d) => d.unhealthy).length,
        missingShows: diagnostics.filter(
          (d) => d.subscription.status === "active" && d.missingEpisodes.length > 0
        ).length,
      };

      const weeklySchedule: Record<
        string,
        Array<{ id: string; officialTitle: string; season: number; nextEpisode: number | null }>
      > = {
        "1": [],
        "2": [],
        "3": [],
        "4": [],
        "5": [],
        "6": [],
        "7": [],
        unknown: [],
      };

      for (const d of diagnostics) {
        if (d.subscription.status !== "active") continue;
        const nextEp = d.nextEpisode
          ? d.nextEpisode.ep && d.nextEpisode.ep > 0
            ? d.nextEpisode.ep
            : d.nextEpisode.sort
          : null;
        const entry = {
          id: d.subscription.id,
          officialTitle: d.subscription.officialTitle,
          season: d.subscription.season,
          nextEpisode: nextEp,
        };
        if (d.airWeekday && d.airWeekday >= 1 && d.airWeekday <= 7) {
          weeklySchedule[String(d.airWeekday)].push(entry);
        } else {
          weeklySchedule.unknown.push(entry);
        }
      }

      const showDiagnostics = diagnostics.map((d) => ({
        id: d.subscription.id,
        officialTitle: d.subscription.officialTitle,
        season: d.subscription.season,
        status: d.subscription.status,
        downloadedEpisodes: d.subscription.downloadedEpisodes,
        totalEps: d.subscription.totalEps ?? null,
        airedEpisodes: d.airedEpisodes,
        missingEpisodes: d.missingEpisodes,
        unhealthy: d.unhealthy,
        pendingCount: d.pendingCount,
        stalePendingCount: d.stalePendingCount,
        failedPendingCount: d.failedPendingCount,
        consecutiveFailures: d.subscription.consecutiveFailures ?? 0,
        lastError: d.subscription.lastError ?? null,
        nextEpisode: d.nextEpisode ?? null,
        airWeekday: d.airWeekday ?? null,
      }));

      return {
        data: {
          date: parts.dateStr,
          weekday: parts.weekday,
          weekdayLabel: formatWeekdayLabel(parts.weekday),
          weekKey: parts.weekKey,
          days: clampedDays,
          counts,
          diagnostics: showDiagnostics,
          weeklySchedule,
          recentEvents,
        },
      };
    },
  };

  return [
    subscriptionList,
    subscriptionUpsert,
    subscriptionUpdate,
    subscriptionRemove,
    subscriptionCheck,
    subscriptionSummary,
  ];
}

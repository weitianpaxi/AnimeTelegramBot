import type {
  AnimeSubscription,
  CandidateFitEvaluation,
  McpRegisteredTool,
  SourceType,
} from "../../types";
import { AgentProfileService, evaluateAnimeCandidate, rankClustersForProfile } from "../../services/agentProfile";
import { searchAnimeResources } from "../../services/aggregator";
import { BangumiService } from "../../services/bangumi";
import { ReleaseClusterService } from "../../services/cluster";
import { SubscriptionService } from "../../services/subscription";
import { formatBytes } from "../../utils/parser";

const VALID_SOURCES: ReadonlySet<SourceType> = new Set(["auto", "mikan", "dmhy"]);
const VALID_SORTS: ReadonlySet<"score" | "heat" | "rank" | "match"> = new Set([
  "score",
  "heat",
  "rank",
  "match",
]);

function findMatchingSubscription(
  subs: AnimeSubscription[],
  subjectId?: number,
  titles: Array<string | undefined> = []
): AnimeSubscription | undefined {
  if (typeof subjectId === "number" && Number.isFinite(subjectId) && subjectId > 0) {
    const byId = subs.find((s) => s.subjectId === subjectId);
    if (byId) return byId;
  }

  const normalizedTitles = new Set(
    titles
      .filter((t): t is string => typeof t === "string")
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)
  );
  if (normalizedTitles.size === 0) return undefined;

  return subs.find((s) => {
    const candidates = [s.officialTitle, s.animeName, s.japaneseName];
    return candidates.some(
      (c) => typeof c === "string" && normalizedTitles.has(c.trim().toLowerCase())
    );
  });
}

function asOptionalFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function getDiscoveryTools(): McpRegisteredTool[] {
  const animeGetCalendar: McpRegisteredTool = {
    definition: {
      name: "anime_get_calendar",
      description:
        "获取 Bangumi 本季每日放送表，并标注是否已在追更队列以及与观影品味档案的匹配度。",
      inputSchema: {
        type: "object",
        properties: {
          weekday: {
            type: "integer",
            minimum: 1,
            maximum: 7,
            description: "筛选指定星期 (1=周一 .. 7=周日)。省略则返回整周。",
          },
          minScore: {
            type: "number",
            minimum: 0,
            maximum: 10,
            description: "仅返回评分大于等于该值的番剧。",
          },
          evaluateWithProfile: {
            type: "boolean",
            default: true,
            description: "是否结合 Agent 观影品味档案计算匹配度评分。",
          },
        },
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    handler: async (args, ctx) => {
      const weekdayArg = asOptionalFiniteNumber(args.weekday);
      const weekdayFilter =
        weekdayArg !== undefined &&
        Number.isInteger(weekdayArg) &&
        weekdayArg >= 1 &&
        weekdayArg <= 7
          ? weekdayArg
          : undefined;
      const minScore = asOptionalFiniteNumber(args.minScore);
      const evaluateWithProfile = args.evaluateWithProfile !== false;

      const subService = new SubscriptionService(ctx.env.CONFIG_KV);
      const profileService = new AgentProfileService(ctx.env.CONFIG_KV);

      const [calendarDays, allSubs, profile] = await Promise.all([
        BangumiService.getAiringCalendar(ctx.env.CONFIG_KV),
        subService.getAllSubscriptions(),
        evaluateWithProfile ? profileService.getProfile() : Promise.resolve(null),
      ]);

      let totalItems = 0;
      let subscribedCount = 0;
      let strongMatchCount = 0;

      const days = calendarDays
        .filter((day) => weekdayFilter === undefined || day.weekday === weekdayFilter)
        .map((day) => {
          const items = day.items
            .filter((item) => {
              if (minScore === undefined) return true;
              return typeof item.score === "number" && item.score >= minScore;
            })
            .map((item) => {
              const matchedSub = findMatchingSubscription(allSubs, item.subjectId, [
                item.officialTitle,
                item.nameCn,
                item.name,
              ]);
              const alreadySubscribed = Boolean(matchedSub);
              const profileFit: CandidateFitEvaluation | undefined = profile
                ? evaluateAnimeCandidate(
                    {
                      officialTitle: item.officialTitle,
                      summary: item.summary,
                      score: item.score,
                    },
                    profile
                  )
                : undefined;

              totalItems += 1;
              if (alreadySubscribed) subscribedCount += 1;
              if (profileFit?.verdict === "strong_match") strongMatchCount += 1;

              return {
                ...item,
                alreadySubscribed,
                subscriptionId: matchedSub?.id ?? null,
                ...(profileFit ? { profileFit } : {}),
              };
            });

          return {
            weekday: day.weekday,
            weekdayLabel: day.weekdayLabel,
            items,
          };
        });

      return {
        data: {
          days,
          summary: {
            totalDays: days.length,
            totalItems,
            subscribedCount,
            strongMatchCount,
          },
        },
      };
    },
  };

  const animeDiscover: McpRegisteredTool = {
    definition: {
      name: "anime_discover",
      description:
        "按关键词、标签、首播日期范围、评分与排序条件在 Bangumi 检索发现动画作品，并附加订阅状态与品味匹配度。",
      inputSchema: {
        type: "object",
        properties: {
          keyword: { type: "string", description: "搜索关键词（可选）。" },
          tags: {
            type: "array",
            items: { type: "string" },
            description: "Bangumi 标签列表（如 ['奇幻', '日常']）。",
          },
          airDateFrom: { type: "string", description: "首播日期下限 (YYYY-MM-DD)。" },
          airDateTo: { type: "string", description: "首播日期上限 (YYYY-MM-DD)。" },
          minScore: { type: "number", minimum: 0, maximum: 10, description: "最低评分。" },
          maxScore: { type: "number", minimum: 0, maximum: 10, description: "最高评分。" },
          sort: {
            type: "string",
            enum: ["score", "heat", "rank", "match"],
            description: "排序方式，默认 score。",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 20,
            default: 10,
            description: "返回条数上限 (1..20)。",
          },
          offset: {
            type: "integer",
            minimum: 0,
            default: 0,
            description: "分页偏移量。",
          },
          evaluateWithProfile: {
            type: "boolean",
            default: true,
            description: "是否结合观影品味档案计算匹配度。",
          },
        },
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    handler: async (args, ctx) => {
      const keyword = asOptionalString(args.keyword);
      const tags = Array.isArray(args.tags)
        ? args.tags
            .filter((t): t is string => typeof t === "string")
            .map((t) => t.trim())
            .filter(Boolean)
        : undefined;
      const airDateFrom = asOptionalString(args.airDateFrom);
      const airDateTo = asOptionalString(args.airDateTo);
      const minScore = asOptionalFiniteNumber(args.minScore);
      const maxScore = asOptionalFiniteNumber(args.maxScore);
      const rawSort = asOptionalString(args.sort);
      const sort =
        rawSort && VALID_SORTS.has(rawSort as "score" | "heat" | "rank" | "match")
          ? (rawSort as "score" | "heat" | "rank" | "match")
          : undefined;
      const rawLimit = asOptionalFiniteNumber(args.limit);
      const limit = rawLimit !== undefined ? Math.max(1, Math.min(20, Math.floor(rawLimit))) : 10;
      const rawOffset = asOptionalFiniteNumber(args.offset);
      const offset = rawOffset !== undefined ? Math.max(0, Math.floor(rawOffset)) : 0;
      const evaluateWithProfile = args.evaluateWithProfile !== false;

      const subService = new SubscriptionService(ctx.env.CONFIG_KV);
      const profileService = new AgentProfileService(ctx.env.CONFIG_KV);

      const [discovered, allSubs, profile] = await Promise.all([
        BangumiService.discoverAnime(
          {
            keyword,
            tags,
            airDateFrom,
            airDateTo,
            minScore,
            maxScore,
            sort,
            limit,
            offset,
          },
          ctx.env.CONFIG_KV
        ),
        subService.getAllSubscriptions(),
        evaluateWithProfile ? profileService.getProfile() : Promise.resolve(null),
      ]);

      const items = discovered.map((item) => {
        const matchedSub = findMatchingSubscription(allSubs, item.subjectId, [
          item.officialTitle,
          item.nameCn,
          item.name,
        ]);
        const profileFit = profile
          ? evaluateAnimeCandidate(
              {
                tags: item.tags,
                summary: item.summary,
                score: item.score,
                officialTitle: item.officialTitle,
              },
              profile
            )
          : undefined;

        return {
          ...item,
          alreadySubscribed: Boolean(matchedSub),
          subscriptionId: matchedSub?.id ?? null,
          ...(profileFit ? { profileFit } : {}),
        };
      });

      return {
        data: {
          totalReturned: items.length,
          items,
        },
      };
    },
  };

  const animeGetDetails: McpRegisteredTool = {
    definition: {
      name: "anime_get_details",
      description:
        "查询单部动画的 Bangumi 详细信息（含标签、收藏统计、关联动画、季度推导、可选单集播出表）、订阅匹配及品味匹配度。",
      inputSchema: {
        type: "object",
        properties: {
          subjectId: {
            type: "integer",
            minimum: 1,
            description: "Bangumi 条目 ID（与 keyword 二选一，优先使用）。",
          },
          keyword: {
            type: "string",
            description: "番剧名称关键词，当未提供 subjectId 时用于自动匹配。",
          },
          includeEpisodes: {
            type: "boolean",
            default: true,
            description: "是否同时加载正片单集列表并计算已播出集数。",
          },
        },
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    handler: async (args, ctx) => {
      const subjectIdArg = asOptionalFiniteNumber(args.subjectId);
      const keyword = asOptionalString(args.keyword);
      const includeEpisodes = args.includeEpisodes !== false;

      let resolvedId: number | undefined;
      if (subjectIdArg !== undefined && subjectIdArg > 0) {
        resolvedId = Math.floor(subjectIdArg);
      } else if (keyword) {
        const matched = await BangumiService.matchAnime(keyword, ctx.env.CONFIG_KV);
        if (matched?.subjectId) {
          resolvedId = matched.subjectId;
        }
      }

      if (!resolvedId) {
        return {
          isError: true,
          data: {
            error: "NOT_FOUND",
            message: keyword
              ? `未能通过关键词 "${keyword}" 匹配到 Bangumi 动画条目`
              : "请提供有效的 subjectId 或 keyword",
          },
        };
      }

      const subService = new SubscriptionService(ctx.env.CONFIG_KV);
      const profileService = new AgentProfileService(ctx.env.CONFIG_KV);

      const [detail, episodes, allSubs, profile] = await Promise.all([
        BangumiService.getSubjectDetail(resolvedId, ctx.env.CONFIG_KV),
        includeEpisodes
          ? BangumiService.getEpisodes(resolvedId, ctx.env.CONFIG_KV)
          : Promise.resolve(null),
        subService.getAllSubscriptions(),
        profileService.getProfile(),
      ]);

      if (!detail) {
        return {
          isError: true,
          data: {
            error: "NOT_FOUND",
            message: `未找到 Bangumi 条目 ${resolvedId} 的详情信息`,
          },
        };
      }

      const airedInfo =
        episodes !== null ? BangumiService.computeAiredEpisodes(episodes) : undefined;
      const profileFit = evaluateAnimeCandidate(
        {
          tags: [...detail.tags.map((t) => t.name), ...detail.metaTags],
          summary: detail.summary,
          score: detail.score,
          officialTitle: detail.officialTitle,
        },
        profile
      );

      const matchedSub = findMatchingSubscription(allSubs, detail.subjectId, [
        detail.officialTitle,
        detail.nameCn,
        detail.name,
      ]);

      return {
        data: {
          detail,
          profileFit,
          alreadySubscribed: Boolean(matchedSub),
          subscriptionId: matchedSub?.id ?? null,
          subscription: matchedSub ?? null,
          ...(episodes !== null && airedInfo
            ? {
                episodes,
                airedSummary: {
                  totalEpisodesLoaded: episodes.length,
                  airedNumbers: airedInfo.airedNumbers,
                  latestAired: airedInfo.latestAired,
                  nextEpisode: airedInfo.nextEpisode ?? null,
                },
              }
            : {}),
        },
      };
    },
  };

  const animeSearchResources: McpRegisteredTool = {
    definition: {
      name: "anime_search_resources",
      description:
        "多源聚合检索蜜柑计划与动漫花园磁力资源，按字幕组/画质/语言聚类，并基于观影品味档案排序推荐。",
      inputSchema: {
        type: "object",
        properties: {
          animeName: { type: "string", description: "番剧中文名或主搜索词（必填）。" },
          japaneseName: { type: "string", description: "日语原名（可选，提升多源召回率）。" },
          subgroup: { type: "string", description: "限定字幕组关键词（可选）。" },
          source: {
            type: "string",
            enum: ["auto", "mikan", "dmhy"],
            default: "auto",
            description: "检索源策略。",
          },
          maxClusters: {
            type: "integer",
            minimum: 1,
            maximum: 30,
            default: 10,
            description: "最多返回的聚类版本数 (1..30)。",
          },
        },
        required: ["animeName"],
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    handler: async (args, ctx) => {
      const animeName = asOptionalString(args.animeName);
      if (!animeName) {
        return {
          isError: true,
          data: {
            error: "INVALID_ARGUMENT",
            message: "animeName 不能为空",
          },
        };
      }

      const japaneseName = asOptionalString(args.japaneseName);
      const subgroup = asOptionalString(args.subgroup);
      const rawSource = asOptionalString(args.source);
      const source: SourceType =
        rawSource && VALID_SOURCES.has(rawSource as SourceType)
          ? (rawSource as SourceType)
          : "auto";
      const rawMaxClusters = asOptionalFiniteNumber(args.maxClusters);
      const maxClusters =
        rawMaxClusters !== undefined ? Math.max(1, Math.min(30, Math.floor(rawMaxClusters))) : 10;

      const profileService = new AgentProfileService(ctx.env.CONFIG_KV);
      const [searchRes, profile] = await Promise.all([
        searchAnimeResources({
          name: animeName,
          japaneseName,
          rawQuery: animeName,
          subgroup,
          source,
        }),
        profileService.getProfile(),
      ]);

      const clusters = ReleaseClusterService.clusterReleases(searchRes.releases);
      const ranked = rankClustersForProfile(clusters, profile);
      const recommendedClusterId = ranked.find((entry) => !entry.blocked)?.cluster.clusterId ?? null;

      const formattedClusters = ranked.slice(0, maxClusters).map((entry) => {
        const c = entry.cluster;
        const epSet = new Set<number>();
        for (const r of c.releases) {
          for (const ep of r.episodes) {
            if (typeof ep === "number" && Number.isFinite(ep)) {
              epSet.add(ep);
            }
          }
        }
        const episodes = Array.from(epSet).sort((a, b) => a - b);

        return {
          clusterId: c.clusterId,
          groupName: c.groupName,
          quality: c.quality,
          lang: c.lang,
          isBatch: c.isBatch,
          episodeCount: c.episodeCount,
          episodes,
          totalSizeFormatted: c.totalSizeFormatted,
          score: entry.score,
          blocked: entry.blocked,
          reasons: entry.reasons,
          sampleReleases: c.releases.slice(0, 30).map((r) => ({
            rawTitle: r.rawTitle,
            episodes: r.episodes,
            magnet: r.magnet,
            sizeFormatted: r.sizeFormatted || formatBytes(r.size) || "",
            pubDate: r.pubDate ?? null,
          })),
        };
      });

      return {
        data: {
          sourceUsed: searchRes.sourceUsed,
          totalReleases: searchRes.releases.length,
          recommendedClusterId,
          clusters: formattedClusters,
        },
      };
    },
  };

  return [animeGetCalendar, animeDiscover, animeGetDetails, animeSearchResources];
}

import type {
  AgentAutoSubscribePolicy,
  LangPreference,
  McpRegisteredTool,
  QualityPreference,
} from "../../types";
import { AgentProfileService } from "../../services/agentProfile";
import { StorageService } from "../../services/storage";

export function getProfileTools(): McpRegisteredTool[] {
  const profileGet: McpRegisteredTool = {
    definition: {
      name: "profile_get",
      description:
        "读取用户的 Agent 观影品味档案与安全的系统配置摘要（绝不包含 115 Cookie 或任何密钥）。",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
      },
    },
    handler: async (_args, ctx) => {
      const profileService = new AgentProfileService(ctx.env.CONFIG_KV);
      const storage = new StorageService(ctx.env.CONFIG_KV);

      const [profile, config] = await Promise.all([
        profileService.getProfile(),
        storage.getUserConfig(),
      ]);

      return {
        data: {
          profile,
          systemConfigSummary: {
            u115Configured: Boolean(config?.cookie),
            userName: config?.user_name || null,
            animeRootPath: config?.anime_root_path || "/",
            magnetRootPath: config?.magnet_root_path || null,
            preferredSource: config?.preferred_source || "auto",
            workerDomain: config?.worker_domain || ctx.env.WORKER_DOMAIN || null,
          },
        },
      };
    },
  };

  const profileUpdate: McpRegisteredTool = {
    definition: {
      name: "profile_update",
      description:
        "增量更新用户的观影品味档案（题材偏好/避雷、最低评分、画质/语言、偏好/屏蔽字幕组、自动订阅策略、备注）。其中 blockedSubgroups 同时作用于 anime_search_resources 推荐排序以及未锁定字幕组订阅的定时/自动追更下载（单条订阅显式锁定的 subgroup 优先级更高）。",
      inputSchema: {
        type: "object",
        properties: {
          favoriteGenres: {
            type: "array",
            items: { type: "string" },
            description: "偏好题材/标签列表（自动去重）。",
          },
          dislikedGenres: {
            type: "array",
            items: { type: "string" },
            description: "避雷题材/标签列表（自动去重）。",
          },
          minScore: {
            type: ["number", "null"],
            minimum: 0,
            maximum: 10,
            description: "最低 Bangumi 评分门槛；传 null 可清除。",
          },
          preferredQuality: {
            type: "string",
            enum: ["any", "1080p", "4K", "720p"],
            description: "默认画质偏好。",
          },
          preferredLang: {
            type: "string",
            enum: ["any", "CHS_JP", "CHS_CHT", "CHS", "CHT"],
            description: "默认字幕语言偏好。",
          },
          preferredSubgroups: {
            type: "array",
            items: { type: "string" },
            description: "偏好字幕组列表（自动去重）。",
          },
          blockedSubgroups: {
            type: "array",
            items: { type: "string" },
            description:
              "屏蔽字幕组列表（自动去重）。同时作用于 anime_search_resources 推荐排序以及未锁定字幕组订阅的自动/Cron 追更下载（若单条订阅显式锁定了 subgroup，则以该订阅锁定为准）。",
          },
          autoSubscribePolicy: {
            type: "string",
            enum: ["ask_first", "auto_high_confidence"],
            description: "自动订阅策略：ask_first 或 auto_high_confidence。",
          },
          notes: {
            type: ["string", "null"],
            description: "自由文本口味备注；传 null 可清除。",
          },
        },
        additionalProperties: false,
      },
      annotations: {
        idempotentHint: true,
      },
    },
    handler: async (args, ctx) => {
      const profileService = new AgentProfileService(ctx.env.CONFIG_KV);

      const patch: {
        favoriteGenres?: string[];
        dislikedGenres?: string[];
        minScore?: number | null;
        preferredQuality?: QualityPreference;
        preferredLang?: LangPreference;
        preferredSubgroups?: string[];
        blockedSubgroups?: string[];
        autoSubscribePolicy?: AgentAutoSubscribePolicy;
        notes?: string | null;
      } = {};

      if (Array.isArray(args.favoriteGenres)) {
        patch.favoriteGenres = args.favoriteGenres.filter(
          (v): v is string => typeof v === "string"
        );
      }
      if (Array.isArray(args.dislikedGenres)) {
        patch.dislikedGenres = args.dislikedGenres.filter(
          (v): v is string => typeof v === "string"
        );
      }
      if (Object.prototype.hasOwnProperty.call(args, "minScore")) {
        if (args.minScore === null) {
          patch.minScore = null;
        } else if (typeof args.minScore === "number" && Number.isFinite(args.minScore)) {
          patch.minScore = args.minScore;
        }
      }
      if (typeof args.preferredQuality === "string") {
        patch.preferredQuality = args.preferredQuality as QualityPreference;
      }
      if (typeof args.preferredLang === "string") {
        patch.preferredLang = args.preferredLang as LangPreference;
      }
      if (Array.isArray(args.preferredSubgroups)) {
        patch.preferredSubgroups = args.preferredSubgroups.filter(
          (v): v is string => typeof v === "string"
        );
      }
      if (Array.isArray(args.blockedSubgroups)) {
        patch.blockedSubgroups = args.blockedSubgroups.filter(
          (v): v is string => typeof v === "string"
        );
      }
      if (typeof args.autoSubscribePolicy === "string") {
        patch.autoSubscribePolicy = args.autoSubscribePolicy as AgentAutoSubscribePolicy;
      }
      if (Object.prototype.hasOwnProperty.call(args, "notes")) {
        if (args.notes === null) {
          patch.notes = null;
        } else if (typeof args.notes === "string") {
          patch.notes = args.notes;
        }
      }

      const updated = await profileService.updateProfile(patch);
      return {
        data: {
          profile: updated,
        },
      };
    },
  };

  return [profileGet, profileUpdate];
}

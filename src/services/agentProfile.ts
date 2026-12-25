import { KV_KEYS } from "../config/constants";
import type {
  AgentAutoSubscribePolicy,
  AgentTasteProfile,
  AnimeReleaseGroupCluster,
  CandidateFitEvaluation,
  CandidateFitVerdict,
  LangPreference,
  QualityPreference,
  RankedClusterItem,
} from "../types";
import { ReleaseClusterService } from "./cluster";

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
const VALID_POLICIES: ReadonlySet<AgentAutoSubscribePolicy> = new Set([
  "ask_first",
  "auto_high_confidence",
]);

export const DEFAULT_AGENT_PROFILE: AgentTasteProfile = {
  favoriteGenres: [],
  dislikedGenres: [],
  preferredQuality: "1080p",
  preferredLang: "CHS_JP",
  preferredSubgroups: [],
  blockedSubgroups: [],
  autoSubscribePolicy: "ask_first",
  updatedAt: "",
};

function dedupeStrings(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

function normalizeMinScore(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const clamped = Math.max(0, Math.min(10, value));
  return Math.round(clamped * 10) / 10;
}

function cloneProfile(profile: AgentTasteProfile): AgentTasteProfile {
  const cloned: AgentTasteProfile = {
    favoriteGenres: [...profile.favoriteGenres],
    dislikedGenres: [...profile.dislikedGenres],
    preferredQuality: profile.preferredQuality,
    preferredLang: profile.preferredLang,
    preferredSubgroups: [...profile.preferredSubgroups],
    blockedSubgroups: [...profile.blockedSubgroups],
    autoSubscribePolicy: profile.autoSubscribePolicy,
    updatedAt: profile.updatedAt,
  };
  if (profile.minScore !== undefined) {
    cloned.minScore = profile.minScore;
  }
  if (profile.notes !== undefined) {
    cloned.notes = profile.notes;
  }
  return cloned;
}

function normalizeProfile(raw: unknown): AgentTasteProfile {
  const base = cloneProfile(DEFAULT_AGENT_PROFILE);
  if (!raw || typeof raw !== "object") return base;
  const data = raw as Record<string, unknown>;

  if (Array.isArray(data.favoriteGenres)) {
    base.favoriteGenres = dedupeStrings(data.favoriteGenres);
  }
  if (Array.isArray(data.dislikedGenres)) {
    base.dislikedGenres = dedupeStrings(data.dislikedGenres);
  }
  const minScore = normalizeMinScore(data.minScore);
  if (minScore !== undefined) {
    base.minScore = minScore;
  }
  if (
    typeof data.preferredQuality === "string" &&
    VALID_QUALITIES.has(data.preferredQuality as QualityPreference)
  ) {
    base.preferredQuality = data.preferredQuality as QualityPreference;
  }
  if (
    typeof data.preferredLang === "string" &&
    VALID_LANGS.has(data.preferredLang as LangPreference)
  ) {
    base.preferredLang = data.preferredLang as LangPreference;
  }
  if (Array.isArray(data.preferredSubgroups)) {
    base.preferredSubgroups = dedupeStrings(data.preferredSubgroups);
  }
  if (Array.isArray(data.blockedSubgroups)) {
    base.blockedSubgroups = dedupeStrings(data.blockedSubgroups);
  }
  if (
    typeof data.autoSubscribePolicy === "string" &&
    VALID_POLICIES.has(data.autoSubscribePolicy as AgentAutoSubscribePolicy)
  ) {
    base.autoSubscribePolicy = data.autoSubscribePolicy as AgentAutoSubscribePolicy;
  }
  if (typeof data.notes === "string") {
    const trimmed = data.notes.trim();
    if (trimmed) base.notes = trimmed;
  }
  if (typeof data.updatedAt === "string") {
    base.updatedAt = data.updatedAt;
  }
  return base;
}

export class AgentProfileService {
  constructor(private kv: KVNamespace) {}

  async getProfile(): Promise<AgentTasteProfile> {
    try {
      const raw = await this.kv.get<unknown>(KV_KEYS.AGENT_PROFILE, "json");
      return normalizeProfile(raw);
    } catch (err) {
      console.warn("[AgentProfile] Error reading profile from KV:", err);
      return cloneProfile(DEFAULT_AGENT_PROFILE);
    }
  }

  async updateProfile(
    patch: Partial<
      Omit<AgentTasteProfile, "updatedAt" | "minScore" | "notes">
    > & {
      minScore?: number | null;
      notes?: string | null;
    }
  ): Promise<AgentTasteProfile> {
    const current = await this.getProfile();
    const next = cloneProfile(current);

    if (Array.isArray(patch.favoriteGenres)) {
      next.favoriteGenres = dedupeStrings(patch.favoriteGenres);
    }
    if (Array.isArray(patch.dislikedGenres)) {
      next.dislikedGenres = dedupeStrings(patch.dislikedGenres);
    }
    if (Array.isArray(patch.preferredSubgroups)) {
      next.preferredSubgroups = dedupeStrings(patch.preferredSubgroups);
    }
    if (Array.isArray(patch.blockedSubgroups)) {
      next.blockedSubgroups = dedupeStrings(patch.blockedSubgroups);
    }

    if (Object.prototype.hasOwnProperty.call(patch, "minScore")) {
      if (patch.minScore === null) {
        delete next.minScore;
      } else {
        const normalized = normalizeMinScore(patch.minScore);
        if (normalized !== undefined) {
          next.minScore = normalized;
        }
      }
    }

    if (
      patch.preferredQuality !== undefined &&
      VALID_QUALITIES.has(patch.preferredQuality)
    ) {
      next.preferredQuality = patch.preferredQuality;
    }
    if (
      patch.preferredLang !== undefined &&
      VALID_LANGS.has(patch.preferredLang)
    ) {
      next.preferredLang = patch.preferredLang;
    }
    if (
      patch.autoSubscribePolicy !== undefined &&
      VALID_POLICIES.has(patch.autoSubscribePolicy)
    ) {
      next.autoSubscribePolicy = patch.autoSubscribePolicy;
    }

    if (Object.prototype.hasOwnProperty.call(patch, "notes")) {
      if (patch.notes === null) {
        delete next.notes;
      } else if (typeof patch.notes === "string") {
        const trimmed = patch.notes.trim();
        if (trimmed) {
          next.notes = trimmed;
        } else {
          delete next.notes;
        }
      }
    }

    next.updatedAt = new Date().toISOString();
    await this.kv.put(KV_KEYS.AGENT_PROFILE, JSON.stringify(next));
    return next;
  }
}

export function evaluateAnimeCandidate(
  candidate: {
    tags?: string[];
    summary?: string;
    score?: number;
    officialTitle?: string;
  },
  profile: AgentTasteProfile
): CandidateFitEvaluation {
  const tags = (candidate.tags || []).map((t) => t.trim()).filter(Boolean);
  const tagLowers = tags.map((t) => t.toLowerCase());
  const haystack = [
    candidate.officialTitle || "",
    candidate.summary || "",
    ...tags,
  ]
    .join(" ")
    .toLowerCase();

  const matchesGenre = (genre: string): boolean => {
    const g = genre.trim().toLowerCase();
    if (!g) return false;
    return (
      tagLowers.some((t) => t === g || t.includes(g)) || haystack.includes(g)
    );
  };

  const matchedFavorites = profile.favoriteGenres.filter(matchesGenre);
  const matchedDislikes = profile.dislikedGenres.filter(matchesGenre);
  const reasons: string[] = [];

  const hasScore =
    typeof candidate.score === "number" && Number.isFinite(candidate.score);
  const score = hasScore ? (candidate.score as number) : undefined;

  let passesMinScore = true;
  if (profile.minScore !== undefined) {
    if (score === undefined) {
      reasons.push("暂无评分，未触发最低分过滤");
    } else if (score >= profile.minScore) {
      reasons.push(`评分 ${score} 达到门槛 ${profile.minScore}`);
    } else {
      passesMinScore = false;
      reasons.push(`评分 ${score} 低于门槛 ${profile.minScore}`);
    }
  } else if (score !== undefined) {
    reasons.push(`Bangumi 评分 ${score}`);
  }

  let fitScore = 50;
  if (score !== undefined) {
    if (score >= 8.0) fitScore += 20;
    else if (score >= 7.5) fitScore += 15;
    else if (score >= 7.0) fitScore += 8;
    else if (score < 6.0) fitScore -= 15;

    if (profile.minScore !== undefined && score < profile.minScore) {
      fitScore -= 15;
      if (score < profile.minScore - 0.5) {
        fitScore -= 10;
      }
    }
  }

  if (matchedFavorites.length > 0) {
    fitScore += 15 * Math.min(matchedFavorites.length, 3);
    reasons.push(`命中偏好标签: ${matchedFavorites.join("、")}`);
  }

  if (matchedDislikes.length > 0) {
    fitScore -= 30 * Math.min(matchedDislikes.length, 3);
    reasons.push(`命中避雷标签: ${matchedDislikes.join("、")}`);
  }

  fitScore = Math.max(0, Math.min(100, Math.round(fitScore)));

  let verdict: CandidateFitVerdict;
  if (
    matchedDislikes.length > 0 ||
    (profile.minScore !== undefined &&
      score !== undefined &&
      score < profile.minScore - 0.5)
  ) {
    verdict = "mismatch";
  } else if (
    passesMinScore &&
    (matchedFavorites.length > 0 || (score !== undefined && score >= 7.8))
  ) {
    verdict = "strong_match";
  } else {
    verdict = "possible_match";
  }

  return {
    verdict,
    fitScore,
    matchedFavorites,
    matchedDislikes,
    passesMinScore,
    reasons,
  };
}

export function rankClustersForProfile(
  clusters: AnimeReleaseGroupCluster[],
  profile: AgentTasteProfile
): RankedClusterItem[] {
  const ranked: RankedClusterItem[] = clusters.map((cluster) => {
    const firstRel = cluster.releases[0];
    const reasons: string[] = [];

    let score = firstRel
      ? ReleaseClusterService.scoreRelease(firstRel, {
          preferredQuality: profile.preferredQuality,
          preferredLang: profile.preferredLang,
        })
      : 0;

    if (firstRel) {
      reasons.push(`基础质量与语言分 ${score}`);
    }

    if (cluster.isBatch) {
      score += 20;
      reasons.push("包含合集/批量包 (+20)");
    }

    const coverageBonus = Math.min(cluster.episodeCount * 2, 30);
    if (coverageBonus > 0) {
      score += coverageBonus;
      reasons.push(`集数覆盖 ${cluster.episodeCount} 集 (+${coverageBonus})`);
    }

    const groupLower = (cluster.groupName || "").toLowerCase();
    const titleLower = (firstRel?.rawTitle || "").toLowerCase();

    const matchedPreferred = profile.preferredSubgroups.find((g) => {
      const gl = g.trim().toLowerCase();
      return gl.length > 0 && (groupLower.includes(gl) || titleLower.includes(gl));
    });
    if (matchedPreferred) {
      score += 150;
      reasons.push(`匹配偏好字幕组: ${matchedPreferred} (+150)`);
    }

    const matchedBlocked = profile.blockedSubgroups.find((g) => {
      const gl = g.trim().toLowerCase();
      return gl.length > 0 && (groupLower.includes(gl) || titleLower.includes(gl));
    });
    const blocked = Boolean(matchedBlocked);
    if (matchedBlocked) {
      score -= 500;
      reasons.push(`命中屏蔽字幕组: ${matchedBlocked} (-500)`);
    }

    return {
      cluster,
      score,
      blocked,
      reasons,
    };
  });

  return ranked.sort((a, b) => {
    if (a.blocked !== b.blocked) return a.blocked ? 1 : -1;
    return b.score - a.score;
  });
}

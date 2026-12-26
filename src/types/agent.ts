import type { BangumiAnimeMeta, BangumiCandidate } from "./anime";
import type { AnimeReleaseGroupCluster } from "./cluster";
import type { Env } from "./index";
import type { LangPreference, QualityPreference } from "./subscription";

export type AgentAutoSubscribePolicy = "ask_first" | "auto_high_confidence";

export interface AgentTasteProfile {
  favoriteGenres: string[];
  dislikedGenres: string[];
  minScore?: number;
  preferredQuality: QualityPreference;
  preferredLang: LangPreference;
  preferredSubgroups: string[];
  blockedSubgroups: string[];
  autoSubscribePolicy: AgentAutoSubscribePolicy;
  notes?: string;
  updatedAt: string;
}

export type CandidateFitVerdict = "strong_match" | "possible_match" | "mismatch";

export interface CandidateFitEvaluation {
  verdict: CandidateFitVerdict;
  fitScore: number;
  matchedFavorites: string[];
  matchedDislikes: string[];
  passesMinScore: boolean;
  reasons: string[];
}

export interface RankedClusterItem {
  cluster: AnimeReleaseGroupCluster;
  score: number;
  blocked: boolean;
  reasons: string[];
}

export interface BangumiCalendarItem {
  subjectId: number;
  name: string;
  nameCn: string;
  officialTitle: string;
  airDate?: string;
  airWeekday: number;
  score?: number;
  rank?: number;
  doingCount?: number;
  summary?: string;
}

export interface BangumiCalendarDay {
  weekday: number;
  weekdayLabel: string;
  items: BangumiCalendarItem[];
}

export interface BangumiDiscoverFilter {
  keyword?: string;
  tags?: string[];
  airDateFrom?: string;
  airDateTo?: string;
  minScore?: number;
  maxScore?: number;
  sort?: "score" | "heat" | "rank" | "match";
  limit?: number;
  offset?: number;
  nsfw?: boolean;
}

export interface BangumiDiscoverItem extends BangumiCandidate {
  summary?: string;
  rank?: number;
  tags?: string[];
}

export interface BangumiSubjectDetail extends BangumiAnimeMeta {
  rank?: number;
  tags: Array<{ name: string; count: number }>;
  metaTags: string[];
  collection?: {
    wish?: number;
    collect?: number;
    doing?: number;
    onHold?: number;
    dropped?: number;
  };
  relations?: Array<{
    subjectId: number;
    relation: string;
    name: string;
    nameCn: string;
  }>;
}

export interface McpJsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface McpJsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface McpJsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: McpJsonRpcError;
}

export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

export interface McpToolContext {
  env: Env;
  detectedHost: string;
}

export interface McpToolExecutionResult {
  data: unknown;
  summary?: string;
  isError?: boolean;
}

export interface McpRegisteredTool {
  definition: McpToolDefinition;
  handler: (
    args: Record<string, unknown>,
    ctx: McpToolContext
  ) => Promise<McpToolExecutionResult>;
}

export interface McpResourceDefinition {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpPromptArgument {
  name: string;
  description: string;
  required?: boolean;
}

export interface McpPromptDefinition {
  name: string;
  description: string;
  arguments?: McpPromptArgument[];
}

import { SourceType } from "./anime";

export type QualityPreference = "any" | "1080p" | "4K" | "720p";
export type LangPreference = "any" | "CHS_JP" | "CHS_CHT" | "CHS" | "CHT";
export type SubscriptionStatus = "active" | "paused" | "finished";

export interface PendingOrganizeItem {
  episode: number;
  rawEpisode?: number;
  hash: string;
  rawTitle: string;
  pushedAt: string;
  attempts: number;
  lastAttemptAt?: string;
  lastError?: string;
  failed?: boolean;
}

export interface AnimeSubscription {
  id: string; // e.g. "sub_400602" or hash
  animeName: string; // User input query (e.g. "芙莉莲")
  officialTitle: string; // Bangumi official name (e.g. "葬送的芙莉莲")
  japaneseName?: string; // Bangumi original title (e.g. "葬送のフリーレン")
  subgroup?: string; // e.g. "喵萌奶茶屋" or empty
  season: number; // Season number (e.g. 1)
  targetCid: string; // 115 target folder CID
  targetPath: string; // 115 human readable path
  downloadedEpisodes: number[]; // e.g. [1, 2]
  totalEps?: number; // Total episodes from Bangumi (e.g. 28)
  source: SourceType; // "auto" | "mikan" | "dmhy"
  status: SubscriptionStatus; // active | paused | finished
  createdAt: string; // ISO date
  lastCheckedAt: string; // ISO date
  lastDownloadedAt?: string; // ISO date
  subjectId?: number;
  airDate?: string;
  airWeekday?: number;
  lastSubgroup?: string;
  preferredQuality?: QualityPreference;
  preferredLang?: LangPreference;
  episodeOffset?: number;
  startEpisode?: number;
  pendingOrganize?: PendingOrganizeItem[];
  finishedAt?: string;
  consecutiveFailures?: number;
  lastError?: string;
  lastErrorAt?: string;
  agentNote?: string;
  tags?: string[];
}

export interface SubscriptionStore {
  subscriptions: AnimeSubscription[];
}

export type SubscriptionActivityType =
  | "new_episodes"
  | "organized"
  | "finished"
  | "alert";

export interface SubscriptionActivityEvent {
  id: string;
  timestamp: string;
  type: SubscriptionActivityType;
  subscriptionId: string;
  officialTitle: string;
  season: number;
  episodes?: number[];
  subgroup?: string;
  detail?: string;
}

export interface SubscriptionActivityStore {
  events: SubscriptionActivityEvent[];
}

export interface SubscriptionDigestState {
  lastDailyDate?: string;
  lastWeeklyKey?: string;
}

export interface CheckSubUpdateDetail {
  subscriptionId: string;
  officialTitle: string;
  season: number;
  episodes: number[];
  subgroup?: string;
  organizedNow: boolean;
  pendingCount: number;
  finishedNow: boolean;
}

export interface CheckSubOrganizedDetail {
  subscriptionId: string;
  officialTitle: string;
  season: number;
  episodes: number[];
  renamedCount: number;
}

export interface CheckSubAlertDetail {
  subscriptionId: string;
  officialTitle: string;
  season: number;
  reason: string;
  consecutiveFailures?: number;
  staleHours?: number;
}

export interface CheckSubResult {
  total: number;
  checked: number;
  updated: number;
  newEpisodesCount: number;
  details: string[];
  deferred?: number;
  organizedCount?: number;
  finishedCount?: number;
  alertsCount?: number;
  updates?: CheckSubUpdateDetail[];
  organizedDetails?: CheckSubOrganizedDetail[];
  alertDetails?: CheckSubAlertDetail[];
  finishedTitles?: string[];
}

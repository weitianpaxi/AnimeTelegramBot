import { SourceType } from "./anime";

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
  status: "active" | "paused" | "finished"; // active | paused | finished
  createdAt: string; // ISO date
  lastCheckedAt: string; // ISO date
  lastDownloadedAt?: string; // ISO date
}

export interface SubscriptionStore {
  subscriptions: AnimeSubscription[];
}

export interface CheckSubResult {
  total: number;
  checked: number;
  updated: number;
  newEpisodesCount: number;
  details: string[];
}

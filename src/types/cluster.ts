import { AnimeRelease } from "./anime";

export interface AnimeReleaseGroupCluster {
  clusterId: string; // e.g. "c0", "c1"
  groupName: string; // Subtitle group name
  quality: string; // e.g. "1080p", "4K", "720p"
  lang: string; // e.g. "简日双语", "简繁内封", "繁体中文"
  isBatch: boolean; // Contains full season batch pack
  episodeCount: number; // Number of available episodes
  totalSizeBytes?: number; // Total size in bytes
  totalSizeFormatted: string; // e.g. "14.8 GB"
  releases: AnimeRelease[]; // List of releases belonging to this cluster
}

export interface SearchSessionData {
  sessionId: string; // e.g. "s_1787599999_xyz"
  animeName: string; // User input query
  officialTitle: string; // Bangumi official name
  originalTitle?: string; // Japanese original title
  season: number; // Season number
  isMultiSeason?: boolean; // Whether franchise has multiple seasons
  subjectId?: number;
  airDate?: string;
  year?: string;
  totalEps?: number;
  score?: number;
  clusters: AnimeReleaseGroupCluster[];
  createdAt: number;
}

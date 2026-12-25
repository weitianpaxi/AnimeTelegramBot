export type SourceType = "auto" | "mikan" | "dmhy";

export type SubtitleLangTag = "CHS_JP" | "CHS_CHT" | "CHS" | "CHT";

export interface AnimeRelease {
  rawTitle: string;
  magnet: string;
  group: string;
  episodes: number[];
  isBatch: boolean;
  quality: string;
  lang: string;
  langTag?: SubtitleLangTag;
  size?: number; // Size in bytes
  sizeFormatted?: string; // e.g. "650 MB" or "1.2 GB"
  pubDate?: string;
  source?: string;
}

export interface ParsedTitleInfo {
  rawTitle: string;
  group: string;
  quality: string;
  lang: string;
  langTag?: SubtitleLangTag;
  isBatch: boolean;
  episodes: number[];
}

export interface SearchAnimeOptions {
  name: string;
  japaneseName?: string;
  rawQuery?: string;
  subgroup?: string;
  source?: SourceType;
}

export interface AnimeProvider {
  readonly name: string;
  readonly displayName: string;
  search(animeName: string, subgroup?: string): Promise<AnimeRelease[]>;
}

export interface BangumiAnimeMeta {
  subjectId: number;
  name: string; // Japanese original title (e.g. 葬送のフリーレン)
  nameCn: string; // Official Chinese title (e.g. 葬送的芙莉莲)
  officialTitle: string; // Priority: nameCn || name
  season: number; // Real season number (1, 2, 3...)
  isMultiSeason?: boolean; // True if franchise has multiple seasons
  airDate?: string; // e.g. "2023-09-29"
  year?: string; // e.g. "2023"
  totalEps?: number; // Total episodes (e.g. 28)
  platform?: string; // "TV" | "OVA" | "Movie" | "WEB"
  summary?: string;
  score?: number;
}

export interface BangumiEpisodeInfo {
  id: number;
  type: number; // 0 = main episode
  sort: number;
  ep?: number;
  name: string;
  nameCn: string;
  airdate: string; // YYYY-MM-DD or ""
}

export interface BangumiCandidate {
  subjectId: number;
  name: string;
  nameCn: string;
  officialTitle: string;
  season: number;
  isMultiSeason?: boolean;
  airDate?: string;
  year?: string;
  totalEps?: number;
  score?: number;
  platform?: string;
}

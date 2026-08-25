export type SourceType = "auto" | "mikan" | "dmhy";

export interface AnimeRelease {
  rawTitle: string;
  magnet: string;
  group: string;
  episodes: number[];
  isBatch: boolean;
  quality: string;
  lang: string;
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
  isBatch: boolean;
  episodes: number[];
}

export interface SearchAnimeOptions {
  name: string;
  subgroup?: string;
  source?: SourceType;
}

export interface AnimeProvider {
  readonly name: string;
  readonly displayName: string;
  search(animeName: string, subgroup?: string): Promise<AnimeRelease[]>;
}

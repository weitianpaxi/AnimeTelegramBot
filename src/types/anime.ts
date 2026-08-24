export interface AnimeRelease {
  rawTitle: string;
  magnet: string;
  group: string;
  episodes: number[];
  isBatch: boolean;
  quality: string;
  lang: string;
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
}

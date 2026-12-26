import { DEFAULT_USER_AGENT } from "../config/constants";
import {
  LoginSession,
  U115OfflineTaskResponse,
  U115QrTokenData,
  U115UserInfo,
} from "../types";

import * as auth from "./u115/auth";
import * as fs from "./u115/fs";
import * as offline from "./u115/offline";
import * as organize from "./u115/organize";
import * as stream from "./u115/stream";

export { buildAnimeSeasonPath, formatSeasonFolderName, sanitizeDriveName } from "./u115/fs";

export class U115Client {
  private cookie: string;
  private headers: HeadersInit;

  constructor(cookie: string) {
    this.cookie = cookie;
    this.headers = {
      "User-Agent": DEFAULT_USER_AGENT,
      Origin: "https://115.com",
      Referer: "https://115.com/",
      Cookie: this.cookie,
    };
  }

  getHeaders(): HeadersInit {
    return this.headers;
  }

  getCookie(): string {
    return this.cookie;
  }

  // --- Static Auth Methods ---
  static async requestQrToken(): Promise<U115QrTokenData | null> {
    return auth.requestQrToken();
  }

  static getQrImageUrl(uid: string): string {
    return auth.getQrImageUrl(uid);
  }

  static async getQrStatus(session: LoginSession): Promise<{ status: number; msg?: string }> {
    return auth.getQrStatus(session);
  }

  static async loginWithQr(uid: string): Promise<{ cookie: string; user_name: string } | null> {
    return auth.loginWithQr(uid);
  }

  // --- Auth Instance Methods ---
  async getUserInfo(): Promise<U115UserInfo | null> {
    return auth.getUserInfo(this.headers);
  }

  // --- File System & Navigation Methods ---
  async listSubFolders(
    cid: string
  ): Promise<{ folders: Array<{ cid: string; name: string }>; currentPath: string; parentCid: string }> {
    return fs.listSubFolders(this, cid);
  }

  async listFiles(cid: string): Promise<any[]> {
    return fs.listFiles(this, cid);
  }

  async listFilesStrict(cid: string): Promise<any[]> {
    return fs.listFilesStrict(this, cid);
  }

  async mkdir(pid: string, name: string): Promise<string> {
    return fs.mkdir(this, pid, name);
  }

  async resolvePathToCid(
    pathStr: string,
    baseCid: string = "0"
  ): Promise<{ cid: string; path: string }> {
    return fs.resolvePathToCid(this, pathStr, baseCid);
  }

  async ensureAnimeDir(
    animeName: string,
    season: number = 1,
    rootCid: string = "0"
  ): Promise<string> {
    return fs.ensureAnimeDir(this, animeName, season, rootCid);
  }

  async ensureDirectDownloadDir(
    rootCid: string = "0",
    folderName: string = "磁力下载"
  ): Promise<{ cid: string; path: string }> {
    return fs.ensureDirectDownloadDir(this, rootCid, folderName);
  }

  async moveFiles(targetCid: string, fids: string[]): Promise<boolean> {
    return fs.moveFiles(this, targetCid, fids);
  }

  async renameFile(fid: string, newName: string): Promise<boolean> {
    return fs.renameFile(this, fid, newName);
  }

  async deleteFiles(fids: string[]): Promise<boolean> {
    return fs.deleteFiles(this, fids);
  }

  // --- Offline Tasks Methods ---
  async addOfflineTasks(
    magnets: string[],
    targetCid: string
  ): Promise<U115OfflineTaskResponse> {
    return offline.addOfflineTasks(this, magnets, targetCid);
  }

  async deleteOfflineTasks(hashes: string[], deleteFilesFlag: boolean = true): Promise<boolean> {
    return offline.deleteOfflineTasks(this, hashes, deleteFilesFlag);
  }

  async getOfflineTasks(): Promise<any[]> {
    return offline.getOfflineTasks(this);
  }

  async findTaskVideoFile(
    taskHash: string,
    targetCid: string,
    fallbackName?: string
  ): Promise<{
    status: "completed" | "downloading" | "failed" | "not_found";
    percentDone?: number;
    video?: {
      fid: string;
      name: string;
      pickcode: string;
      size: number;
    };
    taskFolderCid?: string;
    error_msg?: string;
  }> {
    return offline.findTaskVideoFile(this, taskHash, targetCid, fallbackName);
  }

  // --- Organization & Cleaning Methods ---
  async findMainVideoFile(targetCid: string): Promise<{
    fid: string;
    name: string;
    pickcode: string;
    size: number;
  } | null> {
    return organize.findMainVideoFile(this, targetCid);
  }

  async cleanJunkAndEmptyFolders(targetCid: string): Promise<{
    deletedJunkCount: number;
    deletedEmptyDirsCount: number;
    preservedVideosCount: number;
    preservedSubsCount: number;
  }> {
    return organize.cleanJunkAndEmptyFolders(this, targetCid);
  }

  async scanSeasonEpisodes(
    seasonCid: string,
    episodeOffset: number = 0,
    strict: boolean = false
  ): Promise<number[]> {
    return organize.scanSeasonEpisodes(this, seasonCid, episodeOffset, strict);
  }

  async organizeSeasonDir(
    animeName: string,
    season: number = 1,
    targetCid?: string,
    rootCid: string = "0",
    explicitOfficialName?: string,
    episodeOffset: number = 0
  ): Promise<{
    moved: number;
    renamed: number;
    sampleNames: string[];
    officialTitle: string;
    season: number;
    targetCid?: string;
  }> {
    return organize.organizeSeasonDir(
      this,
      animeName,
      season,
      targetCid,
      rootCid,
      explicitOfficialName,
      episodeOffset
    );
  }

  async deleteAnimeAndTasks(
    animeName: string,
    rootCid: string = "0",
    explicitCid?: string
  ): Promise<{ deletedFolder: boolean; deletedTasksCount: number; officialTitle: string }> {
    return organize.deleteAnimeAndTasks(this, animeName, rootCid, explicitCid);
  }

  // --- Stream & Video URL Methods ---
  async getVideoDownloadUrl(pickcode: string, customUa?: string): Promise<{
    state: boolean;
    file_url?: string;
    file_name?: string;
    file_size?: number;
    error_msg?: string;
  }> {
    return stream.getVideoDownloadUrl(this, pickcode, customUa);
  }
}

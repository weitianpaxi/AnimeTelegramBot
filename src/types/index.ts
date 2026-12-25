import { SourceType } from "./anime";

export * from "./115";
export * from "./agent";
export * from "./anime";
export * from "./cluster";
export * from "./subscription";
export * from "./telegram";

export interface Env {
  CONFIG_KV: KVNamespace;
  TG_BOT_TOKEN: string;
  TG_ADMIN_ID: string;
  WORKER_DOMAIN?: string;
  TG_WEBHOOK_SECRET?: string;
  STREAM_SECRET?: string;
  MCP_AUTH_TOKEN?: string;
}

export interface UserConfig {
  cookie: string;
  user_name?: string;
  anime_root_cid?: string;
  anime_root_path?: string;
  magnet_root_cid?: string;
  magnet_root_path?: string;
  preferred_source?: SourceType;
  worker_domain?: string;
  updated_at: string;
}

export interface LoginSession {
  uid: string;
  time: number;
  sign: string;
  created_at?: number;
}

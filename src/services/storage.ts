import { LoginSession, UserConfig } from "../types";
import { KV_KEYS } from "../config/constants";

export interface PendingMagnetsPayload {
  magnets: string[];
  names: (string | undefined)[];
}

export class StorageService {
  private static readonly ACTION_SESSION_PREFIX = "action_sess:";
  private kv: KVNamespace;

  constructor(kv: KVNamespace) {
    this.kv = kv;
  }

  getKv(): KVNamespace {
    return this.kv;
  }

  /**
   * Retrieves the saved 115 user configuration from KV.
   */
  async getUserConfig(): Promise<UserConfig | null> {
    const data = await this.kv.get(KV_KEYS.CONFIG);
    if (!data) return null;
    try {
      return JSON.parse(data) as UserConfig;
    } catch {
      return null;
    }
  }

  /**
   * Saves or updates the 115 user configuration in KV.
   */
  async saveUserConfig(config: UserConfig): Promise<void> {
    await this.kv.put(KV_KEYS.CONFIG, JSON.stringify(config));
  }

  /**
   * Automatically records or updates the live Worker domain if not explicitly set to a custom domain.
   * Never persists workers.dev domains or overwrites an existing non-workers.dev domain.
   */
  async updateWorkerDomainIfEmpty(detectedHost: string): Promise<void> {
    const host = detectedHost.trim();
    if (!host || host.toLowerCase().includes("workers.dev")) return;

    const config = (await this.getUserConfig()) || {
      cookie: "",
      updated_at: new Date().toISOString(),
    };

    if (config.worker_domain && !config.worker_domain.toLowerCase().includes("workers.dev")) {
      return;
    }

    config.worker_domain = host;
    config.updated_at = new Date().toISOString();
    await this.saveUserConfig(config);
  }

  /**
   * Saves a temporary login session for 115 QR authentication.
   */
  async saveLoginSession(session: LoginSession, ttlSeconds: number = KV_KEYS.DEFAULT_SESSION_TTL): Promise<void> {
    const key = `${KV_KEYS.LOGIN_SESSION_PREFIX}${session.uid}`;
    await this.kv.put(key, JSON.stringify(session), { expirationTtl: ttlSeconds });
  }

  /**
   * Retrieves a temporary login session by UID.
   */
  async getLoginSession(uid: string): Promise<LoginSession | null> {
    const key = `${KV_KEYS.LOGIN_SESSION_PREFIX}${uid}`;
    const data = await this.kv.get(key);
    if (!data) return null;
    try {
      return JSON.parse(data) as LoginSession;
    } catch {
      return null;
    }
  }

  /**
   * Deletes a login session once completed or invalid.
   */
  async deleteLoginSession(uid: string): Promise<void> {
    const key = `${KV_KEYS.LOGIN_SESSION_PREFIX}${uid}`;
    await this.kv.delete(key);
  }

  /**
   * Saves pending magnets (and optional display names) for a user during first-time directory configuration (10 minutes TTL).
   */
  async savePendingMagnets(
    chatId: number | string,
    magnets: string[],
    names?: (string | undefined)[]
  ): Promise<void> {
    const key = `${KV_KEYS.PENDING_MAGNET_PREFIX}${chatId}`;
    const payload: PendingMagnetsPayload = {
      magnets,
      names: magnets.map((_, idx) => names?.[idx]),
    };
    await this.kv.put(key, JSON.stringify(payload), { expirationTtl: 600 });
  }

  /**
   * Retrieves pending magnets and associated display names (supports legacy string[] and object formats).
   */
  async getPendingMagnetsDetailed(
    chatId: number | string
  ): Promise<PendingMagnetsPayload | null> {
    const key = `${KV_KEYS.PENDING_MAGNET_PREFIX}${chatId}`;
    const data = await this.kv.get(key);
    if (!data) return null;
    try {
      const parsed = JSON.parse(data);
      if (Array.isArray(parsed)) {
        const magnets = parsed.filter((m): m is string => typeof m === "string");
        return {
          magnets,
          names: magnets.map(() => undefined),
        };
      }
      if (parsed && typeof parsed === "object" && Array.isArray(parsed.magnets)) {
        const magnets = parsed.magnets.filter((m: unknown): m is string => typeof m === "string");
        const rawNames = Array.isArray(parsed.names) ? parsed.names : [];
        const names = magnets.map((_: string, idx: number) =>
          typeof rawNames[idx] === "string" ? rawNames[idx] : undefined
        );
        return { magnets, names };
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Retrieves pending magnets for a user (backward-compatible string[] projection).
   */
  async getPendingMagnets(chatId: number | string): Promise<string[] | null> {
    const detailed = await this.getPendingMagnetsDetailed(chatId);
    return detailed ? detailed.magnets : null;
  }

  /**
   * Deletes pending magnets for a user.
   */
  async deletePendingMagnets(chatId: number | string): Promise<void> {
    const key = `${KV_KEYS.PENDING_MAGNET_PREFIX}${chatId}`;
    await this.kv.delete(key);
  }

  /**
   * Saves a compact action session in KV and returns a short ID (<= 16 chars)
   * so Telegram callback_data stays strictly under 64 bytes.
   */
  async saveActionSession<T>(payload: T, ttlSeconds: number = 86400): Promise<string> {
    const ts = Date.now().toString(36).slice(-8);
    let rand = "";
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(4);
      crypto.getRandomValues(bytes);
      rand = Array.from(bytes, (b) => (b % 36).toString(36)).join("");
    } else {
      rand = Math.random().toString(36).slice(2, 6).padEnd(4, "0").slice(0, 4);
    }
    const id = `a_${ts}_${rand}`;
    const key = `${StorageService.ACTION_SESSION_PREFIX}${id}`;
    await this.kv.put(key, JSON.stringify(payload), { expirationTtl: ttlSeconds });
    return id;
  }

  /**
   * Retrieves a compact action session payload by short ID.
   */
  async getActionSession<T>(id: string): Promise<T | null> {
    if (!id) return null;
    const key = `${StorageService.ACTION_SESSION_PREFIX}${id}`;
    const data = await this.kv.get(key);
    if (!data) return null;
    try {
      return JSON.parse(data) as T;
    } catch {
      return null;
    }
  }
}

import { Env, LoginSession, UserConfig } from "../types";
import { KV_KEYS } from "../config/constants";

export class StorageService {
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
   * Automatically records or updates the live Worker domain if not explicitly set to custom.
   */
  async updateWorkerDomainIfEmpty(detectedHost: string): Promise<void> {
    if (!detectedHost) return;
    const config = (await this.getUserConfig()) || {
      cookie: "",
      updated_at: new Date().toISOString(),
    };
    // Only upgrade to custom domain; never downgrade a custom domain or persist workers.dev
    if (detectedHost.includes("weitianshu.me")) {
      if (config.worker_domain !== "play.weitianshu.me") {
        config.worker_domain = "play.weitianshu.me";
        await this.saveUserConfig(config);
      }
    } else if (!detectedHost.includes("workers.dev") && (!config.worker_domain || config.worker_domain.includes("workers.dev"))) {
      config.worker_domain = detectedHost;
      await this.saveUserConfig(config);
    }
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
   * Saves pending magnets for a user during first-time directory configuration (10 minutes TTL).
   */
  async savePendingMagnets(chatId: number | string, magnets: string[]): Promise<void> {
    const key = `${KV_KEYS.PENDING_MAGNET_PREFIX}${chatId}`;
    await this.kv.put(key, JSON.stringify(magnets), { expirationTtl: 600 });
  }

  /**
   * Retrieves pending magnets for a user.
   */
  async getPendingMagnets(chatId: number | string): Promise<string[] | null> {
    const key = `${KV_KEYS.PENDING_MAGNET_PREFIX}${chatId}`;
    const data = await this.kv.get(key);
    if (!data) return null;
    try {
      return JSON.parse(data) as string[];
    } catch {
      return null;
    }
  }

  /**
   * Deletes pending magnets for a user.
   */
  async deletePendingMagnets(chatId: number | string): Promise<void> {
    const key = `${KV_KEYS.PENDING_MAGNET_PREFIX}${chatId}`;
    await this.kv.delete(key);
  }
}

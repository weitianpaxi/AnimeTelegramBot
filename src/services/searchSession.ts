import { SearchSessionData } from "../types";

export class SearchSessionService {
  private static readonly PREFIX = "search_sess:";
  private static readonly TTL_SECONDS = 600; // 10 minutes

  /**
   * Saves a search session in KV and returns the generated session ID.
   */
  static async saveSession(
    kv: KVNamespace,
    data: Omit<SearchSessionData, "sessionId" | "createdAt">
  ): Promise<SearchSessionData> {
    const sessionId = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const session: SearchSessionData = {
      ...data,
      sessionId,
      createdAt: Date.now(),
    };

    const key = `${this.PREFIX}${sessionId}`;
    await kv.put(key, JSON.stringify(session), {
      expirationTtl: this.TTL_SECONDS,
    });

    return session;
  }

  /**
   * Retrieves a search session from KV by ID.
   */
  static async getSession(
    kv: KVNamespace,
    sessionId: string
  ): Promise<SearchSessionData | null> {
    try {
      const key = `${this.PREFIX}${sessionId}`;
      const raw = await kv.get(key);
      if (!raw) return null;
      return JSON.parse(raw) as SearchSessionData;
    } catch (err) {
      console.error(`[SearchSession] Error retrieving session ${sessionId}:`, err);
      return null;
    }
  }
}

import { describe, expect, it } from "vitest";
import { StorageService } from "../src/services/storage";
import { KV_KEYS } from "../src/config/constants";

class MockKVNamespace {
  public store = new Map<string, string>();
  public ttls = new Map<string, number | undefined>();

  async get(key: string): Promise<string | null> {
    return this.store.get(key) || null;
  }

  async put(
    key: string,
    value: string,
    options?: { expirationTtl?: number }
  ): Promise<void> {
    this.store.set(key, value);
    this.ttls.set(key, options?.expirationTtl);
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
    this.ttls.delete(key);
  }
}

describe("StorageService", () => {
  it("never persists workers.dev and never overwrites an existing custom worker_domain", async () => {
    const mockKv = new MockKVNamespace();
    const storage = new StorageService(mockKv as unknown as KVNamespace);

    // 1. Ignores workers.dev when empty
    await storage.updateWorkerDomainIfEmpty("my-bot.workers.dev");
    expect(await storage.getUserConfig()).toBeNull();

    // 2. Records custom domain cleanly without hardcoded domain rewriting
    await storage.updateWorkerDomainIfEmpty("api.example.com");
    let cfg = await storage.getUserConfig();
    expect(cfg?.worker_domain).toBe("api.example.com");

    // 3. Never overwrites existing non-workers.dev domain
    await storage.updateWorkerDomainIfEmpty("new.custom.com");
    cfg = await storage.getUserConfig();
    expect(cfg?.worker_domain).toBe("api.example.com");

    // 4. Upgrades legacy workers.dev domain to custom domain
    await storage.saveUserConfig({
      cookie: "test=1",
      worker_domain: "legacy.workers.dev",
      updated_at: "2026-01-01T00:00:00Z",
    });
    await storage.updateWorkerDomainIfEmpty("play.custom.com");
    cfg = await storage.getUserConfig();
    expect(cfg?.worker_domain).toBe("play.custom.com");
  });

  it("saves and retrieves detailed pending magnets while remaining backward-compatible with legacy string[]", async () => {
    const mockKv = new MockKVNamespace();
    const storage = new StorageService(mockKv as unknown as KVNamespace);
    const chatId = 999888;
    const magnets = [
      "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
      "magnet:?xt=urn:btih:fedcba9876543210fedcba9876543210fedcba98",
    ];
    const names = ["Episode 01", undefined];

    await storage.savePendingMagnets(chatId, magnets, names);
    expect(await storage.getPendingMagnets(chatId)).toEqual(magnets);
    expect(await storage.getPendingMagnetsDetailed(chatId)).toEqual({
      magnets,
      names: ["Episode 01", undefined],
    });

    // Legacy string[] format stored directly in KV
    await mockKv.put(
      `${KV_KEYS.PENDING_MAGNET_PREFIX}legacy_user`,
      JSON.stringify(magnets)
    );
    expect(await storage.getPendingMagnets("legacy_user")).toEqual(magnets);
    expect(await storage.getPendingMagnetsDetailed("legacy_user")).toEqual({
      magnets,
      names: [undefined, undefined],
    });
  });

  it("creates compact KV action sessions with ID <= 16 chars and retrieves typed payloads", async () => {
    const mockKv = new MockKVNamespace();
    const storage = new StorageService(mockKv as unknown as KVNamespace);

    const payload = {
      action: "del_task",
      hashes: ["0123456789abcdef0123456789abcdef01234567"],
      title: "Very Long Anime Title That Exceeds 64 Bytes In Callback Data",
    };

    const id = await storage.saveActionSession(payload, 3600);
    expect(id.length).toBeLessThanOrEqual(16);
    expect(id).toMatch(/^a_[a-z0-9]+_[a-z0-9]+$/);
    expect(mockKv.ttls.get(`action_sess:${id}`)).toBe(3600);

    const restored = await storage.getActionSession<typeof payload>(id);
    expect(restored).toEqual(payload);
    expect(await storage.getActionSession("nonexistent")).toBeNull();
  });
});

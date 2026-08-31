import { describe, expect, it } from "vitest";
import { cleanMagnet } from "../src/utils/parser";
import { StorageService } from "../src/services/storage";
import { U115Client } from "../src/services/u115";

class MockKV {
  private map = new Map<string, string>();
  async get(k: string): Promise<string | null> {
    return this.map.get(k) || null;
  }
  async put(k: string, v: string): Promise<void> {
    this.map.set(k, v);
  }
  async delete(k: string): Promise<void> {
    this.map.delete(k);
  }
}

describe("Magnet Extraction and Direct Download Service", () => {
  it("should extract single and multiple magnet links using regex", () => {
    const singleText = "magnet:?xt=urn:btih:69dc3e970a273eb2581ad8a23bb8e7eec829379e&dn=Sousou+no+Frieren";
    const matchesSingle = singleText.match(/magnet:\?xt=urn:btih:[a-zA-Z0-9]+[^\s]*/gi);
    expect(matchesSingle).toHaveLength(1);
    expect(matchesSingle![0]).toBe(singleText);

    const multiText = `
      这是第一集：
      magnet:?xt=urn:btih:69dc3e970a273eb2581ad8a23bb8e7eec829379e
      这是第二集：
      magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567
    `;
    const matchesMulti = multiText.match(/magnet:\?xt=urn:btih:[a-zA-Z0-9]+[^\s]*/gi);
    expect(matchesMulti).toHaveLength(2);
    expect(matchesMulti![0]).toContain("69dc3e970a273eb2581ad8a23bb8e7eec829379e");
    expect(matchesMulti![1]).toContain("0123456789abcdef0123456789abcdef01234567");
  });

  it("should normalize Base32 magnets to 40-char Hex SHA1 format", () => {
    // 32-char Base32 hash: Z5LDLXPGC6LORL55VT5SHY2GWL2IRXKD
    const base32Magnet = "magnet:?xt=urn:btih:Z5LDLXPGC6LORL55VT5SHY2GWL2IRXKD";
    const cleaned = cleanMagnet(base32Magnet);
    expect(cleaned).toMatch(/^magnet:\?xt=urn:btih:[a-f0-9]{40}$/);
    expect(cleaned).toBe("magnet:?xt=urn:btih:cf5635dde61796e8afbdacfb23e346b2f488dd43");

    const hexMagnet = "magnet:?xt=urn:btih:69dc3e970a273eb2581ad8a23bb8e7eec829379e";
    const cleanedHex = cleanMagnet(hexMagnet);
    expect(cleanedHex).toBe("magnet:?xt=urn:btih:69dc3e970a273eb2581ad8a23bb8e7eec829379e");
  });

  it("should correctly save, retrieve, and delete pending magnets in KV", async () => {
    const mockKv = new MockKV();
    const storage = new StorageService(mockKv as any);
    const chatId = 123456789;
    const testMagnets = [
      "magnet:?xt=urn:btih:69dc3e970a273eb2581ad8a23bb8e7eec829379e",
      "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
    ];

    // Initial check: empty
    expect(await storage.getPendingMagnets(chatId)).toBeNull();

    // Save
    await storage.savePendingMagnets(chatId, testMagnets);
    const retrieved = await storage.getPendingMagnets(chatId);
    expect(retrieved).toEqual(testMagnets);

    // Delete
    await storage.deletePendingMagnets(chatId);
    expect(await storage.getPendingMagnets(chatId)).toBeNull();
  });

  it("should support ensureDirectDownloadDir in U115Client", async () => {
    const client = new U115Client("test_cookie");
    // Mock mkdir
    client.mkdir = async (pid: string, name: string) => `cid_${name}_under_${pid}`;

    const res = await client.ensureDirectDownloadDir("root_100", "磁力下载");
    expect(res.cid).toBe("cid_磁力下载_under_root_100");
    expect(res.path).toBe("磁力下载");
  });
});

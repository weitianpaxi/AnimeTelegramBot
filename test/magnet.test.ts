import { describe, expect, it, vi } from "vitest";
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

  it("should recursively clean junk ad files and prune empty subfolders in U115Client", async () => {
    const client = new U115Client("test_cookie");

    // Virtual filesystem in memory for testing
    const fileSystem: Record<string, any[]> = {
      root_target: [
        { fid: "f1", n: "正片.mp4", s: 500 * 1024 * 1024 }, // 500MB video -> keep
        { fid: "f2", n: "字幕.ass", s: 80 * 1024 }, // subtitle -> keep
        { fid: "f3", n: "最新发布页_宣传.url", s: 120 }, // ad file -> delete
        { fid: "f4", n: "廣告_引流.mp4", s: 2 * 1024 * 1024 }, // 2MB ad video -> delete
        { cid: "sub_dir_1", n: "NestedJunkFolder" }, // Subfolder that only has junk
      ],
      sub_dir_1: [
        { fid: "f5", n: "index.html", s: 1024 }, // html -> delete
        { fid: "f6", n: "声明.txt", s: 512 }, // txt -> delete
      ],
    };

    const deletedFids: string[] = [];

    // Mock listFiles
    client.listFiles = async (cid: string) => {
      const items = fileSystem[cid] || [];
      // Return items that haven't been deleted
      return items.filter((it) => {
        if (it.fid && deletedFids.includes(it.fid)) return false;
        if (it.cid && deletedFids.includes(it.cid)) return false;
        return true;
      });
    };

    // Mock deleteFiles
    client.deleteFiles = async (fids: string[]) => {
      deletedFids.push(...fids);
      return true;
    };

    const stats = await client.cleanJunkAndEmptyFolders("root_target");

    // Expected:
    // f3, f4, f5, f6 deleted as junk (4 files)
    // sub_dir_1 pruned because it became empty (1 empty folder)
    // f1 preserved as video (1 video)
    // f2 preserved as sub (1 sub)
    expect(stats.deletedJunkCount).toBe(4);
    expect(stats.deletedEmptyDirsCount).toBe(1);
    expect(stats.preservedVideosCount).toBe(1);
    expect(stats.preservedSubsCount).toBe(1);

    expect(deletedFids).toContain("f3");
    expect(deletedFids).toContain("f4");
    expect(deletedFids).toContain("f5");
    expect(deletedFids).toContain("f6");
    expect(deletedFids).toContain("sub_dir_1");
  });

  it("findTaskVideoFile correctly identifies specific task and does not return older unrelated files", async () => {
    const client = new U115Client("test_cookie");

    // Mock getOfflineTasks returning task for cc72a03add8668a39139bae6d0af0ed4d8577908
    vi.spyOn(client, "getOfflineTasks").mockResolvedValue([
      {
        info_hash: "cc72a03add8668a39139bae6d0af0ed4d8577908",
        name: "cjod-342-C.torrent",
        status: 2,
        percentDone: 100,
        file_id: "cid_cjod_subfolder",
      },
      {
        info_hash: "older_hash_12345",
        name: "sdmf-052.mp4",
        status: 2,
        percentDone: 100,
        file_id: "fid_sdmf",
      },
    ]);

    // Mock listFiles:
    // When listing cid_cjod_subfolder: contains cjod-342-C.mp4
    // When listing target root 100: contains cid_cjod_subfolder AND older sdmf-052.mp4 (7GB)
    vi.spyOn(client, "listFiles").mockImplementation(async (cid: string) => {
      if (cid === "cid_cjod_subfolder") {
        return [
          {
            fid: "fid_cjod",
            n: "cjod-342-C.mp4",
            s: 2147483648,
            pc: "pc_cjod_new",
          },
        ];
      }
      return [
        {
          cid: "cid_cjod_subfolder",
          n: "cjod-342-C",
        },
        {
          fid: "fid_sdmf",
          n: "sdmf-052.mp4",
          s: 7844488000,
          pc: "pc_sdmf_old",
        },
      ];
    });

    const res = await client.findTaskVideoFile(
      "cc72a03add8668a39139bae6d0af0ed4d8577908",
      "100",
      "[javdb.com]cjod-342-C.torrent"
    );

    expect(res.status).toBe("completed");
    expect(res.video).toBeDefined();
    // Must be the new video, NOT the older larger sdmf-052.mp4!
    expect(res.video?.name).toBe("cjod-342-C.mp4");
    expect(res.video?.pickcode).toBe("pc_cjod_new");
    expect(res.taskFolderCid).toBe("cid_cjod_subfolder");
  });

  it("findTaskVideoFile reports downloading when task has not finished", async () => {
    const client = new U115Client("test_cookie");

    vi.spyOn(client, "getOfflineTasks").mockResolvedValue([
      {
        info_hash: "cc72a03add8668a39139bae6d0af0ed4d8577908",
        name: "cjod-342-C.torrent",
        status: 1,
        percentDone: 45,
      },
    ]);

    const res = await client.findTaskVideoFile(
      "cc72a03add8668a39139bae6d0af0ed4d8577908",
      "100",
      "[javdb.com]cjod-342-C.torrent"
    );

    expect(res.status).toBe("downloading");
    expect(res.percentDone).toBe(45);
    expect(res.video).toBeUndefined();
  });

  it("should gracefully recognize already exists error and proceed without failing", () => {
    const errorResponses = [
      { state: false, error_msg: "该任务已经存在", errcode: 10008 },
      { state: false, error_msg: "任务已存在", errcode: "10008" },
      { state: false, error_msg: "重复的任务", errcode: 0 },
    ];

    for (const pushRes of errorResponses) {
      const isAlreadyExists =
        !pushRes.state &&
        (String(pushRes.error_msg || "").includes("存在") ||
          String(pushRes.error_msg || "").includes("已经") ||
          String(pushRes.error_msg || "").includes("重复") ||
          String(pushRes.errcode || "") === "10008");
      expect(isAlreadyExists).toBe(true);
    }
  });
});

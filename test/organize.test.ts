import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { U115Client } from "../src/services/u115";
import { BangumiService } from "../src/services/bangumi";

interface VirtualItem {
  cid?: string;
  fid?: string;
  n: string;
  s?: number;
}

describe("115 Organize & Delete Safety Tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setupVirtualClient(fsTree: Record<string, VirtualItem[]>, offlineTasks: any[] = []) {
    const client = new U115Client("cookie=1");
    const deletedIds: string[] = [];
    const movedOps: Array<{ targetCid: string; fids: string[] }> = [];
    const renamedOps: Array<{ fid: string; newName: string }> = [];

    const findLocation = (id: string): { parentCid: string; index: number; item: VirtualItem } | null => {
      for (const [parentCid, items] of Object.entries(fsTree)) {
        const idx = items.findIndex((it) => it.fid === id || (it.cid === id && !it.fid));
        if (idx >= 0) {
          return { parentCid, index: idx, item: items[idx] };
        }
      }
      return null;
    };

    vi.spyOn(client, "getOfflineTasks").mockResolvedValue(offlineTasks);

    vi.spyOn(client, "listFilesStrict").mockImplementation(async (cid: string) => {
      if (!(cid in fsTree)) {
        throw new Error(`Directory not found: ${cid}`);
      }
      return [...fsTree[cid]];
    });

    vi.spyOn(client, "listFiles").mockImplementation(async (cid: string) => {
      return [...(fsTree[cid] || [])];
    });

    vi.spyOn(client, "moveFiles").mockImplementation(async (targetCid: string, fids: string[]) => {
      movedOps.push({ targetCid, fids: [...fids] });
      fsTree[targetCid] = fsTree[targetCid] || [];
      for (const fid of fids) {
        const loc = findLocation(fid);
        if (loc) {
          fsTree[loc.parentCid].splice(loc.index, 1);
          fsTree[targetCid].push(loc.item);
        }
      }
      return true;
    });

    vi.spyOn(client, "deleteFiles").mockImplementation(async (ids: string[]) => {
      deletedIds.push(...ids);
      for (const id of ids) {
        const loc = findLocation(id);
        if (loc) {
          loc.item.cid && delete fsTree[loc.item.cid];
          fsTree[loc.parentCid].splice(loc.index, 1);
        }
      }
      return true;
    });

    vi.spyOn(client, "renameFile").mockImplementation(async (fid: string, newName: string) => {
      renamedOps.push({ fid, newName });
      const loc = findLocation(fid);
      if (loc) {
        loc.item.n = newName;
        return true;
      }
      return false;
    });

    return { client, deletedIds, movedOps, renamedOps };
  }

  it("refuses immediately if targetCid is '0' (root directory)", async () => {
    const client = new U115Client("cookie=1");
    const listSpy = vi.spyOn(client, "listFilesStrict");
    const deleteSpy = vi.spyOn(client, "deleteFiles");

    await expect(
      client.organizeSeasonDir("葬送的芙莉莲", 1, "0", "0", "葬送的芙莉莲")
    ).rejects.toThrow("Refusing to organize 115 root directory (CID 0)");

    expect(listSpy).not.toHaveBeenCalled();
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it("recursively flattens multi-level subdirectories and only deletes verified empty folders", async () => {
    const fsTree: Record<string, VirtualItem[]> = {
      cid_season: [
        { cid: "cid_bdrip", n: "BDRip" }, // 0 direct files! Only nested sub-subfolders + junk
      ],
      cid_bdrip: [
        { cid: "cid_episodes", n: "Episodes" },
        { cid: "cid_subs", n: "Subs" },
        { fid: "fid_ad", n: "宣传.url", s: 120 },
      ],
      cid_episodes: [
        { fid: "fid_ep1", n: "[Group] Frieren - 01 [1080p].mkv", s: 600 * 1024 * 1024 },
        { fid: "fid_small_ad", n: "promo.mp4", s: 2 * 1024 * 1024 }, // < 10MB junk
      ],
      cid_subs: [
        { fid: "fid_sub1", n: "ep01.sc.ass", s: 40 * 1024 },
      ],
    };

    const { client, deletedIds, movedOps, renamedOps } = setupVirtualClient(fsTree);

    const res = await client.organizeSeasonDir("Frieren", 1, "cid_season", "cid_root", "葬送的芙莉莲");

    expect(res.moved).toBe(2);
    expect(res.renamed).toBe(2);
    expect(movedOps).toEqual([
      { targetCid: "cid_season", fids: ["fid_ep1"] },
      { targetCid: "cid_season", fids: ["fid_sub1"] },
    ]);
    expect(deletedIds).toContain("fid_small_ad");
    expect(deletedIds).toContain("fid_ad");
    expect(deletedIds).toContain("cid_episodes");
    expect(deletedIds).toContain("cid_subs");
    expect(deletedIds).toContain("cid_bdrip");
    expect(renamedOps).toEqual([
      { fid: "fid_ep1", newName: "葬送的芙莉莲 S01E01.mkv" },
      { fid: "fid_sub1", newName: "葬送的芙莉莲 S01E01.sc.ass" },
    ]);
    expect(fsTree.cid_season.map((it) => it.n)).toEqual([
      "葬送的芙莉莲 S01E01.mkv",
      "葬送的芙莉莲 S01E01.sc.ass",
    ]);
  });

  it("never deletes a folder if moveFiles fails and remaining items still exist", async () => {
    const fsTree: Record<string, VirtualItem[]> = {
      cid_season: [{ cid: "cid_sub", n: "SubDir" }],
      cid_sub: [{ fid: "fid_ep1", n: "ep01.mkv", s: 500 * 1024 * 1024 }],
    };

    const { client, deletedIds } = setupVirtualClient(fsTree);
    vi.spyOn(client, "moveFiles").mockResolvedValue(false); // simulate move failure without mutating fsTree

    await client.organizeSeasonDir("Frieren", 1, "cid_season", "cid_root", "葬送的芙莉莲");

    expect(deletedIds).not.toContain("cid_sub");
    expect(fsTree.cid_sub).toHaveLength(1);
  });

  it("aborts safely without deleting any folders when listFilesStrict throws", async () => {
    const fsTree: Record<string, VirtualItem[]> = {
      cid_season: [{ cid: "cid_sub", n: "SubDir" }],
      cid_sub: [{ fid: "fid_ep1", n: "ep01.mkv", s: 500 * 1024 * 1024 }],
    };

    const { client, deletedIds } = setupVirtualClient(fsTree);
    vi.spyOn(client, "listFilesStrict").mockImplementation(async (cid: string) => {
      if (cid === "cid_sub") {
        throw new Error("115 API network timeout");
      }
      return [...fsTree[cid]];
    });

    await expect(
      client.organizeSeasonDir("Frieren", 1, "cid_season", "cid_root", "葬送的芙莉莲")
    ).rejects.toThrow("115 API network timeout");

    expect(deletedIds).toEqual([]);
    expect(fsTree.cid_sub).toHaveLength(1);
  });

  it("prevents subtitle overwrite conflicts (.sc.ass + .tc.ass and duplicate untagged subs) and stays idempotent", async () => {
    const fsTree: Record<string, VirtualItem[]> = {
      cid_season: [
        { fid: "fid_v1", n: "[Group] Show - 01.mkv", s: 500 * 1024 * 1024 },
        { fid: "fid_sc", n: "[Group] Show - 01.sc.ass", s: 50 * 1024 },
        { fid: "fid_tc", n: "[Group] Show - 01.tc.ass", s: 50 * 1024 },
        { fid: "fid_a", n: "ep01_subA.ass", s: 45 * 1024 },
        { fid: "fid_b", n: "ep01_subB.ass", s: 46 * 1024 },
      ],
    };

    const { client } = setupVirtualClient(fsTree);

    const res1 = await client.organizeSeasonDir("Show", 1, "cid_season", "cid_root", "MyAnime");
    expect(res1.renamed).toBe(5);
    expect(fsTree.cid_season.map((f) => f.n)).toEqual([
      "MyAnime S01E01.mkv",
      "MyAnime S01E01.sc.ass",
      "MyAnime S01E01.tc.ass",
      "MyAnime S01E01.ass",
      "MyAnime S01E01 (2).ass",
    ]);

    // Second run must be completely idempotent (no collisions, no renames)
    const res2 = await client.organizeSeasonDir("Show", 1, "cid_season", "cid_root", "MyAnime");
    expect(res2.renamed).toBe(0);
    expect(fsTree.cid_season.map((f) => f.n)).toEqual([
      "MyAnime S01E01.mkv",
      "MyAnime S01E01.sc.ass",
      "MyAnime S01E01.tc.ass",
      "MyAnime S01E01.ass",
      "MyAnime S01E01 (2).ass",
    ]);
  });

  it("sanitizes illegal characters in officialTitle before renaming", async () => {
    const fsTree: Record<string, VirtualItem[]> = {
      cid_season: [{ fid: "fid_v1", n: "[Sub] ReZero - 01.mkv", s: 500 * 1024 * 1024 }],
    };

    const { client } = setupVirtualClient(fsTree);
    const res = await client.organizeSeasonDir(
      "ReZero",
      1,
      "cid_season",
      "cid_root",
      'Re:Zero / 异世界*?"<>|...'
    );

    expect(res.officialTitle).toBe("Re Zero 异世界");
    expect(fsTree.cid_season[0].n).toBe("Re Zero 异世界 S01E01.mkv");
  });

  it("tightens task matching to ignore short substrings and mismatched seasons in organizeSeasonDir and deleteAnimeAndTasks", async () => {
    const fsTree: Record<string, VirtualItem[]> = {
      cid_root: [{ cid: "cid_frieren_folder", n: "葬送的芙莉莲" }],
      cid_season2: [],
      cid_s1_task: [{ fid: "fid_s1_ep1", n: "Frieren S01E01.mkv", s: 500 * 1024 * 1024 }],
      cid_short_task: [{ fid: "fid_short", n: "other.mkv", s: 500 * 1024 * 1024 }],
      cid_s2_task: [{ fid: "fid_s2_ep1", n: "葬送的芙莉莲 S02E01.mkv", s: 500 * 1024 * 1024 }],
    };

    const tasks = [
      { info_hash: "hash_s1", name: "葬送的芙莉莲 S01", status: 2, percentDone: 100, file_id: "cid_s1_task" },
      { info_hash: "hash_short", name: "01", status: 2, percentDone: 100, file_id: "cid_short_task" },
      { info_hash: "hash_s2", name: "葬送的芙莉莲 S02", status: 2, percentDone: 100, file_id: "cid_s2_task" },
    ];

    const { client, movedOps } = setupVirtualClient(fsTree, tasks);

    // Organize Season 2: should only match hash_s2, NOT hash_s1 (different season) or hash_short ("01")
    const orgRes = await client.organizeSeasonDir(
      "葬送的芙莉莲 01",
      2,
      "cid_season2",
      "cid_root",
      "葬送的芙莉莲"
    );
    expect(orgRes.moved).toBe(1);
    expect(movedOps).toEqual([{ targetCid: "cid_season2", fids: ["fid_s2_ep1"] }]);
    expect(fsTree.cid_s1_task).toHaveLength(1);
    expect(fsTree.cid_short_task).toHaveLength(1);

    // deleteAnimeAndTasks for Season 2 should only delete hash_s2, NOT hash_s1 or hash_short
    vi.spyOn(BangumiService, "matchAnime").mockResolvedValue({
      subjectId: 999,
      name: "Sousou no Frieren 2",
      nameCn: "葬送的芙莉莲 第二季",
      officialTitle: "葬送的芙莉莲",
      season: 2,
    });
    const delTaskSpy = vi.spyOn(client, "deleteOfflineTasks").mockResolvedValue(true);

    const delRes = await client.deleteAnimeAndTasks("葬送的芙莉莲 第二季", "cid_root");
    expect(delTaskSpy).toHaveBeenCalledWith(["hash_s2"], true);
    expect(delRes.deletedTasksCount).toBe(1);
    expect(delRes.deletedFolder).toBe(true);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { U115Client, sanitizeDriveName } from "../src/services/u115";
import { API_ENDPOINTS } from "../src/config/constants";

describe("115 Path Resolution, FS Pagination & Strict Listing", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("sanitizeDriveName strips illegal chars, control chars, and trailing dots/spaces", () => {
    expect(sanitizeDriveName('Re:Zero / 异世界\\生活*?"<>|...  ')).toBe("Re Zero 异世界 生活");
    expect(sanitizeDriveName("Test\x00\n\tTitle. . ")).toBe("TestTitle");
    expect(sanitizeDriveName("///...")).toBe("");
    expect(sanitizeDriveName("葬送的芙莉莲")).toBe("葬送的芙莉莲");
  });

  it("resolvePathToCid returns root cid 0 for empty or slash paths", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const client = new U115Client("cookie=1");

    expect(await client.resolvePathToCid("")).toEqual({ cid: "0", path: "/" });
    expect(await client.resolvePathToCid("/")).toEqual({ cid: "0", path: "/" });
    expect(await client.resolvePathToCid("///")).toEqual({ cid: "0", path: "/" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("resolvePathToCid traverses existing folders, creates missing ones, and sanitizes segments", async () => {
    const client = new U115Client("cookie=1");
    const createdCalls: Array<{ pid: string; cname: string }> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(API_ENDPOINTS.U115_FILES_ADD)) {
        const params = new URLSearchParams(String(init?.body || ""));
        const pid = params.get("pid") || "";
        const cname = params.get("cname") || "";
        createdCalls.push({ pid, cname });
        return {
          ok: true,
          json: async () => ({ state: true, cid: `cid_${cname}` }),
        } as Response;
      }

      if (url.startsWith(API_ENDPOINTS.U115_FILES)) {
        const parsed = new URL(url);
        const cid = parsed.searchParams.get("cid");
        if (cid === "0") {
          return {
            ok: true,
            json: async () => ({
              state: true,
              data: [
                { cid: "cid_existing_media", n: "影视" },
                { fid: "fid_same_name_file", cid: "0", n: "动漫" }, // file, NOT a folder
              ],
            }),
          } as Response;
        }
        return {
          ok: true,
          json: async () => ({ state: true, data: [] }),
        } as Response;
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const res = await client.resolvePathToCid("/影视/动漫/Re:Zero*/");
    expect(res).toEqual({
      cid: "cid_Re Zero",
      path: "/影视/动漫/Re Zero",
    });

    expect(createdCalls).toEqual([
      { pid: "cid_existing_media", cname: "动漫" },
      { pid: "cid_动漫", cname: "Re Zero" },
    ]);
  });

  it("mkdir throws an Error when 115 API fails, returns invalid CID, or network fails", async () => {
    const client = new U115Client("cookie=1");

    // 1. state === false from files/add
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith(API_ENDPOINTS.U115_FILES_ADD)) {
        return {
          ok: true,
          json: async () => ({ state: false, error: "目录创建失败" }),
        } as Response;
      }
      return {
        ok: true,
        json: async () => ({ state: true, data: [] }),
      } as Response;
    }) as typeof fetch;

    await expect(client.mkdir("0", "Anime")).rejects.toThrow("目录创建失败");

    // 2. state === true but missing CID
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith(API_ENDPOINTS.U115_FILES_ADD)) {
        return {
          ok: true,
          json: async () => ({ state: true }),
        } as Response;
      }
      return {
        ok: true,
        json: async () => ({ state: true, data: [] }),
      } as Response;
    }) as typeof fetch;

    await expect(client.mkdir("100", "Anime")).rejects.toThrow(/Failed to create folder/);

    // 3. HTTP 500 error
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith(API_ENDPOINTS.U115_FILES_ADD)) {
        return { ok: false, status: 500 } as Response;
      }
      return {
        ok: true,
        json: async () => ({ state: true, data: [] }),
      } as Response;
    }) as typeof fetch;

    await expect(client.mkdir("100", "Anime")).rejects.toThrow(/HTTP error 500/);

    // 4. Empty sanitized name throws immediately
    await expect(client.mkdir("100", "///...")).rejects.toThrow(/Invalid directory name/);
  });

  it("paginates listFilesStrict, listFiles, and listSubFolders past 100 items", async () => {
    const client = new U115Client("cookie=1");
    const page1Items = Array.from({ length: 100 }, (_, i) => ({
      cid: `sub_${i}`,
      n: `Folder_${i}`,
    }));
    const page2Items = Array.from({ length: 25 }, (_, i) => ({
      cid: `sub_${100 + i}`,
      n: `Folder_${100 + i}`,
    }));

    const offsetsRequested: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const offset = url.searchParams.get("offset") || "0";
      offsetsRequested.push(offset);

      if (offset === "0") {
        return {
          ok: true,
          json: async () => ({
            state: true,
            count: 125,
            path: [
              { cid: "0", name: "根目录" },
              { cid: "999", name: "Anime" },
            ],
            data: page1Items,
          }),
        } as Response;
      }
      return {
        ok: true,
        json: async () => ({
          state: true,
          count: 125,
          data: page2Items,
        }),
      } as Response;
    }) as typeof fetch;

    const strictItems = await client.listFilesStrict("999");
    expect(strictItems).toHaveLength(125);
    expect(offsetsRequested).toEqual(["0", "100"]);

    const subFoldersRes = await client.listSubFolders("999");
    expect(subFoldersRes.folders).toHaveLength(125);
    expect(subFoldersRes.currentPath).toBe("/Anime");
    expect(subFoldersRes.parentCid).toBe("0");
  });

  it("listFilesStrict throws on API error while listFiles safely returns empty array", async () => {
    const client = new U115Client("cookie=1");
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ state: false, error: "登录已过期" }),
    })) as unknown as typeof fetch;

    await expect(client.listFilesStrict("100")).rejects.toThrow("登录已过期");
    await expect(client.listFiles("100")).resolves.toEqual([]);
  });

  it("getOfflineTasks paginates across pages and findTaskVideoFile ignores tiny <3 char fallbackName", async () => {
    const client = new U115Client("cookie=1");
    const pagesRequested: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.searchParams.get("ac") === "task_lists") {
        const page = url.searchParams.get("page") || "1";
        pagesRequested.push(page);
        if (page === "1") {
          return {
            ok: true,
            json: async () => ({
              page_count: 2,
              tasks: [{ info_hash: "aaaa1111", name: "Task Page 1", status: 2, percentDone: 100 }],
            }),
          } as Response;
        }
        return {
          ok: true,
          json: async () => ({
            page_count: 2,
            tasks: [{ info_hash: "bbbb2222", name: "Task Page 2", status: 2, percentDone: 100 }],
          }),
        } as Response;
      }

      if (url.href.startsWith(API_ENDPOINTS.U115_FILES)) {
        return {
          ok: true,
          json: async () => ({
            state: true,
            data: [{ fid: "f1", n: "Completely_Unrelated_01.mkv", s: 500_000_000, pc: "pc1" }],
          }),
        } as Response;
      }

      throw new Error(`Unexpected fetch URL: ${url.href}`);
    }) as typeof fetch;

    const tasks = await client.getOfflineTasks();
    expect(tasks).toHaveLength(2);
    expect(pagesRequested).toEqual(["1", "2"]);

    // Tiny fallbackName ("01") must NOT match "Completely_Unrelated_01.mkv"
    const res = await client.findTaskVideoFile("cccc3333", "100", "01.torrent");
    expect(res.status).toBe("not_found");
  });
});

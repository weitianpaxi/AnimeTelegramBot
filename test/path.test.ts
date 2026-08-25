import { describe, expect, it } from "vitest";

describe("Path Resolution Helper", () => {
  function normalizePathSegments(pathStr: string): string[] {
    const cleanPath = pathStr.replace(/^[\\\/]+|[\\\/]+$/g, "").trim();
    if (!cleanPath) return [];
    return cleanPath.split(/[\\\/]+/).map((s) => s.trim()).filter(Boolean);
  }

  it("should normalize empty or root paths properly", () => {
    expect(normalizePathSegments("")).toEqual([]);
    expect(normalizePathSegments("/")).toEqual([]);
    expect(normalizePathSegments("///")).toEqual([]);
  });

  it("should normalize single-level paths", () => {
    expect(normalizePathSegments("动漫")).toEqual(["动漫"]);
    expect(normalizePathSegments("/动漫")).toEqual(["动漫"]);
    expect(normalizePathSegments("/动漫/")).toEqual(["动漫"]);
  });

  it("should normalize multi-level deep paths", () => {
    expect(normalizePathSegments("/影视/动漫/日本动画/")).toEqual(["影视", "动漫", "日本动画"]);
    expect(normalizePathSegments("Media\\Anime\\Japanese")).toEqual(["Media", "Anime", "Japanese"]);
  });
});

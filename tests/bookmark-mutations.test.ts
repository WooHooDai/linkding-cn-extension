import { describe, expect, it } from "vitest";
import {
  isBookmarkMutationCandidate,
  parseBookmarkMutation,
} from "../src/background/bookmark-mutations.js";

const base = { baseUrl: "https://ld.example.com" };

describe("网页端书签变更事件解析", () => {
  it("识别移入回收站和彻底删除", () => {
    expect(
      parseBookmarkMutation("https://ld.example.com/api/bookmarks/7/trash/", "POST", 204, base),
    ).toEqual({ kind: "delete", bookmarkId: 7 });
    expect(
      parseBookmarkMutation("https://ld.example.com/api/bookmarks/8/", "DELETE", 204, base),
    ).toEqual({ kind: "delete", bookmarkId: 8 });
  });

  it("识别恢复", () => {
    expect(
      parseBookmarkMutation("https://ld.example.com/api/bookmarks/9/restore/", "POST", 204, base),
    ).toEqual({ kind: "restore", bookmarkId: 9 });
  });

  it("兼容 LD_CONTEXT_PATH 子路径", () => {
    expect(
      parseBookmarkMutation("https://ld.example.com/linkding/api/bookmarks/9/trash/", "POST", 204, {
        baseUrl: "https://ld.example.com/linkding",
      }),
    ).toEqual({ kind: "delete", bookmarkId: 9 });
  });

  it("识别批量表单的三种列表路径", () => {
    for (const path of [
      "bookmarks/action",
      "bookmarks/archived/action",
      "bookmarks/trash/action",
    ]) {
      expect(
        parseBookmarkMutation(`https://ld.example.com/${path}`, "POST", 302, base),
      ).toMatchObject({ kind: "bulk" });
    }
  });

  it("忽略失败请求、其他方法和无关路径", () => {
    expect(
      parseBookmarkMutation("https://ld.example.com/api/bookmarks/7/trash/", "POST", 404, base),
    ).toBeNull();
    expect(
      parseBookmarkMutation("https://ld.example.com/api/bookmarks/7/trash/", "GET", 200, base),
    ).toBeNull();
    expect(
      parseBookmarkMutation("https://other.example.com/api/bookmarks/7/", "DELETE", 204, base),
    ).toBeNull();
    expect(
      parseBookmarkMutation("https://ld.example.com/api/bookmarks/7/archive/", "POST", 204, base),
    ).toBeNull();
    expect(
      parseBookmarkMutation("https://ld.example.com/api/tags/7/", "DELETE", 204, base),
    ).toBeNull();
  });

  it("先做便宜的 URL 预过滤，避免每个请求都读配置", () => {
    expect(isBookmarkMutationCandidate("https://ld.example.com/api/bookmarks/7/trash/")).toBe(true);
    expect(isBookmarkMutationCandidate("https://ld.example.com/bookmarks/action")).toBe(true);
    expect(isBookmarkMutationCandidate("https://ld.example.com/bookmarks/archived/action")).toBe(
      true,
    );
    expect(isBookmarkMutationCandidate("https://ld.example.com/api/bookmarks/check/?url=x")).toBe(
      false,
    );
    expect(isBookmarkMutationCandidate("https://ld.example.com/api/bookmarks/?q=x")).toBe(false);
    expect(isBookmarkMutationCandidate("https://ld.example.com/api/tags/")).toBe(false);
    expect(isBookmarkMutationCandidate("https://other.example.com/")).toBe(false);
  });
});

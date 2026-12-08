import { beforeEach, describe, expect, it, vi } from "vitest";
import { findCachedCheckByBookmarkId, writeCachedCheck } from "../src/core/metadata-cache.js";

const badges = new Map<number, string>();

function installChrome() {
  const store = new Map<string, unknown>();
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: store.get(key) }),
        set: async (value: Record<string, unknown>) => {
          for (const [key, item] of Object.entries(value)) store.set(key, item);
        },
        remove: async (key: string) => store.delete(key),
      },
    },
    tabs: {
      query: async () => [{ id: 1, url: "https://a.b" }],
      get: async (id: number) => (id === 1 ? { id, url: "https://a.b" } : null),
    },
    action: {
      setBadgeText: async ({ tabId, text }: { tabId: number; text: string }) => {
        badges.set(tabId, text);
      },
    },
  });
}

beforeEach(() => {
  badges.clear();
  installChrome();
});

describe("网页端删除后的角标", () => {
  it("缓存 URL 带尾斜杠、标签页不带时也能精确熄灭", async () => {
    const { invalidateBookmark } = await import("../src/background/badge.js");
    await writeCachedCheck("https://a.b/", "i1", {
      bookmark: null,
      bookmark_exists: true,
      bookmark_is_deleted: false,
      bookmark_id: 7,
      metadata: { url: "https://a.b/", title: "", description: "" },
      auto_tags: [],
    });
    expect(await findCachedCheckByBookmarkId(7, "i1")).not.toBeNull();

    expect(await invalidateBookmark("i1", 7)).toBe(true);
    expect(badges.get(1)).toBe("");
    expect(await findCachedCheckByBookmarkId(7, "i1")).toBeNull();
  });
});

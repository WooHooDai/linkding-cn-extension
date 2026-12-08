import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  findCachedCheckByBookmarkId,
  listCachedEntries,
  readCachedCheck,
  writeCachedCheck,
} from "../src/core/metadata-cache.js";

function installChrome() {
  const store = new Map<string, unknown>();
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: store.get(key) }),
        set: async (value: Record<string, unknown>) => {
          for (const [key, item] of Object.entries(value)) store.set(key, item);
        },
        remove: async (key: string) => {
          store.delete(key);
        },
      },
    },
  });
}

const check = {
  bookmark: null,
  bookmark_exists: true,
  metadata: { url: "https://a.b", title: "T", description: "D" },
  auto_tags: [],
};

beforeEach(() => {
  installChrome();
});

describe("预取页缓存", () => {
  it("按实例隔离：换实例后不复用另一实例的结果", async () => {
    await writeCachedCheck("https://a.b", "i1", check);
    expect(await readCachedCheck("https://a.b", "i1")).not.toBeNull();
    expect(await readCachedCheck("https://a.b", "i2")).toBeNull();
  });

  it("URL 不同也不复用", async () => {
    await writeCachedCheck("https://a.b", "i1", check);
    expect(await readCachedCheck("https://a.c", "i1")).toBeNull();
  });

  it("按书签 id 找回缓存 URL，供网页端删除时精确熄灭角标", async () => {
    await writeCachedCheck("https://a.b", "i1", { ...check, bookmark_id: 7 });
    const entry = await findCachedCheckByBookmarkId(7, "i1");
    expect(entry?.url).toBe("https://a.b");
    expect(await findCachedCheckByBookmarkId(7, "i2")).toBeNull();
    expect(await findCachedCheckByBookmarkId(8, "i1")).toBeNull();
  });

  it("每个实例独立限额，不会互相淘汰", async () => {
    let now = 1_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => (now += 1));
    try {
      for (let index = 0; index < 15; index += 1) {
        await writeCachedCheck(`https://i1.example/${index}`, "i1", check);
      }
      for (let index = 0; index < 15; index += 1) {
        await writeCachedCheck(`https://i2.example/${index}`, "i2", check);
      }
      expect(await listCachedEntries("i1")).toHaveLength(12);
      expect(await listCachedEntries("i2")).toHaveLength(12);
      // 两个实例各自保留自己最新的 12 条，旧实例不会被另一个实例挤掉
      expect(await readCachedCheck("https://i2.example/14", "i2")).not.toBeNull();
      expect(await readCachedCheck("https://i1.example/14", "i1")).not.toBeNull();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("书签本体带 id 时也能命中", async () => {
    await writeCachedCheck("https://a.b", "i1", {
      ...check,
      bookmark: {
        id: 9,
        url: "https://a.b",
        title: "T",
        description: "",
        unread: false,
        shared: false,
      },
    });
    expect((await findCachedCheckByBookmarkId(9, "i1"))?.url).toBe("https://a.b");
  });
});

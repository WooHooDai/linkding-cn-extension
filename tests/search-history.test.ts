import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  orderSearchFields,
  pinSearch,
  readFieldRecent,
  readPinnedSearches,
  readRecentOpened,
  readRecentSearches,
  recordFieldRecent,
  recordOpened,
  recordSearch,
  removeSearch,
  reorderPinnedSearches,
  unpinSearch,
} from "../src/core/search-history.js";

let store: Map<string, unknown>;

function installChrome() {
  store = new Map();
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: store.get(key) }),
        set: async (values: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(values)) store.set(key, value);
        },
        remove: async (key: string) => {
          store.delete(key);
        },
      },
    },
  });
}

beforeEach(() => installChrome());

describe("搜索历史", () => {
  it("最近搜索按最新在前，重复搜索会被提到最前", async () => {
    await recordSearch("a");
    await recordSearch("b");
    await recordSearch("a");
    expect(await readRecentSearches()).toEqual(["a", "b"]);
  });

  it("带分类的搜索只存 id，名称变了也不影响", async () => {
    await recordSearch("react", 12);
    expect(await readRecentSearches()).toEqual(["~12 react"]);
  });

  it("常用搜索不会被普通搜索挪走", async () => {
    await pinSearch("keep");
    await recordSearch("keep");
    expect(await readPinnedSearches()).toEqual(["keep"]);
    expect(await readRecentSearches()).toEqual([]);
  });

  it("取消星标后回到最近搜索开头", async () => {
    await recordSearch("old");
    await pinSearch("old");
    await unpinSearch("old");
    expect(await readPinnedSearches()).toEqual([]);
    expect(await readRecentSearches()).toEqual(["old"]);
  });

  it("拖动排序只保留仍存在的条目，期间新增的补到末尾", async () => {
    await pinSearch("a");
    await pinSearch("b");
    await pinSearch("c");
    await reorderPinnedSearches(["c", "不存在", "a"]);
    expect(await readPinnedSearches()).toEqual(["c", "a", "b"]);
  });

  it("删除会同时清掉常用与最近两份记录", async () => {
    await pinSearch("x");
    await recordSearch("y");
    await removeSearch("x");
    expect(await readPinnedSearches()).toEqual([]);
    expect(await readRecentSearches()).toEqual(["y"]);
  });
});

describe("条件字段最近使用", () => {
  it("同一次查询里后写的字段排前面", async () => {
    await recordFieldRecent(["title", "desc"]);
    expect(await readFieldRecent()).toEqual(["desc", "title"]);
    await recordFieldRecent(["author"]);
    expect(await readFieldRecent()).toEqual(["author", "desc", "title"]);
  });

  it("旧版 { field: 时间戳 } 会按时间倒序迁移并删掉旧键", async () => {
    store.set("ldcn.field-usage", { title: 1, note: 9, bogus: 99 });
    expect(await readFieldRecent()).toEqual(["note", "title"]);
    expect(store.has("ldcn.field-usage")).toBe(false);
  });

  it("展示时最近用过的在前，其余按默认顺序补齐", () => {
    expect(orderSearchFields(["author", "title"], "zh").map((item) => item.field)).toEqual([
      "author",
      "title",
      "desc",
      "note",
      "url",
      "domain",
      "hl",
      "ann",
    ]);
  });

  it("传入服务端字段时按服务端名单和文案展示", () => {
    expect(
      orderSearchFields(["future"], "zh", [
        { name: "future", label: "Future field" },
        { name: "title", label: "标题" },
      ]),
    ).toEqual([
      { field: "future", label: "Future field" },
      { field: "title", label: "标题" },
    ]);
  });
});

describe("最近打开", () => {
  const entry = (url: string) => ({
    url,
    title: url,
    tags: "",
    instanceId: "i1",
    at: Date.now(),
  });

  it("同一 URL 只留最新一条，并限制条数", async () => {
    await recordOpened(entry("https://a.b"));
    await recordOpened(entry("https://a.c"));
    await recordOpened({ ...entry("https://a.b"), title: "new" });
    expect((await readRecentOpened()).map((item) => item.title)).toEqual(["new", "https://a.c"]);
  });
});

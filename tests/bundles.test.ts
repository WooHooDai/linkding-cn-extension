import { describe, expect, it, vi } from "vitest";
import {
  bundleNameCache,
  flattenBundles,
  readBundleNameCache,
  resolveBundleLabel,
  writeBundleNameCache,
} from "../src/core/bundles.js";
import type { Bundle } from "../src/core/types.js";

function bundle(id: number, name: string, parent: number | null = null): Bundle {
  return {
    id,
    name,
    parent,
    icon: "",
  };
}

describe("flattenBundles", () => {
  it("按先序展开层级，并生成完整路径", () => {
    const flat = flattenBundles([
      bundle(2, "子分类", 1),
      bundle(1, "父分类"),
      bundle(3, "孙分类", 2),
    ]);
    expect(flat.map((item) => [item.id, item.depth, item.path])).toEqual([
      [1, 0, "父分类"],
      [2, 1, "父分类 / 子分类"],
      [3, 2, "父分类 / 子分类 / 孙分类"],
    ]);
  });

  it("父级 id 查不到时，不丢条目，按根显示", () => {
    const flat = flattenBundles([bundle(9, "孤儿", 999)]);
    expect(flat).toEqual([{ id: 9, name: "孤儿", depth: 0, path: "孤儿", icon: "" }]);
  });

  it("重复 id 只出现一次，避免脏数据造成死循环", () => {
    const flat = flattenBundles([bundle(1, "A"), bundle(1, "A"), bundle(2, "B", 1)]);
    expect(flat.map((item) => item.id)).toEqual([1, 2]);
  });
});

describe("过滤器名字缓存", () => {
  it("拍平后的条目按 id 记完整路径", () => {
    expect(
      bundleNameCache([
        { id: 1, name: "父", depth: 0, path: "父", icon: "" },
        { id: 2, name: "子", depth: 1, path: "父 / 子", icon: "" },
      ]),
    ).toEqual({ "1": "父", "2": "父 / 子" });
  });

  it("优先级：最新列表 → 已知名字 → 调用方给的名字 → id 本身", () => {
    const flat = [{ id: 7, name: "新名字", depth: 0, path: "新名字", icon: "" }];
    expect(resolveBundleLabel(7, { flat, cache: { "7": "缓存名" } })).toBe("新名字");
    expect(resolveBundleLabel(7, { cache: { "7": "缓存名" }, fallback: "旧名字" })).toBe("缓存名");
    expect(resolveBundleLabel(7, { fallback: "旧名字" })).toBe("旧名字");
    expect(resolveBundleLabel(7)).toBe("7");
  });

  it("调用方手上只有一个 id 串时不算名字，不能照着把它当名字显示", () => {
    expect(resolveBundleLabel(7, { fallback: "7" })).toBe("7");
    expect(resolveBundleLabel(7, { cache: { "7": "缓存名" }, fallback: "7" })).toBe("缓存名");
  });

  it("缓存按实例分开存，读回时过滤掉脏值", async () => {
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
    });

    await writeBundleNameCache("i1", { "3": "工作 / 阅读" });
    expect(await readBundleNameCache("i1")).toEqual({ "3": "工作 / 阅读" });
    // 换一个实例读不到别人的名字
    expect(await readBundleNameCache("i2")).toEqual({});

    store.set("ldcn.bundle-names:i3", { "4": 4, "5": "", "6": "六" });
    expect(await readBundleNameCache("i3")).toEqual({ "6": "六" });
  });

  it("空名字表不落盘，免得把已有缓存冲掉", async () => {
    const writes: Array<Record<string, unknown>> = [];
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          set: async (value: Record<string, unknown>) => {
            writes.push(value);
          },
        },
      },
    });
    await writeBundleNameCache("i1", {});
    await writeBundleNameCache("", { "1": "a" });
    expect(writes).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import { flattenBundles } from "../src/core/bundles.js";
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

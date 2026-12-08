import type { Bundle, FlatBundle } from "./types.js";

/** 分类树拍平成「先序 + 层级」，浮层照这个顺序展示（同级沿用服务端的 order） */
export function flattenBundles(bundles: Bundle[]): FlatBundle[] {
  const children = new Map<number | null, Bundle[]>();
  for (const bundle of bundles) {
    const key = bundle.parent ?? null;
    const list = children.get(key) ?? [];
    list.push(bundle);
    children.set(key, list);
  }

  const result: FlatBundle[] = [];
  const known = new Set<number>();
  const walk = (parent: number | null, depth: number, prefix: string) => {
    for (const bundle of children.get(parent) ?? []) {
      if (known.has(bundle.id)) continue;
      known.add(bundle.id);
      const path = prefix ? `${prefix} / ${bundle.name}` : bundle.name;
      result.push({
        id: bundle.id,
        name: bundle.name,
        depth,
        path,
        icon: bundle.icon || "",
      });
      walk(bundle.id, depth + 1, path);
    }
  };
  walk(null, 0, "");

  // parent 指向了查不到的 id（数据脏了）也别丢，直接当根显示
  for (const bundle of bundles) {
    if (known.has(bundle.id)) continue;
    known.add(bundle.id);
    result.push({
      id: bundle.id,
      name: bundle.name,
      depth: 0,
      path: bundle.name,
      icon: bundle.icon || "",
    });
  }
  return result;
}

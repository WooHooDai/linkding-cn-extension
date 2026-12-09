import { storageGet, storageSet } from "./storage.js";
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

/**
 * 过滤器 id → 完整路径。名字随时可能被改，这份缓存只当「上次已知的名字」用：
 * 浮层打开时先按它画，拿到最新列表后再覆盖。
 */
export type BundleNameCache = Record<string, string>;

const BUNDLE_CACHE_KEY = "ldcn.bundle-names";

/** 按实例分开存：不同实例的 id 指的是不同的过滤器 */
function bundleCacheKey(instanceId: string): string {
  return `${BUNDLE_CACHE_KEY}:${instanceId}`;
}

export function bundleNameCache(flat: FlatBundle[]): BundleNameCache {
  const cache: BundleNameCache = {};
  for (const item of flat) cache[String(item.id)] = item.path || item.name;
  return cache;
}

/** 拉列表成功就顺手存一份，下次打开浮层不必等请求就能显示名字 */
export async function writeBundleNameCache(
  instanceId: string,
  cache: BundleNameCache,
): Promise<void> {
  if (!instanceId || !Object.keys(cache).length) return;
  await storageSet(bundleCacheKey(instanceId), cache);
}

export async function readBundleNameCache(instanceId: string): Promise<BundleNameCache> {
  if (!instanceId) return {};
  const stored = await storageGet<unknown>(bundleCacheKey(instanceId));
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
  const cache: BundleNameCache = {};
  for (const [id, name] of Object.entries(stored as Record<string, unknown>)) {
    if (typeof name === "string" && name) cache[id] = name;
  }
  return cache;
}

interface BundleLabelSources {
  /** 刚从实例拉到的列表，优先级最高（名字是最新的） */
  flat?: readonly FlatBundle[];
  cache?: BundleNameCache | null;
  /** 调用方手上已有的名字，可能是上一个标签页同步过来的 */
  fallback?: string | null;
}

/**
 * id → 展示名。顺序：最新列表 → 上次已知的名字 → 调用方给的名字 → id 本身。
 * 最后一档只会出现在过滤器已经被删掉、又没缓存的情况下，此时没有名字可显示。
 */
export function resolveBundleLabel(
  id: number,
  { flat = [], cache = null, fallback = "" }: BundleLabelSources = {},
): string {
  const found = flat.find((item) => item.id === id);
  if (found) return found.path || found.name;

  const cached = cache?.[String(id)];
  if (cached) return cached;

  const preferred = (fallback ?? "").trim();
  // 旧状态里可能只存了个 id 串，那不是名字
  if (preferred && preferred !== String(id)) return preferred;

  return String(id);
}

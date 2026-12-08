import { storageGet, storageRemove, storageSet } from "./storage.js";
import type { CheckResponse } from "./types.js";

/**
 * 浏览时预取的页面信息（是否已收藏 / 规则标签）。
 *
 * 按「实例 + URL」分开存，每个实例只留最近若干条：预取的目的是让角标/弹窗
 * 少发请求，不是做离线库；多实例共用槽位会互相淘汰，所以限额按实例独立计算。
 */
const CACHE_KEY = "ldcn.page-cache";
const CACHE_VERSION_KEY = "ldcn.page-cache-version";
const CACHE_VERSION = 4;
const TTL = 10 * 60 * 1000;
const LIMIT_PER_INSTANCE = 12;

export interface PageCacheEntry {
  url: string;
  /** 哪个实例抓的：换实例后这份结果不能复用（各实例的书签库不同） */
  instanceId: string;
  at: number;
  check: CheckResponse;
}

type CacheBucket = Record<string, PageCacheEntry>;

function cacheKey(url: string, instanceId: string): string {
  return `${instanceId}|${url}`;
}

async function readBucket(): Promise<CacheBucket> {
  const bucket = await storageGet<CacheBucket>(CACHE_KEY);
  return bucket && typeof bucket === "object" ? bucket : {};
}

function prune(bucket: CacheBucket): CacheBucket {
  const counts = new Map<string, number>();
  const kept: Array<[string, PageCacheEntry]> = [];
  for (const [key, entry] of Object.entries(bucket).sort(
    (left, right) => right[1].at - left[1].at,
  )) {
    const count = counts.get(entry.instanceId) ?? 0;
    if (count >= LIMIT_PER_INSTANCE) continue;
    counts.set(entry.instanceId, count + 1);
    kept.push([key, entry]);
  }
  return Object.fromEntries(kept);
}

export async function readCachedCheck(
  url: string,
  instanceId: string,
): Promise<CheckResponse | null> {
  if (!url || !instanceId) return null;
  const entry = (await readBucket())[cacheKey(url, instanceId)];
  if (!entry || entry.url !== url || entry.instanceId !== instanceId) return null;
  if (Date.now() - entry.at > TTL) return null;
  return entry.check;
}

/** 列出某个实例的缓存条目，按最近写入排序；网页端批量操作后用来挑仍需刷新的标签页 */
export async function findCachedCheckByBookmarkId(
  bookmarkId: number,
  instanceId: string,
): Promise<PageCacheEntry | null> {
  if (!bookmarkId || !instanceId) return null;
  const bucket = await readBucket();
  return (
    Object.values(bucket).find(
      (entry) =>
        entry.instanceId === instanceId &&
        (entry.check.bookmark_id === bookmarkId || entry.check.bookmark?.id === bookmarkId),
    ) ?? null
  );
}

export async function listCachedEntries(instanceId?: string): Promise<PageCacheEntry[]> {
  const bucket = await readBucket();
  return Object.values(bucket)
    .filter((entry) => !instanceId || entry.instanceId === instanceId)
    .sort((left, right) => right.at - left.at);
}

export async function writeCachedCheck(
  url: string,
  instanceId: string,
  check: CheckResponse,
): Promise<void> {
  if (!url || !instanceId || !check) return;
  const bucket = await readBucket();
  bucket[cacheKey(url, instanceId)] = {
    url,
    instanceId,
    at: Date.now(),
    check,
  };
  await storageSet(CACHE_KEY, prune(bucket));
}

/** 不传参就整个清空；传了只删这一条（删除书签后用） */
export async function clearCachedCheck(url?: string, instanceId?: string): Promise<void> {
  if (!url || !instanceId) {
    await storageRemove(CACHE_KEY);
    return;
  }
  const bucket = await readBucket();
  delete bucket[cacheKey(url, instanceId)];
  await storageSet(CACHE_KEY, bucket);
}

/** 缓存结构或语义变化时清一次旧缓存，避免旧条目继续点亮角标 */
export async function ensurePageCacheVersion(): Promise<void> {
  const version = await storageGet<number>(CACHE_VERSION_KEY);
  if (version === CACHE_VERSION) return;
  await clearCachedCheck();
  await storageSet(CACHE_VERSION_KEY, CACHE_VERSION);
}

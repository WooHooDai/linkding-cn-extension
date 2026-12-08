import { LinkdingApi } from "../core/api.js";
import { apiFor, probeCapabilities } from "../core/capabilities.js";
import { CONFIG_KEY, instanceFingerprint } from "../core/config.js";
import {
  clearCachedCheck,
  findCachedCheckByBookmarkId,
  listCachedEntries,
  readCachedCheck,
  writeCachedCheck,
} from "../core/metadata-cache.js";
import { BADGE_COLOR, BADGE_STALE_TEXT, BADGE_TEXT, setBadge } from "../core/platform.js";
import { browser } from "../core/storage.js";
import { currentInstance } from "./instance.js";

const api = browser();

/** 保存/删除后立刻能反映到角标，不必等下一次页面事件；key = `实例|URL` */
const savedState = new Map<string, boolean>();
const SAVED_STATE_LIMIT = 200;
/** tabId → 防抖定时器；页面开始加载时清掉，避免旧 URL 的结果写到新页面 */
const pending = new Map<number, number>();
/** 配置监听用的上次快照；只在当前实例/预取开关/实例地址或令牌真的变化时刷新角标 */
let lastConfigState: { instanceId: string; precache: boolean; fingerprint: string } | null = null;

function bookmarkKey(url: string, instanceId: string): string {
  return `${instanceId}|${normalizeUrl(url)}`;
}

function normalizeUrl(url: string | undefined): string {
  return (url ?? "").replace(/\/$/, "");
}

function checkSaysSaved(
  check: {
    bookmark?: { is_deleted?: boolean } | null;
    bookmark_exists?: boolean;
    bookmark_is_deleted?: boolean;
  } | null,
): boolean {
  if (!check) return false;
  if (check.bookmark_is_deleted || check.bookmark?.is_deleted) return false;
  return Boolean(check.bookmark_exists || check.bookmark);
}

/** 只有标签页仍然停在目标 URL 时才写角标：异步请求回来时页面可能已经跳走。 */
async function setBadgeForUrl(
  tabId: number,
  url: string | undefined,
  text: string,
  color = BADGE_COLOR,
): Promise<void> {
  if (!url) return;
  const tab = await api.tabs.get(tabId).catch(() => null);
  if (!tab || normalizeUrl(tab.url) !== normalizeUrl(url)) return;
  await setBadge(tabId, text, color);
}

/** 弹窗保存/删除后同步内存态和角标；不落盘，SW 重启后自然失效 */
export function rememberBookmarkState(
  url: string,
  instanceId: string | undefined,
  tabId: number | undefined,
  saved: boolean,
): void {
  const key = bookmarkKey(url, instanceId ?? "");
  if (saved && savedState.size >= SAVED_STATE_LIMIT) savedState.clear();
  savedState.set(key, saved);
  if (typeof tabId === "number") {
    void setBadgeForUrl(tabId, url, saved ? BADGE_TEXT : "", saved ? BADGE_COLOR : "");
  }
}

/**
 * 页面加载完成或 URL 变化时跑一次，只做「这个 URL 收藏过没有」：
 * 走 auto-tags 轻量端点，不抓网页。真正的元数据抓取只发生在打开弹窗时。
 */
async function refreshTab(tabId?: number, url?: string): Promise<void> {
  if (typeof tabId !== "number") return;
  if (!url) {
    console.debug("[ldcn] 拿不到标签页地址，跳过角标");
    return;
  }
  if (!/^https?:/i.test(url)) {
    await setBadge(tabId, "");
    return;
  }

  // 定时器可能在页面已经跳转后才触发；先确认标签页还停在同一个 URL。
  const tab = await api.tabs.get(tabId).catch(() => null);
  if (!tab || normalizeUrl(tab.url) !== normalizeUrl(url)) return;

  const { config, instance } = await currentInstance();
  if (!instance) {
    await setBadge(tabId, "");
    return;
  }

  // 关掉「自动检查是否已收藏」就完全不发请求，角标也不动
  if (!config.precache) {
    await setBadge(tabId, "");
    return;
  }

  // 页面加载完成后一律以服务器结果为准。缓存和内存态只在请求失败时
  // 退化成空心星，不能先画实心星——否则服务端已删除时会闪一个假星。
  const key = bookmarkKey(url, instance.id);
  const knownAtStart = savedState.get(key);
  const cached = await readCachedCheck(url, instance.id);
  // 请求期间用户可能已经在弹窗里保存/删除；此时内存态会更新，旧结果不能覆盖它。
  if (savedState.get(key) !== knownAtStart) return;
  await setBadgeForUrl(tabId, url, "");

  try {
    const client = await apiFor(instance);
    const capabilities = await probeCapabilities(client, instance);
    const activeClient = new LinkdingApi(
      instance,
      capabilities.endpoints,
      capabilities.searchSyntax,
    );

    // 实例没有 auto-tags 端点：按 URL 搜一次，查库但不触发服务端抓取。
    // 只认完全相同的 URL，不能拿搜索结果第一条冒充。
    if (!capabilities.autoTagsEndpoint) {
      const results = await activeClient.search(url, 5);
      const target = normalizeUrl(url);
      const existing = results.find(
        (item) => !item.is_deleted && normalizeUrl(item.url) === target,
      );
      const saved = Boolean(existing);
      if (savedState.get(key) !== knownAtStart) return;
      savedState.set(key, saved);
      await setBadgeForUrl(tabId, url, saved ? BADGE_TEXT : "", BADGE_COLOR);
      await writeCachedCheck(url, instance.id, {
        bookmark: existing ?? null,
        bookmark_exists: saved,
        bookmark_is_deleted: false,
        bookmark_id: existing?.id ?? null,
        metadata: { url, title: "", description: "" },
        auto_tags: [],
      });
      return;
    }

    // auto-tags 是轻量端点，不会触发服务端抓网页。
    const result = await activeClient.autoTags(url);
    const deleted = result.bookmark_is_deleted === true;
    const saved = !deleted && result.bookmark_exists;
    if (savedState.get(key) !== knownAtStart) return;
    savedState.set(key, saved);
    await writeCachedCheck(url, instance.id, {
      bookmark: null,
      bookmark_exists: result.bookmark_exists,
      bookmark_is_deleted: deleted,
      bookmark_id: result.bookmark_id ?? null,
      metadata: { url, title: "", description: "" },
      auto_tags: result.auto_tags ?? [],
    });
    await setBadgeForUrl(tabId, url, saved ? BADGE_TEXT : "", BADGE_COLOR);
  } catch {
    // 没网/没授权：本次无法确认，已知已收藏就显示空心星，否则清空。
    if (savedState.get(key) !== knownAtStart) return;
    const fallback = knownAtStart !== undefined ? knownAtStart : checkSaysSaved(cached);
    await setBadgeForUrl(tabId, url, fallback ? BADGE_STALE_TEXT : "", BADGE_COLOR);
  }
}

/** 网页端批量删除/恢复无法拿到单条 id：只刷新「本实例最近看过」的标签页。 */
export async function refreshInstanceTabs(instanceId: string): Promise<void> {
  const { config, instance } = await currentInstance();
  if (!config.precache || !instance || instance.id !== instanceId) return;

  const urls = new Set<string>();
  for (const entry of await listCachedEntries(instanceId)) urls.add(normalizeUrl(entry.url));
  for (const key of savedState.keys()) {
    const prefix = `${instanceId}|`;
    if (key.startsWith(prefix)) urls.add(normalizeUrl(key.slice(prefix.length)));
  }
  if (!urls.size) return;

  const tabs = await api.tabs.query({}).catch(() => []);
  for (const tab of tabs as Array<{ id?: number; url?: string }>) {
    if (typeof tab.id !== "number" || !tab.url) continue;
    if (!urls.has(normalizeUrl(tab.url))) continue;
    await refreshTab(tab.id, tab.url);
  }
}

/** 切换实例/打开预取时刷新所有网页标签的角标；实例切换很少，允许一次全量查询。 */
async function refreshAllTabs(): Promise<void> {
  const tabs = await api.tabs.query({}).catch(() => []);
  for (const tab of tabs as Array<{ id?: number; url?: string }>) {
    if (typeof tab.id === "number" && /^https?:/i.test(tab.url ?? "")) {
      await refreshTab(tab.id, tab.url);
    }
  }
}

async function clearAllBadges(): Promise<void> {
  const tabs = await api.tabs.query({}).catch(() => []);
  for (const tab of tabs as Array<{ id?: number }>) {
    if (typeof tab.id === "number") await setBadge(tab.id, "");
  }
}

/**
 * 本地或网页端确认删除后，清缓存并把仍打开该 URL 的标签角标全部熄灭。
 * 缓存里可能已经没有这条（被限额淘汰），调用方可按返回值决定是否再刷新实例标签。
 */
export async function forgetBookmark(url: string, instanceId: string): Promise<void> {
  savedState.set(bookmarkKey(url, instanceId), false);
  await clearCachedCheck(url, instanceId).catch(() => {});
  const tabs = await api.tabs.query({}).catch(() => []);
  for (const tab of tabs as Array<{ id?: number; url?: string }>) {
    if (typeof tab.id === "number" && normalizeUrl(tab.url) === normalizeUrl(url)) {
      await setBadgeForUrl(tab.id, url, "");
    }
  }
}

/** 网页端按 bookmark id 删除/移入回收站：从缓存反查 URL 后精确熄灭角标 */
export async function invalidateBookmark(instanceId: string, bookmarkId: number): Promise<boolean> {
  const entry = await findCachedCheckByBookmarkId(bookmarkId, instanceId);
  if (!entry) return false;
  await forgetBookmark(entry.url, instanceId);
  return true;
}

function scheduleBadge(tabId?: number, url?: string): void {
  if (typeof tabId !== "number") return;
  const timer = pending.get(tabId);
  if (timer) clearTimeout(timer);
  pending.set(
    tabId,
    setTimeout(() => {
      pending.delete(tabId);
      void refreshTab(tabId, url);
    }, 400) as unknown as number,
  );
}

async function syncConfigChange(): Promise<void> {
  const { config } = await currentInstance();
  const active = config.instances.find((item) => item.id === config.activeInstanceId);
  const next = {
    instanceId: config.activeInstanceId,
    precache: config.precache,
    fingerprint: active ? instanceFingerprint(active) : "",
  };
  const previous = lastConfigState;
  lastConfigState = next;
  if (!previous) return;
  if (!next.precache) {
    if (previous.precache) await clearAllBadges();
    return;
  }
  if (
    next.instanceId !== previous.instanceId ||
    next.fingerprint !== previous.fingerprint ||
    !previous.precache
  ) {
    await refreshAllTabs();
  }
}

/** 注册页面加载完成、URL 变化和关标签事件；切标签不查，避免无谓请求。 */
export function startBadgeWatchers(): void {
  void syncConfigChange();
  api.storage.onChanged.addListener((changes: Record<string, unknown>, area: string) => {
    if (area === "local" && CONFIG_KEY in changes) void syncConfigChange();
  });

  api.tabs.onUpdated.addListener((tabId: number, changeInfo: any, tab: any) => {
    // 页面开始加载/URL 变了就先熄灭旧星，避免新页面顶着一页的「已收藏」。
    if (changeInfo?.status === "loading" || changeInfo?.url) {
      const timer = pending.get(tabId);
      if (timer) clearTimeout(timer);
      pending.delete(tabId);
      void setBadge(tabId, "");
    }
    // 正常导航和刷新等 status=complete；SPA 的 pushState 不会触发 complete，
    // 但此时 tab 已经是 complete，URL 变化可以直接补查。
    if (changeInfo?.url && tab?.status === "complete") {
      scheduleBadge(tabId, changeInfo.url);
    }
    if (changeInfo?.status === "complete") {
      scheduleBadge(tabId, changeInfo?.url ?? tab?.url);
    }
  });

  api.tabs.onRemoved.addListener((tabId: number) => {
    const timer = pending.get(tabId);
    if (timer) clearTimeout(timer);
    pending.delete(tabId);
  });
}

import { loadConfig, normalizeRetentionSeconds } from "../core/config.js";
import type { SearchSessionEvent, SearchSessionState } from "../core/messages.js";
import { browser } from "../core/storage.js";

const api = browser();
const KEY = "ldcn.search-session";

/**
 * 全局单例搜索框的记录。
 *
 * 同一时刻只允许一个浮层存在：`openTabId` 指向它所在的标签页。新的搜索框打开
 * 时先把旧的那个收掉，再把自己登记进来 —— 「最后打开的才是最权威的」，
 * 也避免两份状态互相覆盖。
 */
interface SearchSessionRecord {
  /** 关闭后要留给下一次打开的内容（只有查询词和筛选，没有结果） */
  state: SearchSessionState | null;
  /** 唯一打开的浮层所在标签页；null 表示现在没有浮层 */
  openTabId: number | null;
  /** 关闭后的过期时间；null 表示「总是」保留 */
  expiresAt: number | null;
  /** 上次关闭时间；设置从「总是」改成「限时」时用它计算过期 */
  savedAt: number | null;
}

/** 只认 session storage：它随浏览器会话清空，不把搜索状态落进长期本地存储 */
function store(): any | null {
  return api.storage?.session ?? null;
}

/** 极老环境没有 storage.session 时退化为内存，而不是退化为长期 storage.local */
const memory = new Map<string, SearchSessionRecord>();

function emptyRecord(): SearchSessionRecord {
  return { state: null, openTabId: null, expiresAt: null, savedAt: null };
}

async function readRecord(): Promise<SearchSessionRecord> {
  const storage = store();
  const stored = storage
    ? ((await storage.get(KEY))?.[KEY] as Partial<SearchSessionRecord> | undefined)
    : memory.get(KEY);
  if (!stored) return emptyRecord();
  return {
    state: stored.state ?? null,
    // 老记录（多浮层时代的 openTabs 数组）当作没有浮层：升级时内容脚本也随之失效
    openTabId: typeof stored.openTabId === "number" ? stored.openTabId : null,
    expiresAt: stored.expiresAt ?? null,
    savedAt: typeof stored.savedAt === "number" ? stored.savedAt : null,
  };
}

let operationChain: Promise<void> = Promise.resolve();

/** 读-改-写串行化，避免多个标签页同时打开时互相覆盖 */
function serialize<T>(task: () => Promise<T>): Promise<T> {
  const next = operationChain.then(task, task);
  operationChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function writeRecord(record: SearchSessionRecord): Promise<void> {
  const storage = store();
  if (storage) await storage.set({ [KEY]: record });
  else memory.set(KEY, record);
}

/** 让某个标签页上的浮层收起来；标签页已经关掉时忽略 */
async function closeOverlayIn(tabId: number): Promise<void> {
  const event: SearchSessionEvent = { type: "ldcn:search-session-close" };
  try {
    await api.tabs.sendMessage(tabId, event);
  } catch {
    /* 标签页不在了，或者浮层本来就没挂上 */
  }
}

/** 登记过的标签页是否还在：刷新/关闭后不能继续当作活跃视图 */
async function tabIsOpen(tabId: number): Promise<boolean> {
  if (!api.tabs?.get) return true;
  try {
    await api.tabs.get(tabId);
    return true;
  } catch {
    return false;
  }
}

/** 最后一份浮层关闭/销毁时，按配置决定这次会话是否还要留着 */
async function finishRetention(record: SearchSessionRecord, now = Date.now()): Promise<void> {
  record.savedAt = record.state ? now : null;
  if (!record.state) {
    record.expiresAt = null;
    return;
  }
  const config = await loadConfig();
  if (config.searchRetention === "never") {
    record.state = null;
    record.expiresAt = null;
  } else if (config.searchRetention === "timed") {
    record.expiresAt = now + normalizeRetentionSeconds(config.searchRetentionSeconds) * 1000;
  } else {
    record.expiresAt = null;
  }
}

/**
 * 空闲期：按「从不 / 限时」决定旧的查询词还留不留。
 * 不能让新浮层凭空继承一份过期的查询词。
 */
async function expireIdleState(record: SearchSessionRecord, now = Date.now()): Promise<void> {
  if (!record.state) return;
  const config = await loadConfig();
  // 「总是」留下的快照没有 expiresAt；用户后来改成「限时」时要按最后一次关闭时间重算
  const fallbackExpiresAt =
    config.searchRetention === "timed" && record.savedAt !== null
      ? record.savedAt + normalizeRetentionSeconds(config.searchRetentionSeconds) * 1000
      : null;
  const expiresAt = record.expiresAt ?? fallbackExpiresAt;
  const expired = expiresAt !== null && expiresAt <= now;
  if (config.searchRetention === "never" || expired) {
    record.state = null;
    record.expiresAt = null;
    record.savedAt = null;
  }
}

/**
 * 打开浮层：登记这个标签页，并把之前打开的浮层收掉。
 *
 * 返回上一次留下的查询词和筛选，供新浮层恢复输入框内容；结果不恢复，
 * 由浮层自己重新拉一份最新列表。
 */
export async function openSearchSession(tabId: number): Promise<SearchSessionState | null> {
  return serialize(async () => {
    const record = await readRecord();
    // 登记着的那个标签页已经关掉了：不能继续当成「还开着」
    if (record.openTabId !== null && !(await tabIsOpen(record.openTabId))) {
      record.openTabId = null;
      await finishRetention(record);
    }
    if (record.openTabId === null) await expireIdleState(record);

    const previous = record.openTabId;
    record.openTabId = tabId;
    // 有浮层打开时这份状态就是活的，不按限时窗口清理
    record.expiresAt = null;
    await writeRecord(record);
    // 先登记自己再收掉旧的：旧浮层收尾时触发的移除消息不会误伤新的这个
    if (previous !== null && previous !== tabId) await closeOverlayIn(previous);
    return record.state;
  });
}

/** 只有当前那个浮层能更新状态：别处发来的旧更新一律忽略 */
export async function updateSearchSession(tabId: number, state: SearchSessionState): Promise<void> {
  await serialize(async () => {
    const record = await readRecord();
    if (record.openTabId !== tabId) return;
    record.state = state;
    record.expiresAt = null;
    await writeRecord(record);
  });
}

/** 主动关闭：清空登记并按「从不 / 总是 / 限时」决定这份状态是否留给下一次 */
export async function closeSearchSession(tabId: number): Promise<void> {
  await serialize(async () => {
    const record = await readRecord();
    if (record.openTabId !== tabId) return;
    record.openTabId = null;
    await finishRetention(record);
    await writeRecord(record);
  });
}

/** 标签页关闭/刷新时清掉登记；只有登记的就是这个标签页才处理 */
export async function removeSearchSessionTab(tabId: number): Promise<void> {
  await serialize(async () => {
    const record = await readRecord();
    if (record.openTabId !== tabId) return;
    record.openTabId = null;
    await finishRetention(record);
    await writeRecord(record);
  });
}

/** 扩展安装/升级时内容脚本已经失效，旧的登记不能带进新版本 */
export async function clearSearchSession(): Promise<void> {
  const storage = store();
  if (storage) await storage.remove(KEY);
  memory.delete(KEY);
}

export function startSearchSessionWatchers(): void {
  api.tabs?.onRemoved.addListener((tabId: number) => {
    void removeSearchSessionTab(tabId);
  });
  api.tabs?.onUpdated.addListener((tabId: number, changeInfo: { status?: string }) => {
    if (changeInfo.status === "loading") void removeSearchSessionTab(tabId);
  });
}

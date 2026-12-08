import { loadConfig, normalizeRetentionSeconds } from "../core/config.js";
import type { SearchSessionEvent, SearchSessionState } from "../core/messages.js";
import { browser } from "../core/storage.js";

const api = browser();
const KEY = "ldcn.search-session";

interface SearchSessionRecord {
  state: SearchSessionState | null;
  /** 当前打开浮层的标签页；为空表示这个的单例已经关闭 */
  openTabs: number[];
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
  return { state: null, openTabs: [], expiresAt: null, savedAt: null };
}

async function readRecord(): Promise<SearchSessionRecord> {
  const storage = store();
  const stored = storage
    ? ((await storage.get(KEY))?.[KEY] as SearchSessionRecord | undefined)
    : memory.get(KEY);
  if (!stored || !Array.isArray(stored.openTabs)) return emptyRecord();
  return {
    state: stored.state ?? null,
    openTabs: stored.openTabs.filter((id) => typeof id === "number"),
    expiresAt: stored.expiresAt ?? null,
    savedAt: typeof stored.savedAt === "number" ? stored.savedAt : null,
  };
}

let operationChain: Promise<void> = Promise.resolve();

/** 读-改-写串行化，避免多个标签页同时更新时互相覆盖 */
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

/** 返回发送失败的标签页；这些多半已经关掉或不再有浮层，可以顺手从 openTabs 摘掉 */
async function broadcast(tabIds: number[], event: SearchSessionEvent): Promise<number[]> {
  const failed: number[] = [];
  await Promise.all(
    tabIds.map(async (tabId) => {
      try {
        await api.tabs.sendMessage(tabId, event);
      } catch {
        failed.push(tabId);
      }
    }),
  );
  return failed;
}

/** 清掉已经不存在的标签页；扩展被重载/崩溃后遗留的 openTabs 不能继续当作活跃视图 */
async function pruneClosedTabs(record: SearchSessionRecord): Promise<void> {
  if (!api.tabs?.get) return;
  const live: number[] = [];
  await Promise.all(
    record.openTabs.map(async (tabId) => {
      try {
        await api.tabs.get(tabId);
        live.push(tabId);
      } catch {
        /* 标签页已经关闭 */
      }
    }),
  );
  record.openTabs = live;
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

export async function openSearchSession(tabId: number): Promise<SearchSessionState | null> {
  return serialize(async () => {
    const record = await readRecord();
    const now = Date.now();
    await pruneClosedTabs(record);

    // 没有任何浮层还开着时，这里是在恢复上一次搜索：
    // 「从不」或已过期就清掉，不能让新标签页凭空继承旧结果。
    if (!record.openTabs.length) {
      const config = await loadConfig();
      // 「总是」留下的快照没有 expiresAt；如果用户后来改成「限时」，
      // 用最后一次关闭时间重新算一次，不能让旧快照永久恢复。
      const fallbackExpiresAt =
        config.searchRetention === "timed" &&
        record.savedAt !== null &&
        record.savedAt !== undefined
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

    if (!record.openTabs.includes(tabId)) record.openTabs.push(tabId);
    // 有浮层打开时这份状态就是活的，不按限时窗口清理
    record.expiresAt = null;
    await writeRecord(record);
    return record.state;
  });
}

export async function updateSearchSession(tabId: number, state: SearchSessionState): Promise<void> {
  await serialize(async () => {
    const record = await readRecord();
    // 已经关闭的浮层不再参与同步：避免关闭和最后一次输入的回包乱序，
    // 把「已经空掉」的会话又写回来。
    if (!record.openTabs.includes(tabId)) return;
    record.state = state;
    record.expiresAt = null;
    await writeRecord(record);
    const failed = await broadcast(
      record.openTabs.filter((id) => id !== tabId),
      { type: "ldcn:search-session-sync", state },
    );
    if (failed.length) {
      record.openTabs = record.openTabs.filter((id) => !failed.includes(id));
      await writeRecord(record);
    }
  });
}

/**
 * 任一浮层主动关闭 = 整个单例关闭：广播给其它已经打开的浮层，
 * 再按「从不 / 总是 / 限时」决定这份状态是否留给下一次打开。
 */
export async function closeSearchSession(tabId: number): Promise<void> {
  await serialize(async () => {
    const record = await readRecord();
    const tabs = record.openTabs.filter((id) => id !== tabId);
    record.openTabs = [];
    await finishRetention(record);
    await writeRecord(record);
    await broadcast(tabs, { type: "ldcn:search-session-close" });
  });
}

/** 标签页关闭/刷新时只移除这个视图；其它标签页还开着就继续共享 */
export async function removeSearchSessionTab(tabId: number): Promise<void> {
  await serialize(async () => {
    const record = await readRecord();
    if (!record.openTabs.includes(tabId)) return;
    record.openTabs = record.openTabs.filter((id) => id !== tabId);
    if (!record.openTabs.length) await finishRetention(record);
    await writeRecord(record);
  });
}

/** 扩展安装/升级时内容脚本已经失效，旧 openTabs 不能带进新版本 */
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

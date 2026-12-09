import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadConfig: vi.fn(),
  sessionGet: vi.fn(),
  sessionSet: vi.fn(),
  sessionRemove: vi.fn(),
  sendMessage: vi.fn(),
  getTab: vi.fn(),
}));

vi.mock("../src/core/storage.js", () => ({
  browser: () => ({
    storage: {
      session: {
        get: mocks.sessionGet,
        set: mocks.sessionSet,
        remove: mocks.sessionRemove,
      },
    },
    tabs: { sendMessage: mocks.sendMessage, get: mocks.getTab },
  }),
}));

vi.mock("../src/core/config.js", () => ({
  loadConfig: mocks.loadConfig,
  normalizeRetentionSeconds: (seconds: number) => Math.min(86400, Math.max(1, Math.round(seconds))),
}));

const KEY = "ldcn.search-session";

const state = {
  instanceId: "i1",
  inputValue: "site",
  lastQuery: "site",
  pending: false,
  bundleId: null,
  bundleName: "",
  pinnedSearches: ["pinned word"],
  recentSearches: ["site"],
};

/** 每次测试用一份独立的存储，模拟 session storage 里的记录 */
let stored: any = null;

function installStorage(record: any) {
  stored = record ? structuredClone(record) : null;
  mocks.sessionGet.mockImplementation(async () => (stored ? { [KEY]: stored } : {}));
  mocks.sessionSet.mockImplementation(async (patch: Record<string, any>) => {
    stored = patch[KEY];
  });
}

beforeEach(() => {
  vi.resetModules();
  mocks.loadConfig.mockResolvedValue({ searchRetention: "always", searchRetentionSeconds: 60 });
  mocks.sessionGet.mockReset();
  mocks.sessionSet.mockReset();
  mocks.sessionRemove.mockReset();
  mocks.sendMessage.mockReset();
  mocks.getTab.mockReset();
  mocks.getTab.mockResolvedValue({ id: 1 });
  mocks.sendMessage.mockResolvedValue(undefined);
});

describe("全局单例：打开时收掉旧的", () => {
  it("第一次打开：没有可恢复的内容，登记这个标签页", async () => {
    installStorage(null);
    const { openSearchSession } = await import("../src/background/search-session.js");
    expect(await openSearchSession(1)).toBeNull();
    expect(stored).toEqual({ state: null, openTabId: 1, expiresAt: null, savedAt: null });
  });

  it("另一个标签页还开着：收掉旧浮层，把它的查询交给新的这个", async () => {
    installStorage({ state, openTabId: 2, expiresAt: null, savedAt: null });
    const { openSearchSession } = await import("../src/background/search-session.js");
    expect(await openSearchSession(1)).toEqual(state);
    expect(stored.openTabId).toEqual(1);
    expect(mocks.sendMessage).toHaveBeenCalledWith(2, { type: "ldcn:search-session-close" });
  });

  it("同一个标签页再打开（快捷键是开关）：不收自己", async () => {
    installStorage({ state, openTabId: 1, expiresAt: null, savedAt: null });
    const { openSearchSession } = await import("../src/background/search-session.js");
    expect(await openSearchSession(1)).toEqual(state);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it("登记过的标签页已经关掉：按空闲处理，仍按保留设置给不给恢复", async () => {
    mocks.getTab.mockRejectedValue(new Error("No tab with id 2"));
    mocks.loadConfig.mockResolvedValue({ searchRetention: "never", searchRetentionSeconds: 60 });
    installStorage({ state, openTabId: 2, expiresAt: null, savedAt: null });
    const { openSearchSession } = await import("../src/background/search-session.js");
    expect(await openSearchSession(1)).toBeNull();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it("「从不」保留时，关掉后的查询直接丢掉", async () => {
    mocks.loadConfig.mockResolvedValue({ searchRetention: "never", searchRetentionSeconds: 60 });
    installStorage({ state, openTabId: null, expiresAt: null, savedAt: Date.now() });
    const { openSearchSession } = await import("../src/background/search-session.js");
    expect(await openSearchSession(1)).toBeNull();
  });

  it("「限时」到期后不再恢复", async () => {
    mocks.loadConfig.mockResolvedValue({ searchRetention: "timed", searchRetentionSeconds: 1 });
    installStorage({ state, openTabId: null, expiresAt: Date.now() - 1000, savedAt: null });
    const { openSearchSession } = await import("../src/background/search-session.js");
    expect(await openSearchSession(1)).toBeNull();
  });

  it("关闭时按「总是」保留查询，重新打开还能拿到", async () => {
    installStorage({ state, openTabId: 1, expiresAt: null, savedAt: null });
    const { closeSearchSession, openSearchSession } =
      await import("../src/background/search-session.js");
    await closeSearchSession(1);
    expect(stored.openTabId).toBeNull();
    expect(stored.state).toEqual(state);
    expect(await openSearchSession(2)).toEqual(state);
  });
});

describe("只有当前那个浮层能写状态", () => {
  it("被顶掉的旧浮层再发更新：直接忽略", async () => {
    installStorage({ state, openTabId: 1, expiresAt: null, savedAt: null });
    const { updateSearchSession } = await import("../src/background/search-session.js");
    const stale = { ...state, inputValue: "stale word", lastQuery: "stale word" };
    await updateSearchSession(2, stale);
    expect(stored.openTabId).toEqual(1);
    expect(stored.state).toEqual(state);
  });

  it("当前浮层的更新会写入，供下一次恢复", async () => {
    installStorage({ state, openTabId: 1, expiresAt: null, savedAt: null });
    const { updateSearchSession } = await import("../src/background/search-session.js");
    const next = { ...state, inputValue: "new word", lastQuery: "new word" };
    await updateSearchSession(1, next);
    expect(stored.state).toEqual(next);
  });

  it("不在登记中的标签页要求关闭：不影响当前浮层", async () => {
    installStorage({ state, openTabId: 1, expiresAt: null, savedAt: null });
    const { closeSearchSession } = await import("../src/background/search-session.js");
    await closeSearchSession(9);
    expect(stored.openTabId).toEqual(1);
    expect(stored.state).toEqual(state);
  });
});

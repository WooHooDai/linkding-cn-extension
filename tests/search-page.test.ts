/**
 * 搜索专用页的打开策略：全局只留一个、能复用就复用、
 * 已经停在它上面时再按一次快捷键就是「收起」。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const SEARCH_URL = "chrome-extension://abc/search/index.html";

const stored: Record<string, unknown> = {};

const state: {
  tabs: Array<{
    id: number;
    url: string;
    windowId?: number;
    pinned?: boolean;
    active?: boolean;
  }>;
  created: Array<{ url?: string; pinned?: boolean }>;
  updated: Array<{ id: number; props: Record<string, unknown> }>;
  focused: number[];
  removed: number[];
  messages: Array<{ id: number; message: unknown }>;
  sendFails: boolean;
} = {
  tabs: [],
  created: [],
  updated: [],
  focused: [],
  removed: [],
  messages: [],
  sendFails: false,
};

vi.stubGlobal("chrome", {
  runtime: { getURL: (path: string) => `chrome-extension://abc/${path}` },
  tabs: {
    query: async () => state.tabs,
    create: async ({ url, pinned }: { url?: string; pinned?: boolean }) => {
      state.created.push({ url, pinned });
      return { id: 99, pinned: Boolean(pinned) };
    },
    update: async (id: number, props: Record<string, unknown>) => {
      state.updated.push({ id, props });
      return {};
    },
    get: async (id: number) => {
      const tab = state.tabs.find((item) => item.id === id);
      if (!tab) throw new Error(`No tab with id: ${id}.`);
      return tab;
    },
    remove: async (id: number) => {
      state.removed.push(id);
      state.tabs = state.tabs.filter((tab) => tab.id !== id);
    },
    sendMessage: async (id: number, message: unknown) => {
      if (state.sendFails) throw new Error("Could not establish connection");
      state.messages.push({ id, message });
      return true;
    },
  },
  storage: {
    session: {
      get: async (key: string) => (key in stored ? { [key]: stored[key] } : {}),
      set: async (items: Record<string, unknown>) => {
        Object.assign(stored, items);
      },
      remove: async (key: string) => {
        delete stored[key];
      },
    },
  },
  windows: {
    update: async (id: number) => {
      state.focused.push(id);
    },
  },
});

beforeEach(() => {
  for (const key of Object.keys(stored)) delete stored[key];
  state.tabs = [];
  state.created = [];
  state.updated = [];
  state.focused = [];
  state.removed = [];
  state.messages = [];
  state.sendFails = false;
});

const reset = () => {
  state.created = [];
  state.updated = [];
  state.focused = [];
  state.removed = [];
  state.messages = [];
};

describe("收起时回到触发页", () => {
  it("先激活触发它的标签页，再把自己的标签页移除", async () => {
    const { closeSearchPage, openSearchPage } = await import("../src/background/action.js");
    state.tabs = [{ id: 1, url: "chrome://settings/", windowId: 5 }];
    await openSearchPage(1);
    state.removed = [];
    await closeSearchPage(99);
    expect(state.updated).toContainEqual({ id: 1, props: { active: true } });
    expect(state.focused).toEqual([5]);
    expect(state.removed).toEqual([99]);
  });

  it("触发页已经关掉了：只移除自己，返回什么由浏览器决定", async () => {
    const { closeSearchPage, openSearchPage } = await import("../src/background/action.js");
    state.tabs = [{ id: 1, url: "chrome://settings/", windowId: 5 }];
    await openSearchPage(1);
    state.tabs = [];
    state.updated = [];
    state.focused = [];
    await closeSearchPage(99);
    expect(state.updated).toEqual([]);
    expect(state.removed).toEqual([99]);
  });

  it("在后台被顶掉时安静移除：不切换标签页也不抢窗口焦点", async () => {
    const { closeSearchPage, openSearchPage } = await import("../src/background/action.js");
    state.tabs = [
      { id: 1, url: "chrome://settings/", windowId: 5 },
      { id: 2, url: SEARCH_URL, windowId: 6, pinned: true, active: false },
    ];
    await openSearchPage(1);
    state.updated = [];
    state.focused = [];
    await closeSearchPage(2);
    expect(state.updated).toEqual([]);
    expect(state.focused).toEqual([]);
    expect(state.removed).toEqual([2]);
  });

  it("触发页就是自己（在搜索页上再按快捷键）：不做额外切换", async () => {
    const { closeSearchPage } = await import("../src/background/action.js");
    state.tabs = [{ id: 2, url: SEARCH_URL, windowId: 6 }];
    await closeSearchPage(2);
    expect(state.updated).toEqual([]);
    expect(state.removed).toEqual([2]);
  });

  it("复用之后来源会跟着更新成最新触发的位置", async () => {
    const { closeSearchPage, openSearchPage } = await import("../src/background/action.js");
    state.tabs = [
      { id: 1, url: "chrome://settings/", windowId: 5 },
      { id: 3, url: "file:///tmp/a.pdf", windowId: 7 },
      { id: 2, url: SEARCH_URL, windowId: 6, pinned: true },
    ];
    await openSearchPage(1);
    await openSearchPage(3);
    state.updated = [];
    state.focused = [];
    await closeSearchPage(2);
    expect(state.updated).toContainEqual({ id: 3, props: { active: true } });
    expect(state.focused).toEqual([7]);
  });
});

describe("搜索专用页", () => {
  it("没有开着的时候新建一个固定标签页", async () => {
    const { openSearchPage } = await import("../src/background/action.js");
    state.tabs = [{ id: 1, url: "https://example.com/a", windowId: 5 }];
    await openSearchPage(1);
    expect(state.created).toEqual([{ url: SEARCH_URL, pinned: true }]);
    expect(state.updated).toEqual([]);
  });

  it("已经开在别的标签页：切过去并把窗口提到前面", async () => {
    const { openSearchPage } = await import("../src/background/action.js");
    state.tabs = [
      { id: 1, url: "https://example.com/a", windowId: 5 },
      { id: 2, url: SEARCH_URL, windowId: 6 },
    ];
    await openSearchPage(1);
    expect(state.created).toEqual([]);
    expect(state.updated).toEqual([{ id: 2, props: { active: true } }]);
    expect(state.focused).toEqual([6]);
  });

  it("已经停在搜索页上：再按一次快捷键发「收起」，不再新建或切标签", async () => {
    const { openSearchPage } = await import("../src/background/action.js");
    state.tabs = [{ id: 2, url: SEARCH_URL, windowId: 6 }];
    await openSearchPage(2);
    expect(state.messages).toEqual([{ id: 2, message: { type: "ldcn:overlay-toggle" } }]);
    expect(state.created).toEqual([]);
    expect(state.updated).toEqual([]);
  });

  it("浮层还没挂上（消息发不过去）时退回切过去", async () => {
    const { openSearchPage } = await import("../src/background/action.js");
    state.tabs = [{ id: 2, url: SEARCH_URL, windowId: 6 }];
    state.sendFails = true;
    await openSearchPage(2);
    expect(state.updated).toEqual([{ id: 2, props: { active: true } }]);
    expect(state.focused).toEqual([6]);
  });

  it("被手动取消固定过：复用的时候钉回去", async () => {
    const { openSearchPage } = await import("../src/background/action.js");
    state.tabs = [{ id: 2, url: SEARCH_URL, windowId: 6, pinned: false }];
    await openSearchPage(1);
    expect(state.updated).toEqual([
      { id: 2, props: { pinned: true } },
      { id: 2, props: { active: true } },
    ]);
    expect(state.focused).toEqual([6]);
  });

  it("已经固定着：不再多调一次固定", async () => {
    const { openSearchPage } = await import("../src/background/action.js");
    state.tabs = [{ id: 2, url: SEARCH_URL, windowId: 6, pinned: true }];
    await openSearchPage(1);
    expect(state.updated).toEqual([{ id: 2, props: { active: true } }]);
  });

  it("手动打开了好几个：只留一个，其余收掉", async () => {
    const { openSearchPage } = await import("../src/background/action.js");
    state.tabs = [
      { id: 2, url: SEARCH_URL, windowId: 6 },
      { id: 3, url: `${SEARCH_URL}?dup`, windowId: 6 },
      { id: 1, url: "https://example.com/a", windowId: 5 },
    ];
    await openSearchPage(1);
    expect(state.removed).toEqual([3]);
    expect(state.updated).toEqual([{ id: 2, props: { active: true } }]);
  });

  it("重新调用时不受上一次状态影响", async () => {
    const { openSearchPage } = await import("../src/background/action.js");
    reset();
    state.tabs = [{ id: 1, url: "https://example.com/a", windowId: 5 }];
    await openSearchPage(1);
    expect(state.created).toEqual([{ url: SEARCH_URL, pinned: true }]);
  });
});

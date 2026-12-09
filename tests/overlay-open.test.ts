/**
 * 搜索浮层的注入时机：什么时候该注入、什么时候该判为「这个页面承载不了」。
 *
 * 重点是别把「页面还在加载」当成「注入不了」——那样会凭空打开实例书签页。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

interface TabState {
  url?: string;
  status?: string;
}

const state: {
  tab: TabState | null;
  tabThrows: boolean;
  injectFails: boolean;
  injectCalls: number;
  tabCalls: number;
} = { tab: null, tabThrows: false, injectFails: false, injectCalls: 0, tabCalls: 0 };

vi.stubGlobal("chrome", {
  tabs: {
    get: async (_id: number) => {
      state.tabCalls += 1;
      if (state.tabThrows) throw new Error("No tab with id");
      return state.tab;
    },
  },
  scripting: {
    executeScript: async () => {
      state.injectCalls += 1;
      if (state.injectFails) {
        throw new Error(
          'Cannot access contents of url "chrome-extension://xxx". Extension manifest must request permission to access this host.',
        );
      }
      return [{ frameId: 0, result: null }];
    },
  },
});

beforeEach(() => {
  state.tab = { url: "https://example.com/a", status: "loading" };
  state.tabThrows = false;
  state.injectFails = false;
  state.injectCalls = 0;
  state.tabCalls = 0;
});

describe("search-bookmarks 的浮层注入", () => {
  it("页面卡在 loading 也直接注入，不等 complete", async () => {
    const { openSearchOverlay } = await import("../src/background/action.js");
    state.tab = { url: "https://example.com/a", status: "loading" };
    await expect(openSearchOverlay(7, 2000)).resolves.toBe("opened");
    expect(state.injectCalls).toBe(1);
    expect(state.tabCalls).toBe(1);
  });

  it("chrome:// 之类的页面立刻判为不支持，不再干等超时", async () => {
    const { openSearchOverlay } = await import("../src/background/action.js");
    for (const url of ["chrome://settings", "about:blank", "edge://extensions"]) {
      state.tab = { url, status: "complete" };
      state.injectCalls = 0;
      await expect(openSearchOverlay(7, 2000)).resolves.toBe("unsupported");
      expect(state.injectCalls).toBe(0);
    }
  });

  it("页面已加载完仍注入失败（PDF 阅读器、扩展页）判为不支持", async () => {
    const { openSearchOverlay } = await import("../src/background/action.js");
    state.tab = { url: "https://example.com/a.pdf", status: "complete" };
    state.injectFails = true;
    await expect(openSearchOverlay(7, 2000)).resolves.toBe("unsupported");
    expect(state.injectCalls).toBe(1);
  });

  it("标签页已经关掉时什么都不做", async () => {
    const { openSearchOverlay } = await import("../src/background/action.js");
    state.tabThrows = true;
    await expect(openSearchOverlay(7, 2000)).resolves.toBe("closed");
  });

  it("还在加载又一直注不进去：超时后先不打扰用户", async () => {
    const { openSearchOverlay } = await import("../src/background/action.js");
    state.tab = { url: "https://example.com/a", status: "loading" };
    state.injectFails = true;
    const startedAt = Date.now();
    await expect(openSearchOverlay(7, 400)).resolves.toBe("failed");
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(400);
    expect(state.injectCalls).toBeGreaterThan(1);
  });

  it("延迟初始化后文档就绪：重试一次即可打开", async () => {
    const { openSearchOverlay } = await import("../src/background/action.js");
    let attempts = 0;
    (globalThis as any).chrome.scripting.executeScript = async () => {
      state.injectCalls += 1;
      attempts += 1;
      // 前两次文档还没建好
      if (attempts < 3) throw new Error("The tab was not ready");
      return [{ frameId: 0, result: null }];
    };
    state.tab = { url: "https://example.com/a", status: "loading" };
    await expect(openSearchOverlay(7, 2000)).resolves.toBe("opened");
    expect(state.injectCalls).toBe(3);
  });
});

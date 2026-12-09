/** 搜索浮层的一行结果：只保留重新渲染需要的字段 */
export interface SearchSessionResult {
  title: string;
  url: string;
  tags: string;
  favicon?: string | null;
}

/** 结果列表里的分区标题（最近打开时用） */
export interface SearchSessionSection {
  title: string;
  from: number;
  clear?: "opened";
}

/** 所有标签页共享的搜索浮层状态；DOM 仍是每页一份，状态只有这一份 */
export interface SearchSessionState {
  instanceId: string;
  /** 输入框里的当前文本，可能还没有回车执行 */
  inputValue: string;
  /** 已经执行过、结果对应的查询词 */
  lastQuery: string;
  /** 输入变了但还没执行，界面暂时显示「按回车搜索」 */
  pending: boolean;
  mode: "recent" | "search";
  bundleId: number | null;
  bundleName: string;
  results: SearchSessionResult[];
  sections: SearchSessionSection[];
  openedCount: number;
  hasMore: boolean;
  activeIndex: number;
  pinnedSearches: string[];
  recentSearches: string[];
}

/** 页面内搜索浮层的宿主 id：内容脚本注入和搜索专用页共用同一个 */
export const OVERLAY_HOST_ID = "ldcn-search-overlay";

/** background → 各标签页浮层的同步事件 */
export type SearchSessionEvent =
  | { type: "ldcn:search-session-sync"; state: SearchSessionState }
  | { type: "ldcn:search-session-close" };

/** background → 浮层的指令：再按一次搜索快捷键就是收起 */
export type OverlayCommandEvent = { type: "ldcn:overlay-toggle" };

/**
 * UI → background 的消息契约。
 *
 * 这里只描述「发出去什么」，响应形状由各自的调用点声明；
 * 目的不是追求端到端类型体操，而是让改字段名时编译期就能发现拼错。
 */
export type UiMessage =
  | { type: "ldcn:overlay-config" }
  | { type: "ldcn:search-session-open" }
  | { type: "ldcn:search-session-update"; state: SearchSessionState }
  | { type: "ldcn:search-session-close" }
  | { type: "ldcn:bundle-list"; instanceId?: string }
  | {
      type: "ldcn:search";
      query?: string;
      instanceId?: string;
      offset?: number;
      bundleId?: number | null;
    }
  | { type: "ldcn:set-search-instance"; instanceId: string }
  | { type: "ldcn:help-hidden"; hidden: boolean }
  | { type: "ldcn:tag-suggest"; word: string; instanceId?: string }
  | {
      type: "ldcn:record-opened";
      url: string;
      title?: string;
      tags?: string;
      instanceId?: string;
    }
  | {
      type: "ldcn:record-search";
      query: string;
      bundleId?: number | null;
      instanceId?: string;
    }
  | { type: "ldcn:field-used"; field: string }
  | { type: "ldcn:field-list" }
  | { type: "ldcn:remove-search"; query: string; instanceId?: string }
  | { type: "ldcn:pin-search"; query: string; instanceId?: string }
  | { type: "ldcn:unpin-search"; query: string; instanceId?: string }
  | { type: "ldcn:reorder-pinned"; order: string[]; instanceId?: string }
  | { type: "ldcn:remove-opened"; url: string }
  | { type: "ldcn:clear-opened" }
  | { type: "ldcn:clear-searches"; instanceId?: string }
  | { type: "ldcn:recent-searches"; instanceId?: string }
  | { type: "ldcn:pinned-searches"; instanceId?: string }
  | { type: "ldcn:recent-opened"; instanceId?: string }
  | { type: "ldcn:open-bookmark"; url: string }
  /** 阅读页入口：没有快照时先让浏览器生成并上传，成功才打开阅读页 */
  | {
      type: "ldcn:open-reader";
      bookmarkId: number;
      url: string;
      readerUrl: string;
      tabId?: number;
      instanceId?: string;
      hasSnapshot: boolean;
      /** 当前标签页就是这条书签时才抓得到，否则不硬抓 */
      canCapture: boolean;
    }
  /** 搜索专用页：浮层关掉后这个临时页请 background 收走 */
  | { type: "ldcn:close-search-tab" }
  | {
      type: "ldcn:snapshot";
      bookmarkId: number;
      url: string;
      instanceId?: string;
      tabId?: number;
      /** 手动按钮：只走 SingleFile，失败时不请求服务端补建 */
      manual?: boolean;
    }
  | {
      type: "ldcn:bookmark-saved";
      url: string;
      instanceId?: string;
      tabId?: number;
    }
  | {
      type: "ldcn:bookmark-removed";
      url: string;
      instanceId?: string;
      tabId?: number;
    };

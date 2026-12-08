import { ensurePageCacheVersion } from "./core/metadata-cache.js";
import { browser } from "./core/storage.js";
import { startActionWatchers, syncActionPopup } from "./background/action.js";
import { startBadgeWatchers } from "./background/badge.js";
import { startBookmarkMutationWatcher } from "./background/bookmark-mutations.js";
import { migrateLegacyMacShortcuts, startCommandWatcher } from "./background/commands.js";
import { startContextMenuWatcher } from "./background/context-menu.js";
import { ensureMenus } from "./background/menu.js";
import { startMessageWatcher } from "./background/messages.js";
import { startOmniboxWatcher } from "./background/omnibox.js";
import { clearSearchSession, startSearchSessionWatchers } from "./background/search-session.js";

/**
 * MV3 service worker 入口：只做装配。
 * 每个事件进来都重新读配置，能力探测结果有 30 分钟缓存；
 * 搜索会话状态放在 storage.session，由 search-session 模块统一收口。
 * 内存里只有角标加速状态，被回收后重新查询即可，不影响正确性。
 */
const api = browser();

void ensureMenus();
void syncActionPopup();
void ensurePageCacheVersion().catch(() => {});

api.runtime.onInstalled.addListener((details: { reason?: string }) => {
  // 升级时顺手把 Firefox 上过时的 MacCtrl 默认键迁到新默认值
  if (details?.reason === "update") void migrateLegacyMacShortcuts();
  // 重载时清一次页面缓存，避免旧结果继续点亮角标
  void ensurePageCacheVersion().catch(() => {});
  void clearSearchSession();
  void ensureMenus();
  void syncActionPopup();
});
api.runtime.onStartup?.addListener(() => {
  void ensureMenus();
  void syncActionPopup();
});

startActionWatchers();
startBadgeWatchers();
startBookmarkMutationWatcher();
startCommandWatcher();
startContextMenuWatcher();
startMessageWatcher();
startOmniboxWatcher();
startSearchSessionWatchers();

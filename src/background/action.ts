import { LinkdingApi } from "../core/api.js";
import { apiFor, probeCapabilities } from "../core/capabilities.js";
import { buildPayload, mergePageMetadata, resolveAutoTags, type Draft } from "../core/draft.js";
import { parseTagInput } from "../core/kernel.js";
import { writeCachedCheck } from "../core/metadata-cache.js";
import { BADGE_COLOR, BADGE_TEXT, capturePage, openPanel, setBadge } from "../core/platform.js";
import { browser } from "../core/storage.js";
import { rememberBookmarkState } from "./badge.js";
import { currentInstance } from "./instance.js";
import { finishSnapshot } from "./snapshot.js";

const api = browser();

export type SilentSaveResult = "saved" | "existing" | "trashed" | "no-instance" | "failed";

/**
 * 静默收藏：不开面板，直接把当前页面存进当前实例，用角标反馈结果。
 * 元数据按「元数据来源」合并浏览器页面与服务端结果；快捷标签按设置决定是否并入。
 */
export async function silentSave(url: string, tabId?: number): Promise<SilentSaveResult> {
  const { config, instance } = await currentInstance();
  if (!instance) {
    if (typeof tabId === "number") await setBadge(tabId, "!", "#b42318");
    return "no-instance";
  }

  const client = await apiFor(instance);
  try {
    const capabilities = await probeCapabilities(client, instance);
    const activeClient = new LinkdingApi(
      instance,
      capabilities.endpoints,
      capabilities.searchSyntax,
    );
    const check = await activeClient.check(url).catch(() => null);
    // 快捷收藏只负责创建新书签；已存在（含回收站）不覆盖原条目，交给弹窗编辑/恢复
    if (check?.bookmark_is_deleted || check?.bookmark?.is_deleted) {
      if (typeof tabId === "number") await setBadge(tabId, "!", "#b42318");
      return "trashed";
    }
    if (check?.bookmark || check?.bookmark_exists) {
      if (typeof tabId === "number") await setBadge(tabId, BADGE_TEXT, BADGE_COLOR);
      rememberBookmarkState(url, instance.id, tabId, true);
      return "existing";
    }
    const metadata = check?.metadata ?? {};
    const ruleTags = capabilities.autoTagsInCheck ? (check?.auto_tags ?? []) : [];
    const { applied } = resolveAutoTags(
      parseTagInput(config.quickTags),
      ruleTags,
      config.quickTagsAuto,
    );

    // 当前标签页的页面元数据；静默收藏也要遵守「元数据来源」设置，
    // 不能因为没走弹窗就直接拿服务端抓取结果。URL 不一致时不能读当前页。
    const tab = typeof tabId === "number" ? await api.tabs.get(tabId).catch(() => null) : null;
    const pageMeta = tab && tab.url === url ? await capturePage(tabId) : undefined;
    const merged = mergePageMetadata(pageMeta, metadata, config.metadataSource === "browser");

    // 快照只对新收藏生效；URL 与当前标签不一致时不能抓当前页
    const wantsSnapshot = Boolean(
      config.runSinglefile && check && !check.bookmark && tab && tab.url === url,
    );

    const draft: Draft = {
      url,
      title: merged.title,
      description: merged.description,
      notes: "",
      author: merged.author,
      previewImage: merged.previewImage,
      tagsText: applied.join(" "),
      unread: config.defaultUnread,
      shared: capabilities.shareEnabled && config.defaultShared,
    };

    const payload = buildPayload(draft, capabilities, {
      clientMetadata: Boolean(draft.title && draft.description),
      disableHtmlSnapshot: wantsSnapshot,
    });
    const saved = await activeClient.save(payload.bookmark, payload.options);

    if (typeof tabId === "number") {
      await setBadge(tabId, "✓");
      setTimeout(() => void setBadge(tabId, BADGE_TEXT, BADGE_COLOR), 2000);
    }
    // 不传 tabId：保留下面的 ✓ 反馈两秒，状态留给下一次角标刷新
    rememberBookmarkState(url, instance.id, undefined, true);
    void writeCachedCheck(url, instance.id, {
      bookmark: saved,
      bookmark_exists: true,
      metadata: {
        url,
        title: saved.title,
        description: saved.description,
        author: saved.author ?? "",
        preview_image: saved.preview_image_remote_url ?? "",
      },
      auto_tags: ruleTags,
    });

    if (wantsSnapshot) {
      try {
        await finishSnapshot({
          instanceId: instance.id,
          tabId,
          url,
          bookmarkId: saved.id,
        });
      } catch (error) {
        console.warn("[ldcn] 静默收藏快照失败", error);
      }
    }
    return "saved";
  } catch (error) {
    console.warn("[ldcn] 静默收藏失败", error);
    if (typeof tabId === "number") await setBadge(tabId, "!", "#b42318");
    return "failed";
  }
}

/** 工具栏图标点击：始终打开面板；静默收藏只走独立快捷键 */
export async function handleActionClick(): Promise<void> {
  // 图标始终走弹窗；静默收藏只由独立快捷键触发
  await openPanel();
}

/**
 * 打开页面内搜索浮层的四种结局：
 *  - opened：脚本已经注入（浮层开/关都由它自己判断）
 *  - closed：标签页已经没了，什么也不用做
 *  - unsupported：这个页面承载不了浮层，调用方自己决定退回哪里
 *  - failed：还在加载、暂时注不进去，先别打扰用户
 */
export type OverlayOpenResult = "opened" | "closed" | "unsupported" | "failed";

const OVERLAY_SCRIPT = "search-overlay.js";

/** 只有 http(s) 页面有可注入的文档：chrome://、扩展页、PDF 阅读器都不行 */
function canHostOverlay(url: string | undefined): boolean {
  return /^https?:/i.test(url ?? "");
}

/**
 * 注入浮层，不等 `status === "complete"`。
 *
 * 以前是「等到页面 complete 再注入」，但挂着长连接、或者某个子资源一直不回来的
 * 页面可能永远等不到 complete（实测：文档早就建好了、脚本也能注入，状态还是
 * loading）。那样只会等满超时、被误判成「注入不了」，然后凭空打开实例书签页。
 * 现在文档一建好就注入，只有页面已经加载完却仍注入失败（PDF 阅读器、扩展页）
 * 才判为不支持。
 */
export async function openSearchOverlay(
  tabId: number,
  deadlineMs = 1500,
): Promise<OverlayOpenResult> {
  const startedAt = Date.now();

  while (true) {
    const tab = await api.tabs.get(tabId).catch(() => null);
    if (!tab) return "closed";
    if (!canHostOverlay(tab.url)) return "unsupported";

    try {
      await api.scripting.executeScript({ target: { tabId }, files: [OVERLAY_SCRIPT] });
      return "opened";
    } catch {
      /* 文档还没建好（导航刚开始），再试一次 */
    }

    // 加载完了还注入不了，就是注入不了：没必要继续等
    if (tab.status === "complete") return "unsupported";
    if (Date.now() - startedAt >= deadlineMs) return "failed";
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** 搜索专用页：注入不了浮层的页面改在这里搜，替代原来「打开实例书签页」的兜底 */
export const SEARCH_PAGE_PATH = "search/index.html";

/** 搜索专用页是从哪个标签页打开的：收起时好把人送回原处 */
const SEARCH_ORIGIN_KEY = "ldcn.search-page-origin";

/** 只认 session storage（随浏览器会话清空），没有就退化为内存 */
const searchOriginMemory = { tabId: null as number | null };

function originStore(): any | null {
  return api.storage?.session ?? null;
}

async function rememberSearchOrigin(tabId?: number): Promise<void> {
  if (typeof tabId !== "number") return;
  searchOriginMemory.tabId = tabId;
  await originStore()
    ?.set({ [SEARCH_ORIGIN_KEY]: { tabId } })
    .catch(() => {});
}

async function takeSearchOrigin(): Promise<number | null> {
  const stored = await originStore()
    ?.get(SEARCH_ORIGIN_KEY)
    .catch(() => undefined);
  const tabId = stored?.[SEARCH_ORIGIN_KEY]?.tabId ?? searchOriginMemory.tabId;
  searchOriginMemory.tabId = null;
  await originStore()
    ?.remove(SEARCH_ORIGIN_KEY)
    .catch(() => {});
  return typeof tabId === "number" ? tabId : null;
}

/**
 * 收起搜索专用页：先回到触发它的那个标签页，再把这个临时页移除。
 *
 * 直接移除的话浏览器会挑一个相邻标签页，可能跳到完全无关的地方；
 * 触发页已经不存在或就是自己时，才交给浏览器默认处理。
 *
 * 只有用户就停在这个页面上时才回跳：被别的标签页新开的搜索框顶掉时，
 * 这个页在后台，这时候把焦点拉到旧的原页等于把用户从刚打开的地方拽走。
 */
export async function closeSearchPage(tabId?: number): Promise<void> {
  if (typeof tabId !== "number") return;
  const closing = await api.tabs.get(tabId).catch(() => undefined);
  // 查不到这个标签页时按「人就在上面」处理：宁可多跳一次，也别把用户留在空标签页上
  const wasActive = closing?.active !== false;
  // 来源记录无论哪种情况都要清掉，但只有人在这个页面上时才回跳
  const originTabId = await takeSearchOrigin();
  if (wasActive && originTabId !== null && originTabId !== tabId) {
    const origin = await api.tabs.get(originTabId).catch(() => undefined);
    if (origin?.id !== undefined) {
      await api.tabs.update(originTabId, { active: true }).catch(() => {});
      if (typeof origin.windowId === "number" && typeof api.windows?.update === "function") {
        await api.windows.update(origin.windowId, { focused: true }).catch(() => {});
      }
    }
  }
  await api.tabs.remove(tabId).catch(() => {});
}

/**
 * 建固定标签页：搜索页就一个、钉在标签栏最前面，不混在普通标签里被翻过去。
 * 老版本浏览器不认 create 的 pinned 时，退一步建普通标签页再固定。
 */
async function createPinnedSearchTab(url: string): Promise<void> {
  try {
    await api.tabs.create({ url, pinned: true });
  } catch {
    const tab = await api.tabs.create({ url }).catch(() => undefined);
    if (tab?.id !== undefined) await api.tabs.update(tab.id, { pinned: true }).catch(() => {});
  }
}

/**
 * 打开（或切到已经开着的）搜索专用页。
 *
 * - 已经开着一个：切过去；如果当前就停在它上面（用户又按了一次快捷键），
 *   给浮层发「收起」，页面随后自己关掉
 * - 一个都没开：新建一个并固定，全局只留一个，不堆标签页
 */
export async function openSearchPage(fromTabId?: number): Promise<void> {
  const url = api.runtime.getURL(SEARCH_PAGE_PATH);
  const tabs = (await api.tabs.query({}).catch(() => [])) as Array<{
    id?: number;
    url?: string;
    windowId?: number;
    pinned?: boolean;
  }>;
  const pages = tabs.filter(
    (tab) => typeof tab.id === "number" && (tab.url ?? "").includes(SEARCH_PAGE_PATH),
  );
  const existing = pages[0];

  // 手动打开过多个就顺手收掉多余的：这个页面只该有一个
  for (const extra of pages.slice(1)) {
    if (extra.id !== undefined) await api.tabs.remove(extra.id).catch(() => {});
  }

  if (existing?.id !== undefined) {
    if (existing.id === fromTabId) {
      try {
        await api.tabs.sendMessage(existing.id, { type: "ldcn:overlay-toggle" });
        return;
      } catch {
        /* 浮层还没挂上：退回到「切过去」 */
      }
    }
    // 从别的页面又触发了一次：来源改成这次的位置，收起时回到最新上下文
    await rememberSearchOrigin(fromTabId);
    // 被手动取消固定过就顺手钉回去：这个页面本来就不该在标签栏里游荡
    if (existing.pinned === false) {
      await api.tabs.update(existing.id, { pinned: true }).catch(() => {});
    }
    await api.tabs.update(existing.id, { active: true }).catch(() => {});
    // 在别的窗口里也得把窗口提到前面，否则只是「在后台切了个标签」
    if (existing.windowId !== undefined && typeof api.windows?.update === "function") {
      await api.windows.update(existing.windowId, { focused: true }).catch(() => {});
    }
    return;
  }

  await rememberSearchOrigin(fromTabId);
  await createPinnedSearchTab(url);
}

/** 每次启动都恢复成弹窗，避免历史配置残留把图标变成无动作 */
export async function syncActionPopup(): Promise<void> {
  try {
    await api.action.setPopup({ popup: "popup/index.html" });
  } catch {
    /* 老浏览器不支持动态切换，保持默认弹窗 */
  }
}

/** 监听工具栏图标点击；popup 不可用时兜底 */
export function startActionWatchers(): void {
  api.action.onClicked.addListener(() => {
    void handleActionClick();
  });
}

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
 * 轮询到页面就绪再注入浮层（新标签页加载时文档未 ready，注入会失败）。
 * 250ms 一次，超时就放弃：浮层是纯增强，失败不打扰用户。
 */
export async function injectOverlayWhenReady(tabId: number, deadlineMs: number): Promise<boolean> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < deadlineMs) {
    const tab = await api.tabs.get(tabId).catch(() => null);
    if (!tab) return false; // 标签页被关掉了
    if (tab.status === "complete") {
      try {
        await api.scripting.executeScript({
          target: { tabId },
          files: ["search-overlay.js"],
        });
        return true;
      } catch {
        /* 还没就绪或没有权限，继续等 */
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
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

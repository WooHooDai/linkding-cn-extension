import { browser, storageGet, storageRemove, storageSet } from "./storage.js";
import type { PageMetadata, TabInfo } from "./types.js";

/** 角标：已收藏时显示星标（浅灰底黄星），未收藏清空；popup 与 background 共用这一份 */
export const BADGE_TEXT = "★";
/** 页面加载后校验失败时，用空心星表示「上次已知已收藏，但没有联网确认」 */
export const BADGE_STALE_TEXT = "☆";
export const BADGE_COLOR = "#7a8291";
export const BADGE_TEXT_COLOR = "#ffdf6e";

/**
 * 打开收藏面板：
 *   - Chrome 127+ / Firefox 109+ 有 action.openPopup()，效果等同点击工具栏图标
 *   - 其它版本 / 调用失败时回落到一个独立 popup 窗口（同一个页面）
 * 右键菜单的点击本身就是用户手势，满足 openPopup 的要求。
 */
const PENDING_URL_KEY = "ldcn.pending-url";
const PENDING_URL_TTL = 15000;
const PANEL_NOTICE_KEY = "ldcn.panel-notice";
const PANEL_NOTICE_TTL = 60_000;

interface PendingPanel {
  url?: string;
  notice?: string;
  at: number;
}

/** 右键「添加此链接」/静默收藏失败时，把目标 URL 和提示交给面板（action popup 没法带参数） */
export async function setPendingPanel(url?: string, notice?: string): Promise<void> {
  await storageSet(PENDING_URL_KEY, { url, notice, at: Date.now() });
}

export async function takePendingPanel(): Promise<{ url: string | null; notice: string | null }> {
  const entry = await storageGet<PendingPanel>(PENDING_URL_KEY);
  if (!entry) return { url: null, notice: null };
  await storageRemove(PENDING_URL_KEY);
  if (Date.now() - entry.at > PENDING_URL_TTL) return { url: null, notice: null };
  return { url: entry.url ?? null, notice: entry.notice ?? null };
}

/** 后台任务（快照/静默收藏）结束后写一条提示，下一次打开对应页面的面板时展示 */
export async function setPanelNotice(url: string, message: string): Promise<void> {
  await storageSet(PANEL_NOTICE_KEY, { url, message, at: Date.now() });
}

/** 新一次操作成功后清掉该 URL 的旧提示，避免下次打开面板时翻出已经过期的失败信息 */
export async function clearPanelNotice(targetUrl?: string): Promise<void> {
  const entry = await storageGet<{ url?: string; message?: string; at: number }>(PANEL_NOTICE_KEY);
  if (!entry?.message) return;
  if (targetUrl && entry.url && entry.url.replace(/\/$/, "") !== targetUrl.replace(/\/$/, "")) {
    return;
  }
  await storageRemove(PANEL_NOTICE_KEY);
}

export async function takePanelNotice(targetUrl?: string): Promise<string | null> {
  const entry = await storageGet<{ url?: string; message?: string; at: number }>(PANEL_NOTICE_KEY);
  if (!entry?.message) return null;
  if (Date.now() - entry.at > PANEL_NOTICE_TTL) {
    await storageRemove(PANEL_NOTICE_KEY);
    return null;
  }
  // 用户打开的是另一个页面：先别消费，留给真正对应的页面。
  // 同一 URL 的尾斜杠差异不应该让快照失败提示丢掉，比较时忽略末尾斜杠。
  if (entry.url && targetUrl && entry.url.replace(/\/$/, "") !== targetUrl.replace(/\/$/, "")) {
    return null;
  }
  await storageRemove(PANEL_NOTICE_KEY);
  return entry.message;
}

export async function openPanel(url?: string, notice?: string): Promise<void> {
  const api = browser();
  if (url || notice) await setPendingPanel(url, notice);
  try {
    if (typeof api.action?.openPopup === "function") {
      await api.action.openPopup();
      return;
    }
  } catch {
    /* 老版本不支持，走窗口兜底 */
  }
  // 窗口版面板拿不到「当前窗口的页面」，把目标 tab 带进 hash
  let hash = "";
  try {
    const [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true });
    if (typeof tab?.id === "number") hash = `#tab=${tab.id}`;
  } catch {
    /* 拿不到就让面板自己回落到查询 */
  }

  await api.windows.create({
    url: api.runtime.getURL(`popup/index.html${hash}`),
    type: "popup",
    width: 480,
    height: 680,
  });
}

/**
 * 取「要收藏的那个标签页」。
 *
 * 工具栏 popup 的 currentWindow 就是页面所在窗口，直接查 active 即可；
 * 但右键菜单在旧浏览器上会退化成独立 popup 窗口（见 openPanel），
 * 那时 currentWindow 指向的是面板自己（chrome-extension://），所以
 * openPanel 会把目标 tab id 放进 URL hash，这里优先用它。
 */
export async function getActiveTab(): Promise<TabInfo> {
  const api = browser();
  const fromHash = Number(new URLSearchParams(location.hash.slice(1)).get("tab"));

  if (Number.isFinite(fromHash) && fromHash > 0) {
    try {
      const tab = await api.tabs.get(fromHash);
      if (tab?.url) return { id: tab.id, url: tab.url, title: tab.title ?? "" };
    } catch {
      /* 标签页已关闭，回落到下面的查询 */
    }
  }

  const tabs = await api.tabs.query({ active: true, currentWindow: true });
  const tab = tabs?.[0];
  if (tab?.url) return { id: tab.id, url: tab.url, title: tab.title ?? "" };

  // 兜底：任意窗口里第一个 http(s) 标签页（面板自己那个扩展页会被过滤掉）
  const all = await api.tabs.query({ active: true });
  const page = (all ?? []).find((item: any) => /^https?:/i.test(item.url ?? ""));
  return { id: page?.id, url: page?.url ?? "", title: page?.title ?? "" };
}

/**
 * 在页面里读元数据。只依赖 activeTab 授权，不需要全站 host 权限；
 * 遇到浏览器内置页（chrome:// 等）会失败，此时返回空值，由调用方决定回退策略。
 */
export async function capturePage(tabId?: number): Promise<PageMetadata> {
  const empty: PageMetadata = { title: "", description: "", author: "", image: "" };
  if (typeof tabId !== "number") return empty;

  /**
   * 取值规则对齐服务端的内置提取（`website_loader._extract_json_ld`）：
   *   1. JSON-LD（application/ld+json）——服务端在没有站点适配器时的默认来源
   *   2. 常规 meta（og / description / author / twitter:image）
   *   3. <title> 兜底
   * 这样「浏览器优先」拿到的是和服务端同一套规则下的值，而不是只看 og。
   */
  const readPage = () => {
    const readMeta = (name: string, attribute: "name" | "property") => {
      const element = document.querySelector(`meta[${attribute}="${name}"]`);
      return element?.getAttribute("content") ?? "";
    };
    const absoluteUrl = (value: string) => {
      if (!value) return "";
      try {
        const resolved = new URL(value.trim(), location.href);
        return /^https?:$/.test(resolved.protocol) ? resolved.href : "";
      } catch {
        return "";
      }
    };

    // 与服务端一致的跳过类型：这些节点只描述站点，不描述当前内容
    const skipTypes = new Set(["WebSite", "Organization", "BreadcrumbList"]);

    const toStringValue = (value: unknown): string => {
      if (value === null || value === undefined) return "";
      if (typeof value === "string") return value.trim();
      if (typeof value === "number" || typeof value === "boolean") return String(value);
      if (Array.isArray(value)) {
        for (const item of value) {
          const result = toStringValue(item);
          if (result) return result;
        }
        return "";
      }
      if (typeof value === "object") {
        const record = value as Record<string, unknown>;
        for (const key of [
          "url",
          "src",
          "href",
          "content",
          "text",
          "title",
          "name",
          "description",
        ]) {
          const result = toStringValue(record[key]);
          if (result) return result;
        }
      }
      return "";
    };

    const readJsonLd = () => {
      const result = { title: "", description: "", author: "", image: "" };
      const scripts = document.querySelectorAll('script[type="application/ld+json"]');
      for (const script of Array.from(scripts)) {
        const raw = script.textContent?.trim();
        if (!raw) continue;
        let data: unknown;
        try {
          data = JSON.parse(raw);
        } catch {
          continue;
        }
        const items: unknown[] = Array.isArray(data)
          ? data
          : data && typeof data === "object"
            ? [
                data,
                ...(((data as Record<string, unknown>)["@graph"] as unknown[] | undefined) ?? []),
              ]
            : [];

        for (const item of items) {
          if (!item || typeof item !== "object") continue;
          const record = item as Record<string, unknown>;
          const type = record["@type"];
          const types = Array.isArray(type) ? type : typeof type === "string" ? [type] : [];
          if (types.some((value) => skipTypes.has(String(value)))) continue;

          const title = record.headline ?? record.name ?? record.title;
          const description = record.description;
          const candidate = {
            title: typeof title === "string" ? title.trim() : "",
            description: typeof description === "string" ? description.trim() : "",
            author: "",
            image: "",
          };
          // 作者只随「内容型」节点携带：只有标题或描述存在时才算内容节点
          if (candidate.title || candidate.description) {
            const author = record.author;
            if (author && typeof author === "object" && !Array.isArray(author)) {
              candidate.author = toStringValue((author as Record<string, unknown>).name);
              if (!candidate.author) candidate.author = toStringValue(author);
            } else {
              candidate.author = toStringValue(author);
            }
          }
          candidate.image = toStringValue(record.image ?? record.thumbnailUrl);

          if (candidate.title || candidate.description || candidate.author || candidate.image) {
            return candidate;
          }
        }
      }
      return result;
    };

    const jsonLd = readJsonLd();
    return {
      title: jsonLd.title || readMeta("og:title", "property") || document.title || "",
      description:
        jsonLd.description ||
        readMeta("description", "name") ||
        readMeta("og:description", "property"),
      author: jsonLd.author || readMeta("author", "name") || readMeta("article:author", "property"),
      image:
        absoluteUrl(jsonLd.image) ||
        absoluteUrl(readMeta("og:image", "property") || readMeta("twitter:image", "name")),
    };
  };

  try {
    const results = await browser().scripting.executeScript({
      target: { tabId },
      func: readPage,
    });
    return (results?.[0]?.result as PageMetadata) ?? empty;
  } catch {
    return empty;
  }
}

export async function setBadge(tabId: number | undefined, text: string, color = "#2f7d5b") {
  if (typeof tabId !== "number") return;
  try {
    const action = browser().action;
    await action.setBadgeText({ tabId, text });
    if (text) {
      await action.setBadgeBackgroundColor({ tabId, color });
      // Chrome 110+ / Firefox 109+ 才支持文字色；旧版保持浏览器自动对比色。
      if (typeof action.setBadgeTextColor === "function") {
        await action.setBadgeTextColor({
          tabId,
          color: text === BADGE_TEXT ? BADGE_TEXT_COLOR : "#ffffff",
        });
      }
    }
  } catch {
    /* 部分页面不允许写角标，忽略 */
  }
}

export function closeWindow(): void {
  window.close();
}

/**
 * 用 SingleFile 抓取当前页面的 HTML。
 *
 * SingleFile 的外部消息 API：`{ method: "capture-page", tabId, displayName }`，返回
 * `{ content, filename }`（首次调用它会打开自己的选项页，让用户允许本扩展抓取）。
 * 拿到内容后由扩展自己上传到实例，这样快照才能和书签一起落库。
 *
 * 超时不能按普通页面抓取来定：SingleFile 的首次授权窗口允许等待 5 分钟，
 * 过短的超时会在用户点「允许」前就放弃，看起来像“没有调用 SingleFile”。
 */
const SINGLEFILE_CHROME_ID = "mpiodijhokgodhhofbcjdecpffjipkle";
const SINGLEFILE_EDGE_ID = "efnbkdcfmcmnhlkaijjjmhjjgladedno";
const SINGLEFILE_FIREFOX_ID = "{531906d3-e22f-4a6c-a102-8057b88a1a63}";
const SINGLEFILE_TIMEOUT = 315_000;

/** 不同商店给 SingleFile 发了不同 ID；按当前浏览器优先，其余作为兜底。 */
function singleFileExtensionIds(): string[] {
  const userAgent = navigator.userAgent;
  if (/firefox/i.test(userAgent)) return [SINGLEFILE_FIREFOX_ID];
  if (/Edg\//i.test(userAgent)) return [SINGLEFILE_EDGE_ID, SINGLEFILE_CHROME_ID];
  return [SINGLEFILE_CHROME_ID, SINGLEFILE_EDGE_ID];
}

export interface SingleFileCapture {
  content: Blob;
  filename: string;
}

let lastSingleFileFailure = "";

/** 最近一次 SingleFile 抓取失败的结构化原因，供后台写日志/提示 */
export function getLastSingleFileFailure(): string {
  return lastSingleFileFailure;
}

/** 传给 SingleFile 的授权页，避免那里只显示一串扩展 ID */
function singleFileDisplayName(api: any): string {
  try {
    const message = api.i18n?.getMessage?.("extensionName");
    if (typeof message === "string" && message.trim()) return message.trim();
    const manifestName = api.runtime?.getManifest?.()?.name;
    if (
      typeof manifestName === "string" &&
      manifestName.trim() &&
      !manifestName.startsWith("__MSG_")
    ) {
      return manifestName.trim();
    }
  } catch {
    /* i18n 不可用时用固定名称 */
  }
  return "linkding-cn";
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("singlefile timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function singleFileBlob(content: unknown): Blob | null {
  if (content instanceof Blob) return content;
  if (typeof content === "string") return new Blob([content], { type: "text/html" });
  if (content instanceof ArrayBuffer) return new Blob([content], { type: "text/html" });
  if (ArrayBuffer.isView(content)) {
    const bytes = new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
    return new Blob([bytes.slice().buffer], { type: "text/html" });
  }
  // SingleFile 开启 compressContent 时会回传 number[]（压缩包），不能当 HTML 上传
  if (Array.isArray(content)) {
    lastSingleFileFailure = "compressed-content";
    return null;
  }
  return null;
}

export async function captureWithSingleFile(tabId?: number): Promise<SingleFileCapture | null> {
  lastSingleFileFailure = "";
  if (typeof tabId !== "number") {
    lastSingleFileFailure = "no-tab";
    return null;
  }
  const api = browser();
  const message = {
    method: "capture-page",
    tabId,
    displayName: singleFileDisplayName(api),
  };

  const failures: string[] = [];
  for (const extensionId of singleFileExtensionIds()) {
    try {
      const response: unknown = await withTimeout(
        api.runtime.sendMessage(extensionId, message),
        SINGLEFILE_TIMEOUT,
      );
      if (!response || response === false) {
        failures.push(`${extensionId}: no-response`);
        continue;
      }

      // 兼容两种返回：直接给 HTML 字符串，或 { content, filename }
      const payload =
        typeof response === "object" && response !== null
          ? (response as { content?: unknown; filename?: unknown })
          : { content: response, filename: undefined };
      if (!payload.content) {
        failures.push(`${extensionId}: empty-content`);
        continue;
      }
      const blob = singleFileBlob(payload.content);
      if (!blob) {
        failures.push(`${extensionId}: unsupported-content`);
        continue;
      }

      return {
        content: blob,
        filename: payload.filename ? String(payload.filename) : "snapshot.html",
      };
    } catch (error) {
      const messageText = String(error);
      failures.push(`${extensionId}: ${messageText}`);
      if (/timeout/i.test(messageText)) lastSingleFileFailure = "timeout";
    }
  }

  if (!lastSingleFileFailure) {
    lastSingleFileFailure = failures.join("; ") || "not-installed-or-unauthorized";
  }
  console.warn("[ldcn] SingleFile 抓取失败", lastSingleFileFailure);
  return null;
}

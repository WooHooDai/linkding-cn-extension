import { loadConfig, type Instance } from "../core/config.js";
import { browser } from "../core/storage.js";
import { invalidateBookmark, refreshInstanceTabs } from "./badge.js";

const api = browser();

export type BookmarkMutation =
  | { kind: "delete"; bookmarkId: number }
  | { kind: "restore"; bookmarkId: number }
  | { kind: "bulk"; path: "bookmarks" | "archived" | "trash" };

/**
 * 从一次网页端请求里认出会改变书签存在性的操作。
 *
 * 单条接口能拿到 id：`POST /api/bookmarks/{id}/trash/`、`DELETE /api/bookmarks/{id}/`、
 * `POST /api/bookmarks/{id}/restore/`。批量表单只有 `/bookmarks/action` 这类路径，
 * 请求体里有具体动作和 id，但读取所有请求体代价太大；这里按「批量成功后刷新
 * 本实例最近看过的标签页」处理，标签页重新问一次服务器即可得到正确状态。
 */
export function parseBookmarkMutation(
  rawUrl: string,
  method: string,
  statusCode: number,
  instance: Pick<Instance, "baseUrl">,
): BookmarkMutation | null {
  if (method !== "DELETE" && method !== "POST") return null;

  let request: URL;
  let base: URL;
  try {
    request = new URL(rawUrl);
    base = new URL(instance.baseUrl);
  } catch {
    return null;
  }
  if (request.origin !== base.origin) return null;

  const basePath = base.pathname.replace(/\/+$/, "");

  // 批量表单：服务端成功后通常 302 回列表页；只接受 2xx/3xx，避免把登录跳转当成成功。
  const bulkMatch = /^\/(bookmarks|bookmarks\/archived|bookmarks\/trash)\/action\/?$/.exec(
    request.pathname.slice(basePath.length),
  );
  if (bulkMatch) {
    if (method !== "POST" || statusCode < 200 || statusCode >= 400) return null;
    const path = bulkMatch[1].replace("bookmarks/", "") as "bookmarks" | "archived" | "trash";
    return { kind: "bulk", path };
  }

  if (statusCode < 200 || statusCode >= 300) return null;
  const prefix = `${basePath}/api/bookmarks/`;
  if (!request.pathname.startsWith(prefix)) return null;
  const rest = request.pathname.slice(prefix.length);

  if (method === "DELETE") {
    const match = /^(\d+)\/?$/.exec(rest);
    return match ? { kind: "delete", bookmarkId: Number(match[1]) } : null;
  }
  const trash = /^(\d+)\/trash\/?$/.exec(rest);
  if (trash) return { kind: "delete", bookmarkId: Number(trash[1]) };
  const restore = /^(\d+)\/restore\/?$/.exec(rest);
  if (restore) return { kind: "restore", bookmarkId: Number(restore[1]) };
  return null;
}

/** 便宜的 URL 预过滤：绝大多数请求在读配置之前就被排除。 */
export function isBookmarkMutationCandidate(rawUrl: string): boolean {
  try {
    const path = new URL(rawUrl).pathname;
    return (
      /\/api\/bookmarks\/\d+(?:\/(?:trash|restore))?\/?$/.test(path) ||
      /\/bookmarks\/(?:archived\/|trash\/)?action\/?$/.test(path)
    );
  } catch {
    return false;
  }
}

async function handleCompleted(details: any): Promise<void> {
  if (!details || details.tabId < 0) return;
  if (!isBookmarkMutationCandidate(details.url)) return;
  if (details.statusCode < 200 || details.statusCode >= 400) return;
  const config = await loadConfig();
  for (const instance of config.instances) {
    if (instance.enabled === false || !instance.baseUrl) continue;
    const mutation = parseBookmarkMutation(
      details.url,
      details.method,
      details.statusCode,
      instance,
    );
    if (!mutation) continue;

    if (mutation.kind === "delete") {
      const found = await invalidateBookmark(instance.id, mutation.bookmarkId);
      // 缓存被限额淘汰时仍要兜底：刷新本实例最近看过的标签页，避免角标残留。
      if (!found) await refreshInstanceTabs(instance.id);
    } else {
      // 恢复会让之前熄灭的星重新亮起；批量删除/恢复拿不到单条 id，统一刷新。
      await refreshInstanceTabs(instance.id);
    }
    return;
  }
}

/**
 * 同一浏览器里在实例网页端删除/恢复时，webRequest 能观察到已完成的请求。
 * 这里只做「刷新角标」，不读响应体、不新增轮询。
 *
 * 其他设备/其他客户端的改动没有浏览器事件，仍靠页面加载或弹窗打开时校验。
 */
export function startBookmarkMutationWatcher(): void {
  const webRequest = api.webRequest;
  if (!webRequest?.onCompleted?.addListener) return;
  webRequest.onCompleted.addListener(
    (details: any) => {
      void handleCompleted(details);
    },
    { urls: ["http://*/*", "https://*/*"] },
  );
}

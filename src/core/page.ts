/**
 * 页面可收藏性判定。
 *
 * 浏览器内置页（chrome://、edge://、about:、扩展页）不是网页，没有可抓取的
 * 内容，也拿不到 tab.url；本地文件（file://）虽然能拿到地址，但实例抓不到它，
 * 存进去只会得到一条空壳书签。这两类都该在弹窗里说清楚，而不是让用户
 * 对着一个空表单猜为什么保存失败。
 */

export type PageSupport =
  | { supported: true }
  | {
      supported: false;
      /** 判定依据：非网页协议 / 本地文件 / 拿不到地址 */
      reason: "internal" | "local" | "unknown";
      /** 展示给用户的 protocol，如 chrome:、edge:、file: */
      scheme: string;
    };

function schemeOf(url: string): string {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(url);
  return match ? match[1].toLowerCase() : "";
}

/**
 * 只有 http(s) 能收藏。
 * 其它协议一律按不可收藏处理：内置页抓不到内容，ftp/ws/file 这类地址
 * 服务端也取不回来，存进去只会是一条只有标题的空壳。
 */
export function classifyPage(url: string): PageSupport {
  const trimmed = (url || "").trim();
  const scheme = schemeOf(trimmed);

  if (!trimmed || !scheme) {
    // 没有 URL：新标签页、被隐藏地址的页面都走这里
    return { supported: false, reason: "unknown", scheme: "" };
  }
  if (scheme === "http" || scheme === "https") {
    return { supported: true };
  }
  if (scheme === "file") {
    return { supported: false, reason: "local", scheme };
  }
  return { supported: false, reason: "internal", scheme };
}

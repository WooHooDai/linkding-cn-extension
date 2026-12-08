import { browser } from "../core/storage.js";

const api = browser();

/**
 * favicon：走浏览器自己的 favicon 缓存（chrome-extension://<id>/_favicon/），
 * 不产生网络请求；转成 data URL 返回，避免页面 CSP 挡住 chrome-extension:// 图片。
 * Firefox 没有这个虚拟路径，返回 null（浮层用首字母占位）。
 */
const faviconCache = new Map<string, string | null>();

async function blobToDataUrl(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  let binary = "";
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return `data:${blob.type || "image/png"};base64,${btoa(binary)}`;
}

export async function faviconDataUrl(url: string): Promise<string | null> {
  if (!/^https?:/i.test(url)) return null;
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return null;
  }
  if (faviconCache.has(origin)) return faviconCache.get(origin) ?? null;

  const supported =
    typeof api.runtime.getURL === "function" && !/firefox/i.test(navigator.userAgent);
  if (!supported) {
    faviconCache.set(origin, null);
    return null;
  }

  try {
    // 个别站点会让 favicon 服务去网络取图，超时就放弃，别拖慢列表
    const response = await Promise.race([
      fetch(api.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(url)}&size=32`)),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 800)),
    ]);
    const data = response && response.ok ? await blobToDataUrl(await response.blob()) : null;
    faviconCache.set(origin, data);
    return data;
  } catch {
    faviconCache.set(origin, null);
    return null;
  }
}

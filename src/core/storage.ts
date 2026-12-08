/**
 * storage 封装：Chrome MV3 的 chrome.* 已经返回 Promise，Firefox 的 browser.* 原生
 * Promise，这里统一取浏览器对象，后续调用都 await。
 */
/**
 * 取浏览器对象必须延迟到调用时：MV3 的 service worker、页面、测试桩
 * 拿到 chrome/browser 的时机都不同，模块加载时缓存一份会在某些环境直接拿到 undefined。
 */
export function browser(): any {
  return (globalThis as any).browser ?? (globalThis as any).chrome;
}

export async function storageGet<T>(key: string): Promise<T | undefined> {
  const result = await browser().storage.local.get(key);
  return result?.[key] as T | undefined;
}

export async function storageSet(key: string, value: unknown): Promise<void> {
  await browser().storage.local.set({ [key]: value });
}

export async function storageRemove(key: string): Promise<void> {
  await browser().storage.local.remove(key);
}

export function originOf(url: string): string {
  try {
    return new URL(url).origin + "/*";
  } catch {
    return "";
  }
}

export async function hasHostPermission(url: string): Promise<boolean> {
  const origin = originOf(url);
  if (!origin) return false;
  try {
    return await browser().permissions.contains({ origins: [origin] });
  } catch {
    return false;
  }
}

export async function requestHostPermission(url: string): Promise<boolean> {
  const origin = originOf(url);
  if (!origin) return false;
  try {
    return await browser().permissions.request({ origins: [origin] });
  } catch {
    return false;
  }
}

/** 全站访问权限：申请一次之后，新加的实例、窗口版面板的页面读取都直接可用 */
export const ALL_SITE_ORIGINS = ["http://*/*", "https://*/*"];

export async function hasAllHostPermissions(): Promise<boolean> {
  try {
    return await browser().permissions.contains({ origins: ALL_SITE_ORIGINS });
  } catch {
    return false;
  }
}

/**
 * 申请「在所有站点上使用」。必须在用户手势里调用（点击「添加」/「测试」都算）。
 * 已授权时 Chrome 直接返回 true，不会弹窗。
 */
export async function requestAllHostPermissions(): Promise<boolean> {
  try {
    return await browser().permissions.request({ origins: ALL_SITE_ORIGINS });
  } catch {
    return false;
  }
}

export async function storageSetMany(values: Record<string, unknown>): Promise<void> {
  await browser().storage.local.set(values);
}

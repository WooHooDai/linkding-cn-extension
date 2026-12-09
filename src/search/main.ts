/**
 * 搜索专用页。
 *
 * 内置页（chrome://）、扩展页、PDF 阅读器这些没法注入内容脚本的地方，以前是
 * 打开实例自己的书签页 —— 等于把用户从当前上下文里拽走。现在改成打开这个扩展页，
 * 让同一份浮层脚本跑在扩展自己的页面上：搜索能力完全一致，而且搜完关掉就走，
 * 不打扰原来的页面。
 *
 * 这个页面只做两件事：把浮层脚本挂上、浮层消失了就把自己收走。
 */

import { loadConfig } from "../core/config.js";
import { browser } from "../core/storage.js";
import { OVERLAY_HOST_ID, type UiMessage } from "../core/messages.js";
import { applyTheme } from "../core/theme.js";

const api = browser();
/** 浮层是单独构建的 IIFE，按包内绝对路径加载（扩展页 CSP 不允许内联脚本） */
const OVERLAY_SCRIPT = "search-overlay.js";

/** 让 background 把这个临时标签页关掉；关了窗口就没了，报错也不用管 */
function closePage(): void {
  const message: UiMessage = { type: "ldcn:close-search-tab" };
  void Promise.resolve(api.runtime.sendMessage(message)).catch(() => {});
}

/**
 * 浮层一消失就收页：用户按 Esc 关掉、或者别的标签页把全局单例关了，
 * 两种情况都不该留一个空标签页在这里。
 */
function watchOverlay(): void {
  // 脚本一 load 浮层就已经挂上了，不能等第一次 DOM 变动才记「见过了」
  let seen = document.getElementById(OVERLAY_HOST_ID) !== null;
  if (seen) document.querySelector(".boot-hint")?.setAttribute("hidden", "");
  let closing = false;
  const observer = new MutationObserver(() => {
    const host = document.getElementById(OVERLAY_HOST_ID);
    if (host) {
      seen = true;
      document.querySelector(".boot-hint")?.setAttribute("hidden", "");
      return;
    }
    if (!seen || closing) return;
    closing = true;
    observer.disconnect();
    closePage();
  });
  observer.observe(document.documentElement, { childList: true });
}

function mountOverlay(): void {
  const script = document.createElement("script");
  script.src = api.runtime.getURL(OVERLAY_SCRIPT);
  script.addEventListener("load", watchOverlay);
  script.addEventListener("error", () => {
    const hint = document.querySelector(".boot-hint");
    if (hint) hint.textContent = "搜索浮层没有加载成功，请重新打开这个页面。";
  });
  document.head.append(script);
}

/** 先按配置铺一层底色，再挂浮层，避免半路闪一下另一种明暗 */
async function boot(): Promise<void> {
  const config = await loadConfig().catch(() => null);
  applyTheme(config?.theme ?? "auto");
  mountOverlay();
}

void boot();

/**
 * 明暗主题：三态（跟随系统 / 强制浅色 / 强制深色）。
 *
 * 两份主题表是 <link data-theme> 带 media 的样式，跟随系统时交给
 * prefers-color-scheme 自己切；强制某一侧就把 media 改成「全开 / 全关」。
 * 另外把「实际生效」的明暗写到 <html data-theme-resolved>，供主题表里
 * 没有的变量（如皮肤里的 --tag-color）选值。
 */
import type { Theme } from "./config.js";

type Resolved = "light" | "dark";

const SYSTEM_LIGHT = "(prefers-color-scheme: light)";
const SYSTEM_DARK = "(prefers-color-scheme: dark)";

let systemQuery: MediaQueryList | null = null;
let current: Theme = "auto";

function systemMode(): Resolved {
  return systemQuery?.matches ? "dark" : "light";
}

/** 当前应当生效的明暗：强制值时忽略系统设置 */
export function resolveTheme(theme: Theme = "auto"): Resolved {
  if (theme === "light" || theme === "dark") return theme;
  return systemMode();
}

function mediaFor(theme: Theme, side: Resolved): string {
  if (theme === "auto") return side === "dark" ? SYSTEM_DARK : SYSTEM_LIGHT;
  return theme === side ? "all" : "not all";
}

function paint(theme: Theme): void {
  for (const link of Array.from(document.querySelectorAll("link[data-theme]"))) {
    const side = link.getAttribute("data-theme") === "dark" ? "dark" : "light";
    link.setAttribute("media", mediaFor(theme, side));
  }
  document.documentElement.dataset.themeResolved = resolveTheme(theme);
}

function watchSystem(): void {
  if (systemQuery || typeof window.matchMedia !== "function") return;
  systemQuery = window.matchMedia(SYSTEM_DARK);
  systemQuery.addEventListener("change", () => {
    // 强制某一侧时，系统怎么切都不动
    if (current !== "auto") return;
    paint(current);
  });
}

/** 设置页、弹窗、搜索页在初始化时调用；主题改了直接再调一次即可 */
export function applyTheme(theme: Theme = "auto"): void {
  current = theme;
  watchSystem();
  paint(theme);
}

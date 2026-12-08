/**
 * 主题跟随系统：两份主题表靠 <link media> 的 prefers-color-scheme 自动切换，
 * 不再提供手动开关。这里只补一件事——把「实际生效」的明暗写到
 * <html data-theme-resolved> 上，供主题表里没有的变量（如皮肤里的 --tag-color）选值。
 */
type Resolved = "light" | "dark";

let systemQuery: MediaQueryList | null = null;

function resolveMode(): Resolved {
  return systemQuery?.matches ? "dark" : "light";
}

export function applyTheme(): void {
  if (!systemQuery && typeof window.matchMedia === "function") {
    systemQuery = window.matchMedia("(prefers-color-scheme: dark)");
    systemQuery.addEventListener("change", () => {
      document.documentElement.dataset.themeResolved = resolveMode();
    });
  }
  document.documentElement.dataset.themeResolved = resolveMode();
}

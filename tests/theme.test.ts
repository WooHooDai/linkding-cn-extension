/**
 * 三态主题：跟随系统时把 media 交回 prefers-color-scheme，
 * 强制浅色 / 深色时把另一侧彻底关掉（`not all`），并把实际生效的明暗写到 html 上。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

interface FakeLink {
  attrs: Record<string, string>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

function makeLink(side: "light" | "dark"): FakeLink {
  const attrs: Record<string, string> = { "data-theme": side };
  return {
    attrs,
    getAttribute: (name) => attrs[name] ?? null,
    setAttribute: (name, value) => {
      attrs[name] = value;
    },
  };
}

const lightLink = makeLink("light");
const darkLink = makeLink("dark");
const html = { dataset: {} as Record<string, string> };

const handlers: Array<() => void> = [];
const system = { dark: false };

vi.stubGlobal("document", {
  querySelectorAll: (selector: string) =>
    selector === "link[data-theme]" ? [lightLink, darkLink] : [],
  documentElement: html,
});

vi.stubGlobal("window", {
  matchMedia: () => ({
    get matches() {
      return system.dark;
    },
    addEventListener: (_type: string, handler: () => void) => handlers.push(handler),
    removeEventListener: () => {},
  }),
});

beforeEach(() => {
  system.dark = false;
  html.dataset = {};
});

describe("主题", () => {
  it("跟随系统：两份主题表仍然交给 prefers-color-scheme", async () => {
    const { applyTheme } = await import("../src/core/theme.js");
    applyTheme("auto");
    expect(lightLink.attrs.media).toBe("(prefers-color-scheme: light)");
    expect(darkLink.attrs.media).toBe("(prefers-color-scheme: dark)");
    expect(html.dataset.themeResolved).toBe("light");
  });

  it("强制深色：系统是浅色也压过去", async () => {
    const { applyTheme } = await import("../src/core/theme.js");
    applyTheme("dark");
    expect(lightLink.attrs.media).toBe("not all");
    expect(darkLink.attrs.media).toBe("all");
    expect(html.dataset.themeResolved).toBe("dark");
  });

  it("强制浅色：系统是深色也压过去", async () => {
    const { applyTheme } = await import("../src/core/theme.js");
    system.dark = true;
    applyTheme("light");
    expect(lightLink.attrs.media).toBe("all");
    expect(darkLink.attrs.media).toBe("not all");
    expect(html.dataset.themeResolved).toBe("light");
  });

  it("切回跟随系统后，系统设置重新生效", async () => {
    const { applyTheme } = await import("../src/core/theme.js");
    applyTheme("light");
    system.dark = true;
    applyTheme("auto");
    expect(lightLink.attrs.media).toBe("(prefers-color-scheme: light)");
    expect(darkLink.attrs.media).toBe("(prefers-color-scheme: dark)");
    expect(html.dataset.themeResolved).toBe("dark");
  });

  it("系统明暗变化：跟随系统时实时切换", async () => {
    const { applyTheme } = await import("../src/core/theme.js");
    applyTheme("auto");
    expect(handlers.length).toBeGreaterThan(0);
    system.dark = true;
    for (const handler of handlers) handler();
    expect(html.dataset.themeResolved).toBe("dark");
  });

  it("系统明暗变化：强制值时不受影响", async () => {
    const { applyTheme } = await import("../src/core/theme.js");
    applyTheme("light");
    system.dark = true;
    for (const handler of handlers) handler();
    expect(html.dataset.themeResolved).toBe("light");
    expect(lightLink.attrs.media).toBe("all");
  });

  it("不传参数时按跟随系统处理", async () => {
    const { applyTheme, resolveTheme } = await import("../src/core/theme.js");
    applyTheme();
    expect(html.dataset.themeResolved).toBe("light");
    system.dark = true;
    expect(resolveTheme("auto")).toBe("dark");
    expect(resolveTheme("light")).toBe("light");
    expect(resolveTheme("dark")).toBe("dark");
  });
});

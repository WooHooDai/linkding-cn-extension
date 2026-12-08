// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG, type ExtensionConfig } from "../src/core/config.js";
import { OptionsPage } from "../src/ui/options.js";

const BASE = "https://ld.example.com";

function installChrome() {
  const store = new Map<string, unknown>([
    [
      "ldcn.config",
      {
        ...DEFAULT_CONFIG,
        instances: [{ id: "i1", name: "linkding-cn 1", baseUrl: BASE, token: "t", enabled: true }],
        activeInstanceId: "i1",
        language: "zh",
      },
    ],
  ]);
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: store.get(key) }),
        set: async (value: Record<string, unknown>) => {
          for (const [key, item] of Object.entries(value)) store.set(key, item);
        },
        remove: async (key: string) => {
          store.delete(key);
        },
      },
    },
    permissions: {
      contains: async () => true,
      request: async () => true,
    },
    runtime: { openOptionsPage: vi.fn() },
  });
  return store;
}

/** 实例能力探测在本用例里不是重点：一律 404，退化成「未知」 */
function installFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ detail: "Not found" }), { status: 404 })),
  );
}

function storedConfig(store: Map<string, unknown>): ExtensionConfig {
  return store.get("ldcn.config") as ExtensionConfig;
}

beforeEach(() => {
  document.body.innerHTML = "";
  installChrome();
  installFetch();
});

describe("设置页", () => {
  it("开关改动后不需要点保存就已经落盘", async () => {
    const store = installChrome();
    const element = new OptionsPage();
    document.body.append(element);

    await vi.waitFor(() => expect(element.querySelector("#opt-toggle-precache")).toBeTruthy());

    // 「自动检查是否已收藏」默认开 → 关掉
    const checkbox = element.querySelector<HTMLInputElement>("#opt-toggle-precache")!;
    expect(checkbox.checked).toBe(true);
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event("change", { bubbles: true }));

    await vi.waitFor(() => expect(storedConfig(store).precache).toBe(false));
  });

  it("搜索保留设置：切到限时后显示秒数并落盘", async () => {
    const store = installChrome();
    const element = new OptionsPage();
    document.body.append(element);

    await vi.waitFor(() =>
      expect(element.querySelector('input[name="search-retention"][value="never"]')).toBeTruthy(),
    );
    const timed = element.querySelector<HTMLInputElement>(
      'input[name="search-retention"][value="timed"]',
    )!;
    timed.checked = true;
    timed.dispatchEvent(new Event("change", { bubbles: true }));

    await vi.waitFor(() => expect(storedConfig(store).searchRetention).toBe("timed"));
    await vi.waitFor(() =>
      expect(element.querySelector("#opt-search-retention-seconds")).toBeTruthy(),
    );
    const seconds = element.querySelector<HTMLInputElement>("#opt-search-retention-seconds")!;
    expect(seconds.value).toBe("60");
    seconds.value = "15";
    seconds.dispatchEvent(new Event("input", { bubbles: true }));

    await vi.waitFor(() => expect(storedConfig(store).searchRetentionSeconds).toBe(15));
  });

  it("快捷标签输入框即时保存", async () => {
    const store = installChrome();
    const element = new OptionsPage();
    document.body.append(element);

    await vi.waitFor(() => expect(element.querySelector("#opt-quick-tags")).toBeTruthy());
    const input = element.querySelector<HTMLInputElement>("#opt-quick-tags")!;
    input.value = "待读 工作";
    input.dispatchEvent(new Event("input", { bubbles: true }));

    await vi.waitFor(() => expect(storedConfig(store).quickTags).toBe("待读 工作"));
  });

  it("添加实例：直接追加一行并聚焦名称，地址会被规范化", async () => {
    const store = installChrome();
    const element = new OptionsPage();
    document.body.append(element);

    await vi.waitFor(() => expect(element.textContent).toContain("添加"));
    const addButton = [...element.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "添加",
    )!;
    addButton.click();

    await vi.waitFor(() => expect(storedConfig(store).instances).toHaveLength(2));
    const saved = storedConfig(store);
    // 已有当前实例时，新加的不会抢走它
    expect(saved.activeInstanceId).toBe("i1");

    const added = saved.instances[1];
    expect(added.name).toBe("linkding-cn 2");

    const nameInput = element.querySelector<HTMLInputElement>(`#instance-name-${added.id}`)!;
    expect(document.activeElement).toBe(nameInput);

    // 地址是行内输入框，失焦/防抖后落盘并规范化
    const urlInput = element.querySelector<HTMLInputElement>(`[data-instance-url="${added.id}"]`)!;
    urlInput.value = "ld.example.com/sub/";
    urlInput.dispatchEvent(new Event("input", { bubbles: true }));

    await vi.waitFor(() =>
      expect(storedConfig(store).instances[1].baseUrl).toBe("https://ld.example.com/sub"),
    );
  });

  it("复制实例会生成同名副本，其余字段一致", async () => {
    const store = installChrome();
    const element = new OptionsPage();
    document.body.append(element);

    await vi.waitFor(() => expect(element.textContent).toContain("复制"));
    const copyButton = [...element.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "复制",
    )!;
    copyButton.click();

    await vi.waitFor(() => expect(storedConfig(store).instances).toHaveLength(2));
    const [, copy] = storedConfig(store).instances;
    expect(copy.name).toBe("linkding-cn 1 副本");
    expect(copy.baseUrl).toBe(BASE);
    expect(copy.token).toBe("t");
  });
});

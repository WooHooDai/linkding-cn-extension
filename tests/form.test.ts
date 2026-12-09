// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BookmarkForm } from "../src/ui/form.js";
import { DEFAULT_CONFIG } from "../src/core/config.js";

const BASE = "https://ld.example.com";

function installChrome(
  options: {
    tabUrl?: string;
    config?: Partial<typeof DEFAULT_CONFIG>;
    pageMeta?: { title?: string; description?: string; author?: string; image?: string };
  } = {},
) {
  const store = new Map<string, unknown>([
    [
      "ldcn.config",
      {
        ...DEFAULT_CONFIG,
        instances: [{ id: "i1", name: "linkding-cn 1", baseUrl: BASE, token: "t", enabled: true }],
        activeInstanceId: "i1",
        language: "zh",
        ...options.config,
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
    runtime: { openOptionsPage: vi.fn(), sendMessage: vi.fn(async () => true) },
    tabs: {
      query: async () => [
        {
          id: 1,
          url: options.tabUrl ?? "https://www.python.org/",
          title: "Welcome to Python.org",
        },
      ],
      create: vi.fn(),
    },
    scripting: {
      executeScript: async () => {
        if (!options.pageMeta) throw new Error("blocked in test");
        return [{ result: options.pageMeta }];
      },
    },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  });
  return store;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function installFetch() {
  const fetchMock = vi.fn(async (input: any, init?: RequestInit) => {
    const url = String(input);
    const path = new URL(url).pathname;

    if (path.endsWith("/api/extension-meta/")) {
      return json({
        schema_version: 1,
        product: "linkding-cn",
        version: "1.4.0",
        rules_version: 1,
        tag_rules: {
          max_suggestions: 100,
          max_suggestions_compact: 10,
          max_suggestions_search: 5,
          cjk_after_non_cjk: true,
        },
        capabilities: {
          pinyin_tags: true,
          tag_bookmark_count: true,
          auto_tags_in_check: true,
          auto_tags_endpoint: true,
          disable_auto_tags: true,
          author: true,
          preview_image_remote_url: true,
          trash: true,
          archive: true,
          snapshot_upload: true,
        },
        endpoints: {},
        features: {
          enable_sharing: true,
          default_mark_unread: true,
          default_mark_shared: false,
          enable_automatic_html_snapshots: true,
        },
      });
    }

    if (path.endsWith("/api/tags/")) {
      return json({
        results: [
          { name: "软件", bookmark_count: 12 },
          { name: "python", bookmark_count: 9, pinyin_full: "python" },
        ],
      });
    }

    if (path.endsWith("/api/bookmarks/auto-tags/")) {
      return json({ auto_tags: ["软件"], bookmark_exists: false });
    }

    if (path.endsWith("/api/bookmarks/check/")) {
      return json({
        bookmark: null,
        metadata: {
          url: "https://www.python.org/",
          title: "Welcome to Python.org",
          author: "Python Docs",
          preview_image: "https://www.python.org/static/img/python-logo.png",
        },
        auto_tags: ["软件", "python"],
      });
    }

    if (path.endsWith("/api/bookmarks/") && init?.method === "POST") {
      return json(
        { id: 42, url: "https://www.python.org/", title: "x", unread: false, shared: false },
        201,
      );
    }

    return json({ detail: "Not found" }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** 已收藏条目的桩：check 同时回 bookmark 与规则标签，PATCH/归档都成功 */
function installExistingFetch(
  tagNames: string[] = ["软件", "python"],
  options: {
    isDeleted?: boolean;
    trash?: boolean;
    previewImageUrl?: string;
    previewImageRemote?: string;
    previewRemoteCapability?: boolean;
    snapshotAssets?: Array<{
      id: number;
      asset_type: string;
      status: string;
      date_created?: string;
    }>;
  } = {},
) {
  const existing = {
    id: 7,
    url: "https://www.python.org/",
    title: "Welcome to Python.org",
    description: "",
    notes: "",
    author: "",
    preview_image_remote_url: options.previewImageRemote ?? "",
    preview_image_url: options.previewImageUrl ?? "",
    tag_names: tagNames,
    unread: false,
    shared: false,
    is_archived: false,
    is_deleted: options.isDeleted ?? false,
    date_added: "2026-11-18T09:12:00Z",
    date_modified: "2026-11-20T10:00:00Z",
  };
  const fetchMock = vi.fn(async (input: any, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/api/extension-meta/")) {
      return json({
        schema_version: 1,
        product: "linkding-cn",
        version: "1.4.0",
        rules_version: 1,
        tag_rules: {
          max_suggestions: 100,
          max_suggestions_compact: 10,
          max_suggestions_search: 5,
          cjk_after_non_cjk: true,
        },
        capabilities: {
          pinyin_tags: true,
          tag_bookmark_count: true,
          auto_tags_in_check: true,
          auto_tags_endpoint: true,
          disable_auto_tags: true,
          author: true,
          preview_image_remote_url: options.previewRemoteCapability ?? true,
          trash: options.trash ?? true,
          archive: true,
          snapshot_upload: true,
        },
        endpoints: {},
        features: { enable_sharing: true, default_mark_unread: true },
      });
    }
    if (path.endsWith("/api/tags/")) {
      return json({ results: [{ name: "软件" }, { name: "python" }] });
    }
    if (path.endsWith("/api/bookmarks/7/assets/")) {
      return json({
        count: options.snapshotAssets?.length ?? 0,
        results: options.snapshotAssets ?? [],
      });
    }
    if (path.endsWith("/api/bookmarks/check/")) {
      return json({
        bookmark: existing,
        metadata: {},
        auto_tags: ["软件", "python"],
      });
    }
    if (path.endsWith("/api/bookmarks/7/") && init?.method === "PATCH") {
      return json({ ...existing, ...JSON.parse(String(init?.body ?? "{}")) });
    }
    if (path.endsWith("/api/bookmarks/7/archive/")) {
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/api/bookmarks/7/unarchive/")) {
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/api/bookmarks/7/restore/")) {
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/api/bookmarks/7/trash/")) {
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/api/bookmarks/7/") && init?.method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    return json({ detail: "Not found" }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  document.body.innerHTML = "";
  vi.resetModules();
  installChrome();
  installFetch();
});

describe("收藏弹窗", () => {
  it("配置齐全时加载表单，展示页面标题与规则自动标签", async () => {
    const element = new BookmarkForm();
    document.body.append(element);

    await vi.waitFor(() => {
      expect(element.querySelector("#input-title")).toBeTruthy();
    });

    const title = element.querySelector<HTMLInputElement>("#input-title");
    expect(title?.value).toBe("Welcome to Python.org");

    const chips = element.querySelectorAll<HTMLButtonElement>(".auto-tag");
    expect([...chips].map((chip) => chip.textContent?.trim())).toEqual(["软件", "python"]);
  });

  it("点自动标签可以取消，且取消后再次命中不会自动加回", async () => {
    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(element.querySelector("#input-title")).toBeTruthy());

    // 标签默认是显示态，点一下才出现输入框
    const view = element.querySelector<HTMLElement>(".detail-tags-view");
    expect(view?.textContent).toContain("#软件");
    view?.click();
    await element.updateComplete;

    const tagInput = element.querySelector<any>("ldcn-tag-input");
    expect(tagInput.value).toContain("软件");

    element.querySelectorAll<HTMLButtonElement>(".auto-tag")[0].click();
    await element.updateComplete;

    expect(tagInput.value).not.toContain("软件");
    expect(
      element.querySelectorAll<HTMLButtonElement>(".auto-tag")[0].getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("标签行整行可点，但自动标签 chip 不会误触编辑", async () => {
    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(element.querySelector("#input-title")).toBeTruthy());

    const row = element.querySelector<HTMLElement>(".detail-row--tags");
    expect(row).toBeTruthy();

    // 点自动标签 chip 只切换规则标签，不应被整行点击区抢走成编辑态
    element.querySelector<HTMLButtonElement>(".auto-tag")?.click();
    await element.updateComplete;
    expect(element.querySelector("ldcn-tag-input")).toBeNull();

    // 点标签名（而不是标签值）也应该进入编辑；证明点击区覆盖整行
    row?.querySelector<HTMLElement>(".detail-label")?.click();
    await element.updateComplete;
    expect(element.querySelector("ldcn-tag-input")).toBeTruthy();
  });

  it("保存时按能力下发 author / 预览图，并带上规则排除的标签", async () => {
    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(element.querySelector("#input-title")).toBeTruthy());

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    element.querySelectorAll<HTMLButtonElement>(".auto-tag")[0].click();
    await element.updateComplete;

    const saveButton = element.querySelector<HTMLButtonElement>(".popup-footer .btn-primary");
    saveButton?.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("已保存"));

    const post = fetchMock.mock.calls.find(
      ([input, init]) => String(input).includes("/api/bookmarks/") && init?.method === "POST",
    );
    expect(post).toBeTruthy();
    const body = JSON.parse(String(post?.[1]?.body));
    expect(body.tag_names).not.toContain("软件");
    // 取消掉的规则标签靠 disable_auto_tags 生效，不再单独下发排除列表
    expect(String(post?.[0])).toContain("disable_auto_tags");
    expect(body).toHaveProperty("author");
    expect(body).toHaveProperty("preview_image_remote_url");
  });

  it("上游实例只回 bookmark_exists 时回查到已有书签，改走 PATCH 而不是重复 POST", async () => {
    const existing = {
      id: 7,
      url: "https://www.python.org/",
      title: "Welcome to Python.org",
      description: "",
      notes: "",
      tag_names: ["软件"],
      unread: false,
      shared: false,
      is_archived: false,
      is_deleted: false,
    };
    const fetchMock = vi.fn(async (input: any, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/api/extension-meta/")) return json({ detail: "Not found" }, 404);
      if (path.endsWith("/api/tags/"))
        return json({ results: [{ name: "软件", bookmark_count: 3 }] });
      if (path.endsWith("/api/bookmarks/check/"))
        return json({
          bookmark: null,
          bookmark_exists: true,
          metadata: { url: "https://www.python.org/", title: "Welcome to Python.org" },
          auto_tags: [],
        });
      if (path.endsWith("/api/bookmarks/") && !init?.method) return json({ results: [existing] });
      if (path.endsWith("/api/bookmarks/7/") && init?.method === "PATCH") return json(existing);
      if (path.endsWith("/trash/")) {
        return new Response("Not Found", {
          status: 404,
          headers: { "content-type": "text/html" },
        });
      }
      return json({ detail: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() =>
      expect(element.querySelector(".popup-footer .detail-icon-btn")).toBeTruthy(),
    );

    element.querySelector<HTMLButtonElement>(".popup-footer .btn-primary")?.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("已保存"));

    const patch = fetchMock.mock.calls.find(
      ([input, init]) => String(input).includes("/api/bookmarks/7/") && init?.method === "PATCH",
    );
    expect(patch).toBeTruthy();
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          String(input).includes("/api/bookmarks/") &&
          !String(input).includes("/trash/") &&
          init?.method === "POST",
      ),
    ).toBe(false);
  });

  it("没有配置时给出两步引导而不是空白表单", async () => {
    const store = installChrome();
    store.set("ldcn.config", { ...DEFAULT_CONFIG, language: "zh" });

    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(document.body.textContent).toContain("先连上你的实例"));
  });

  it("内置页面不渲染表单，只给一句结论和关闭按钮", async () => {
    installChrome({ tabUrl: "chrome://extensions/" });

    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(document.body.textContent).toContain("无法收藏该页面"));

    expect(document.body.textContent).toContain("chrome: 页面无法注入脚本");
    expect(element.querySelector(".popup-shell input")).toBeNull();
    expect(element.querySelector(".popup-empty-actions button")?.textContent).toContain("关闭");
  });

  it("本地文件同样判定为不可收藏", async () => {
    installChrome({ tabUrl: "file:///Users/me/notes.html" });

    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(document.body.textContent).toContain("无法收藏该页面"));
    expect(document.body.textContent).toContain("本地文件（file:）无法被实例抓取");
    expect(element.querySelector(".popup-shell input")).toBeNull();
  });

  it("输入法组词时按 Cmd+Enter 不会提交", async () => {
    const fetchMock = installFetch();
    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(element.querySelector("#input-title")).toBeTruthy());

    const form = element.querySelector("div")!;
    form.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        metaKey: true,
        isComposing: true,
        bubbles: true,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));

    const posted = fetchMock.mock.calls.some(
      ([input, init]) => String(input).includes("/api/bookmarks/") && init?.method === "POST",
    );
    expect(posted).toBe(false);
  });

  it("打开弹窗时即使有旧缓存，也要向服务器重新确认", async () => {
    const store = installChrome({
      pageMeta: {
        title: "页面标题",
        description: "页面描述",
        author: "页面作者",
        image: "https://cdn.example.com/cover.jpg",
      },
      config: { metadataSource: "browser" },
    });
    store.set("ldcn.page-cache", {
      "i1|https://www.python.org/": {
        url: "https://www.python.org/",
        instanceId: "i1",
        at: Date.now(),
        check: {
          bookmark: {
            id: 7,
            url: "https://www.python.org/",
            title: "旧缓存标题",
            description: "",
            unread: false,
            shared: false,
          },
          metadata: { url: "https://www.python.org/", title: "旧缓存标题", description: "" },
          auto_tags: [],
        },
      },
    });
    const fetchMock = vi.fn(async (input: any) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/api/extension-meta/")) {
        return json({
          schema_version: 1,
          product: "linkding-cn",
          rules_version: 1,
          capabilities: { auto_tags_endpoint: true, auto_tags_in_check: true, trash: true },
          endpoints: {},
        });
      }
      if (path.endsWith("/api/tags/")) return json({ results: [] });
      if (path.endsWith("/api/bookmarks/auto-tags/")) {
        return json({ auto_tags: [], bookmark_exists: false, bookmark_id: null });
      }
      return json({ detail: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(element.querySelector("#input-title")).toBeTruthy());
    await vi.waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) => String(input).includes("/api/bookmarks/auto-tags/")),
      ).toBe(true),
    );

    const urls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(urls.some((url) => url.includes("/api/bookmarks/check/"))).toBe(false);
  });

  it("浏览器优先且页面四个字段齐全时，不再请求服务端抓取", async () => {
    installChrome({
      pageMeta: {
        title: "页面标题",
        description: "页面描述",
        author: "页面作者",
        image: "https://cdn.example.com/cover.jpg",
      },
      config: { metadataSource: "browser" },
    });

    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(element.querySelector("#input-title")).toBeTruthy());

    expect(element.querySelector<HTMLTextAreaElement>("#input-title")?.value).toBe("页面标题");
    expect(element.querySelector<HTMLTextAreaElement>(".detail-author-input")?.value).toBe(
      "页面作者",
    );

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const urls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(urls.some((url) => url.includes("/api/bookmarks/check/"))).toBe(false);
    expect(urls.some((url) => url.includes("/api/bookmarks/auto-tags/"))).toBe(true);
  });

  it("右键添加链接时用链接地址，而不是当前页面地址", async () => {
    const store = installChrome();
    store.set("ldcn.pending-url", { url: "https://example.com/some-link", at: Date.now() });

    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(element.querySelector("#input-url")).toBeTruthy());

    expect(element.querySelector<HTMLInputElement>("#input-url")?.value).toBe(
      "https://example.com/some-link",
    );
    // 用一次就清掉，避免下次打开面板误用
    expect(store.get("ldcn.pending-url")).toBeUndefined();
  });

  it("元数据来源：服务器优先用服务端标题，浏览器优先用页面标题", async () => {
    installChrome({
      pageMeta: { title: "浏览器标题", description: "浏览器描述" },
      config: { metadataSource: "server" },
    });
    const serverFirst = new BookmarkForm();
    document.body.append(serverFirst);
    await vi.waitFor(() => expect(serverFirst.querySelector("#input-title")).toBeTruthy());
    expect(serverFirst.querySelector<HTMLTextAreaElement>("#input-title")?.value).toBe(
      "Welcome to Python.org",
    );
    serverFirst.remove();

    installChrome({
      pageMeta: { title: "浏览器标题", description: "浏览器描述", author: "页面作者" },
      config: { metadataSource: "browser" },
    });
    const browserFirst = new BookmarkForm();
    document.body.append(browserFirst);
    await vi.waitFor(() => expect(browserFirst.querySelector("#input-title")).toBeTruthy());
    expect(browserFirst.querySelector<HTMLTextAreaElement>("#input-title")?.value).toBe(
      "浏览器标题",
    );
    // 浏览器优先对所有字段生效：页面里有作者就用页面的（按服务端内置规则取）
    expect(browserFirst.querySelector<HTMLTextAreaElement>(".detail-author-input")?.value).toBe(
      "页面作者",
    );
  });

  it("默认状态直接取实例的默认值：实例默认未读 → 默认未读", async () => {
    installChrome();

    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(document.body.textContent).toContain("未读"));

    const [unreadChip] = element.querySelectorAll<HTMLButtonElement>(".detail-status-chip");
    expect(unreadChip.textContent?.trim()).toBe("未读");
    // 详情弹窗里「已读」才是高亮态，未读是虚线圆
    expect(unreadChip.className).not.toContain("active");
  });

  it("快捷标签显示在自动标签区；默认不并入标签框", async () => {
    installChrome({ config: { quickTags: "待读" } });

    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(element.querySelector(".detail-tags-view")).toBeTruthy());

    const chips = [...element.querySelectorAll<HTMLButtonElement>(".auto-tag")].map((chip) =>
      chip.textContent?.trim(),
    );
    expect(chips).toContain("待读");
    const text = element.querySelector<HTMLElement>(".detail-tags-view")?.textContent ?? "";
    expect(text).not.toContain("#待读");
  });

  it("开启自动添加快捷标签后，标签框里就有它", async () => {
    installChrome({ config: { quickTags: "待读", quickTagsAuto: true } });

    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(element.querySelector(".detail-tags-view")).toBeTruthy());

    const text = element.querySelector<HTMLElement>(".detail-tags-view")?.textContent ?? "";
    expect(text).toContain("#待读");
  });

  it("点状态 chip 可以切换未读，并体现在保存载荷里", async () => {
    installChrome();

    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(element.querySelector("#input-title")).toBeTruthy());

    const unreadChip = element.querySelector<HTMLButtonElement>(".detail-status-chip");
    unreadChip?.click();
    await element.updateComplete;

    element.querySelector<HTMLButtonElement>(".popup-footer .btn-primary")?.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("已保存"));

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const post = fetchMock.mock.calls.find(
      ([input, init]) => String(input).includes("/api/bookmarks/") && init?.method === "POST",
    );
    expect(JSON.parse(String(post?.[1]?.body)).unread).toBe(false);
  });

  it("已收藏的书签也显示规则自动标签：带上的实线、没带上的虚线", async () => {
    installExistingFetch(["软件"]);
    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() =>
      expect(element.querySelector(".popup-footer .detail-icon-btn")).toBeTruthy(),
    );

    const chips = [...element.querySelectorAll<HTMLButtonElement>(".auto-tag")];
    expect(chips.map((chip) => chip.textContent?.trim())).toEqual(["软件", "python"]);
    expect(chips[0].getAttribute("aria-pressed")).toBe("true");
    expect(chips[1].getAttribute("aria-pressed")).toBe("false");
  });

  it("编辑时把规则标签从标签框里删掉，保存按提交的标签原样落库", async () => {
    const fetchMock = installExistingFetch(["软件", "python"]);
    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() =>
      expect(element.querySelector(".popup-footer .detail-icon-btn")).toBeTruthy(),
    );

    element.querySelector<HTMLElement>(".detail-tags-view")?.click();
    await element.updateComplete;

    const input = element.querySelector<HTMLInputElement>(".tag-editor input")!;
    input.value = "python";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await element.updateComplete;

    element.querySelector<HTMLButtonElement>(".popup-footer .btn-primary")?.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("已保存"));

    const patch = fetchMock.mock.calls.find(
      ([input2, init]) => String(input2).includes("/api/bookmarks/7/") && init?.method === "PATCH",
    );
    const body = JSON.parse(String(patch?.[1]?.body));
    expect(body.tag_names).toEqual(["python"]);
    expect(String(patch?.[0])).toContain("disable_auto_tags");
  });

  it("linkding 预览图也能展示，但不会作为远程字段回写", async () => {
    const fetchMock = installExistingFetch(["软件"], {
      previewImageUrl: "https://ld.example.com/static/previews/7.png",
      previewImageRemote: "",
      previewRemoteCapability: false,
    });
    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() =>
      expect(element.querySelector(".popup-footer .detail-icon-btn")).toBeTruthy(),
    );

    const label = [...element.querySelectorAll(".detail-label")].find((item) =>
      item.textContent?.includes("预览图"),
    );
    const image = element.querySelector<HTMLImageElement>(".detail-preview-image");
    expect(label?.textContent).toContain("预览图");
    expect(label?.textContent).not.toContain("只读");
    expect(element.querySelector(".detail-preview-link")).toBeNull();
    expect(image?.getAttribute("src")).toBe("https://ld.example.com/static/previews/7.png");

    element.querySelector<HTMLButtonElement>(".popup-footer .btn-primary")?.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("已保存"));

    const patch = fetchMock.mock.calls.find(
      ([input, init]) => String(input).includes("/api/bookmarks/7/") && init?.method === "PATCH",
    );
    expect(JSON.parse(String(patch?.[1]?.body))).not.toHaveProperty("preview_image_remote_url");
  });

  it("本地下载图与远程图都存在时，优先显示本地图且不回写远程字段", async () => {
    const fetchMock = installExistingFetch(["软件"], {
      previewImageUrl: "https://ld.example.com/static/previews/7.png",
      previewImageRemote: "https://cdn.example.com/original/7.png",
    });
    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() =>
      expect(element.querySelector(".popup-footer .detail-icon-btn")).toBeTruthy(),
    );

    const label = [...element.querySelectorAll(".detail-label")].find((item) =>
      item.textContent?.includes("预览图"),
    );
    const image = element.querySelector<HTMLImageElement>(".detail-preview-image");
    expect(label?.textContent).toContain("预览图");
    expect(label?.textContent).not.toContain("只读");
    expect(element.querySelector(".detail-preview-link")).toBeNull();
    expect(image?.getAttribute("src")).toBe("https://ld.example.com/static/previews/7.png");

    element.querySelector<HTMLButtonElement>(".popup-footer .btn-primary")?.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("已保存"));

    const patch = fetchMock.mock.calls.find(
      ([input, init]) => String(input).includes("/api/bookmarks/7/") && init?.method === "PATCH",
    );
    expect(JSON.parse(String(patch?.[1]?.body))).not.toHaveProperty("preview_image_remote_url");
  });

  it("点归档 chip 只切换状态，不关闭弹窗", async () => {
    installExistingFetch();
    const closeSpy = vi.spyOn(window, "close").mockImplementation(() => {});
    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() =>
      expect(element.querySelector(".popup-footer .detail-icon-btn")).toBeTruthy(),
    );

    const archiveChip = [
      ...element.querySelectorAll<HTMLButtonElement>(".detail-status-chip"),
    ].find((chip) => chip.textContent?.includes("未归档"))!;
    archiveChip.click();
    await vi.waitFor(() =>
      expect(
        [...element.querySelectorAll(".detail-status-chip")].some((chip) =>
          chip.textContent?.includes("已归档"),
        ),
      ).toBe(true),
    );
    expect(closeSpy).not.toHaveBeenCalled();
    closeSpy.mockRestore();
  });
  it("check 说已收藏但按 URL 搜不到时停止保存，避免覆盖别的条目", async () => {
    const fetchMock = vi.fn(async (input: any, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/api/extension-meta/")) {
        return json({
          schema_version: 1,
          product: "linkding-cn",
          version: "1.4.0",
          rules_version: 1,
          tag_rules: {
            max_suggestions: 100,
            max_suggestions_compact: 10,
            max_suggestions_search: 5,
            cjk_after_non_cjk: true,
          },
          capabilities: { trash: true, auto_tags_in_check: true },
          endpoints: {},
          features: {},
        });
      }
      if (path.endsWith("/api/tags/")) return json({ results: [] });
      if (path.endsWith("/api/bookmarks/check/")) {
        return json({ bookmark: null, bookmark_exists: true, metadata: { title: "页面" } });
      }
      if (path.endsWith("/api/bookmarks/") && !init?.method) {
        return json({
          count: 1,
          results: [{ id: 9, url: "https://other.example/", title: "另一条书签" }],
        });
      }
      return json({ detail: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(element.querySelector("#input-title")).toBeTruthy());

    element.querySelector<HTMLButtonElement>(".popup-footer .btn-primary")?.click();
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("按 URL 搜索无法定位到具体条目"),
    );
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) => String(input).endsWith("/api/bookmarks/") && init?.method === "POST",
      ),
    ).toBe(false);
  });

  it("未收藏页面不显示快照/阅读页入口", async () => {
    installFetch();
    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(element.querySelector("#input-title")).toBeTruthy());
    expect(element.querySelector(".detail-weblinks")).toBeNull();
  });

  it("已收藏当前页没有快照时显示「暂无快照」和创建图标", async () => {
    installExistingFetch(["软件"]);
    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(element.querySelector(".detail-weblinks")).toBeTruthy());

    const snapshotGroup = element.querySelector(".weblink-group");
    expect(snapshotGroup?.textContent).toContain("暂无快照");
    const button = element.querySelector<HTMLButtonElement>('[data-action="snapshot"]');
    expect(button?.textContent?.trim()).toBe("");
    expect(button?.getAttribute("aria-label")).toBe("创建快照");
    expect(button?.querySelector("svg")).toBeTruthy();
    expect(button?.title).toBe("调用当前浏览器 SingleFile 插件创建快照");
    button?.click();
    await vi.waitFor(() => expect(element.textContent).toContain("快照已创建"));

    const sendMessage = globalThis.chrome.runtime.sendMessage as unknown as ReturnType<
      typeof vi.fn
    >;
    expect(sendMessage).toHaveBeenCalledWith({
      type: "ldcn:snapshot",
      bookmarkId: 7,
      url: "https://www.python.org/",
      instanceId: "i1",
      tabId: 1,
      manual: true,
    });
  });

  it("没有快照时阅读页是按钮：点击后先让浏览器生成快照，失败只提示不改用服务端", async () => {
    installExistingFetch(["软件"]);
    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(element.querySelector(".detail-weblinks")).toBeTruthy());

    // 没有快照时不该出现可点开的阅读页链接
    expect(element.querySelector('a[href$="/bookmarks/7/read"]')).toBeNull();
    const readerButton = element.querySelector<HTMLButtonElement>('[data-action="reader"]');
    expect(readerButton?.textContent).toContain("阅读页");

    const sendMessage = globalThis.chrome.runtime.sendMessage as unknown as ReturnType<
      typeof vi.fn
    >;
    sendMessage.mockImplementation(async (message: { type?: string }) =>
      message?.type === "ldcn:open-reader" ? false : true,
    );

    readerButton?.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("快照保存失败"));

    expect(sendMessage).toHaveBeenCalledWith({
      type: "ldcn:open-reader",
      bookmarkId: 7,
      url: "https://www.python.org/",
      readerUrl: `${BASE}/bookmarks/7/read`,
      tabId: 1,
      instanceId: "i1",
      hasSnapshot: false,
      canCapture: true,
    });
    // 失败时既不打开阅读页，也绝不请求服务端补建
    const tabsCreate = globalThis.chrome.tabs.create as unknown as ReturnType<typeof vi.fn>;
    expect(tabsCreate).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "ldcn:snapshot" }),
    );
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) => String(input).includes("/snapshot") && init?.method === "POST",
      ),
    ).toBe(false);
  });

  it("已有最新快照时显示「最新快照」和重新创建图标，阅读页图标在链接外", async () => {
    installExistingFetch(["软件"], {
      snapshotAssets: [
        {
          id: 88,
          asset_type: "snapshot",
          status: "complete",
          date_created: "2026-12-01T10:00:00Z",
        },
      ],
    });
    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(element.querySelector('a[href$="/assets/88"]')).toBeTruthy());

    const snapshotLink = element.querySelector<HTMLAnchorElement>('a[href$="/assets/88"]');
    expect(snapshotLink?.textContent).toContain("最新快照");
    expect(snapshotLink?.target).toBe("_blank");

    const readerLink = element.querySelector<HTMLAnchorElement>('a[href$="/bookmarks/7/read"]');
    expect(readerLink?.textContent).toContain("阅读页");
    expect(readerLink?.href).toBe(`${BASE}/bookmarks/7/read`);
    expect(readerLink?.querySelector("svg")).toBeNull();
    expect(readerLink?.parentElement?.querySelector("svg")).toBeTruthy();

    const snapshotGroup = element.querySelector(".weblink-group");
    expect(snapshotGroup?.querySelectorAll("svg")).toHaveLength(2);

    // 有快照时阅读页就是普通链接：交给浏览器直接打开，不再走快照流程
    expect(readerLink?.getAttribute("target")).toBe("_blank");
    expect(element.querySelector('[data-action="reader"]')).toBeNull();

    const createButton = element.querySelector<HTMLButtonElement>('[data-action="snapshot"]');
    expect(createButton?.textContent?.trim()).toBe("");
    expect(createButton?.getAttribute("aria-label")).toBe("重新创建");
    expect(createButton?.querySelector("svg")).toBeTruthy();
    expect(createButton?.title).toBe("调用当前浏览器 SingleFile 插件创建快照");

    const metaLine = element.querySelector(".detail-meta-line");
    expect(metaLine?.querySelector(".detail-author-input")).toBeTruthy();
    expect(metaLine?.querySelectorAll(".detail-meta-item")).toHaveLength(2);
    expect(metaLine?.querySelector(".detail-meta-item")?.getAttribute("title")).toBe(
      "2026/11/18 收藏",
    );
  });

  it("删除确认按实例能力区分回收站与不可恢复", async () => {
    installExistingFetch(["软件"], { trash: true });
    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() =>
      expect(element.querySelector(".popup-footer .detail-icon-btn")).toBeTruthy(),
    );
    element.querySelector<HTMLButtonElement>('[data-action="delete"]')?.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("移入回收站"));
    expect(document.body.textContent).not.toContain("彻底删除，无法恢复");
    expect(
      [...element.querySelectorAll("button")].some((button) =>
        button.textContent?.includes("彻底删除"),
      ),
    ).toBe(true);

    (element as any).setModel({
      capabilities: {
        ...(element as any).model.capabilities,
        trash: false,
        metaAvailable: false,
      },
      deleteConfirm: true,
    });
    await element.updateComplete;
    expect(document.body.textContent).toContain("彻底删除，无法恢复");
  });

  it("能力声明没有回收站但路由实际存在时，仍显示移入回收站", async () => {
    installExistingFetch(["软件"], { trash: false });
    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() =>
      expect(element.querySelector(".popup-footer .detail-icon-btn")).toBeTruthy(),
    );
    element.querySelector<HTMLButtonElement>('[data-action="delete"]')?.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("移入回收站"));
    expect(document.body.textContent).not.toContain("彻底删除，无法恢复");
  });

  it("回收站实例的移入回收站与彻底删除走不同端点", async () => {
    const fetchMock = installExistingFetch(["软件"], { trash: true });
    const closeSpy = vi.spyOn(window, "close").mockImplementation(() => {});
    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() =>
      expect(element.querySelector(".popup-footer .detail-icon-btn")).toBeTruthy(),
    );
    element.querySelector<HTMLButtonElement>('[data-action="delete"]')?.click();
    await vi.waitFor(() => expect(element.querySelector(".popup-modal")).toBeTruthy());

    const button = (label: string) =>
      [...element.querySelectorAll("button")].find((item) => item.textContent?.includes(label));
    button("移入回收站")?.click();
    await vi.waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input).includes("/api/bookmarks/7/trash/") && init?.method === "POST",
        ),
      ).toBe(true),
    );
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) => String(input).endsWith("/api/bookmarks/7/") && init?.method === "DELETE",
      ),
    ).toBe(false);

    (element as any).setModel({ saving: false, deleteConfirm: true });
    await element.updateComplete;
    button("彻底删除")?.click();
    await vi.waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input).endsWith("/api/bookmarks/7/") && init?.method === "DELETE",
        ),
      ).toBe(true),
    );
    closeSpy.mockRestore();
  });

  it("旧版 auto-tags 没有 bookmark_is_deleted 时，仍能用完整 check 找到回收站条目", async () => {
    installChrome({
      pageMeta: {
        title: "Welcome to Python.org",
        description: "The official home of the Python Programming Language.",
        author: "Python Docs",
        image: "https://www.python.org/static/img/python-logo.png",
      },
      config: { metadataSource: "browser" },
    });
    const deleted = {
      id: 7,
      url: "https://www.python.org/",
      title: "Welcome to Python.org",
      tags: [],
      tag_names: [],
      unread: false,
      shared: false,
      is_archived: false,
      is_deleted: true,
    };
    const fetchMock = vi.fn(async (input: any) => {
      const url = new URL(String(input));
      const path = url.pathname;
      if (path.endsWith("/api/extension-meta/")) {
        return json({
          schema_version: 1,
          product: "linkding-cn",
          rules_version: 1,
          capabilities: {
            auto_tags_endpoint: true,
            auto_tags_in_check: true,
            trash: true,
            archive: true,
          },
          endpoints: {},
        });
      }
      if (path.endsWith("/api/tags/")) return json({ results: [] });
      if (path.endsWith("/api/bookmarks/auto-tags/")) {
        return json({ auto_tags: [], bookmark_exists: true });
      }
      if (path.endsWith("/api/bookmarks/check/")) {
        return json({ bookmark: deleted, metadata: {}, auto_tags: [] });
      }
      if (path.endsWith("/api/bookmarks/")) return json({ results: [] });
      return json({ detail: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(document.body.textContent).toContain("书签在回收站"));
    expect(element.textContent).toContain("恢复书签");
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).includes("/api/bookmarks/check/")),
    ).toBe(true);
  });

  it("回收站里的书签展示恢复入口，恢复后回到编辑表单", async () => {
    const fetchMock = installExistingFetch(["软件"], { isDeleted: true });
    const element = new BookmarkForm();
    document.body.append(element);
    await vi.waitFor(() => expect(document.body.textContent).toContain("书签在回收站"));
    expect(element.textContent).toContain("恢复后才能继续编辑或重新收藏");

    const restore = Array.from(element.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("恢复书签"),
    );
    expect(restore).toBeTruthy();
    restore?.click();
    await vi.waitFor(() => expect(document.body.textContent).not.toContain("书签在回收站"));
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          String(input).includes("/api/bookmarks/7/restore/") && init?.method === "POST",
      ),
    ).toBe(true);
  });
});

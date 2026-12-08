import { describe, expect, it } from "vitest";
import {
  applyAutoTags,
  buildPayload,
  mergePageMetadata,
  mergeTagNames,
  previewDraft,
  removeTagNames,
  validateUrl,
  type Draft,
} from "../src/core/draft.js";
import type { Capabilities, TagRules } from "../src/core/types.js";
import { DEFAULT_TAG_RULES } from "../src/core/kernel.js";

const rules: TagRules = DEFAULT_TAG_RULES;

const baseCapabilities: Capabilities = {
  metaAvailable: false,
  pinyinTags: false,
  autoTagsInCheck: true,
  autoTagsEndpoint: false,
  disableAutoTags: false,
  author: false,
  previewImageRemoteUrl: false,
  trash: false,
  archive: true,
  bundles: false,
  shareEnabled: false,
  snapshotsEnabled: false,
  rulesVersion: 0,
  tagRules: rules,
  endpoints: {},
};

const draft: Draft = {
  url: "https://example.com/a",
  title: "标题",
  description: "描述",
  notes: "",
  author: "作者",
  previewImage: "https://example.com/a.png",
  tagsText: "Python，中国 中文, python",
  unread: true,
  shared: true,
};

describe("mergeTagNames / removeTagNames", () => {
  it("合并时大小写不敏感去重，并保留用户已有顺序", () => {
    expect(mergeTagNames("Python 中国", ["python", "AI"])).toBe("Python 中国 AI");
  });

  it("移除时同样大小写不敏感", () => {
    expect(removeTagNames("a B c", ["b"])).toBe("a c");
  });

  it("空串不会产生前导空格", () => {
    expect(mergeTagNames("", ["x"])).toBe("x");
  });
});

describe("applyAutoTags（与网页端 form 同语义）", () => {
  it("上一次由规则带进来、这次没命中的标签会被移除，用户手输的保留", () => {
    const result = applyAutoTags("软件 AI 手输", ["软件", "AI"], ["软件"], []);
    expect(result.text).toBe("软件 手输");
    expect(result.applied).toEqual(["软件"]);
  });

  it("本次新命中的并入", () => {
    const result = applyAutoTags("手输", ["软件"], ["软件", "设计"], []);
    expect(result.text).toBe("手输 软件 设计");
  });

  it("用户手动取消过的标签不会被同一次刷新加回来", () => {
    const result = applyAutoTags("", ["软件"], ["软件", "设计"], ["设计"]);
    expect(result.text).toBe("软件");
    expect(result.applied).toEqual(["软件"]);
  });
});

describe("previewDraft", () => {
  it("优先使用服务端已下载的只读预览图", () => {
    expect(previewDraft("https://example.com/a.png", "http://server/preview.png")).toEqual({
      previewImage: "http://server/preview.png",
      previewImageReadOnly: true,
    });
  });

  it("没有服务端下载图时使用可回写的远程预览图", () => {
    expect(previewDraft("https://example.com/a.png", "")).toEqual({
      previewImage: "https://example.com/a.png",
      previewImageReadOnly: false,
    });
  });

  it("只有服务端下载图时也展示为只读", () => {
    expect(previewDraft("", "http://server/preview.png")).toEqual({
      previewImage: "http://server/preview.png",
      previewImageReadOnly: true,
    });
  });

  it("两处都没有时不显示", () => {
    expect(previewDraft(undefined, null)).toEqual({
      previewImage: "",
      previewImageReadOnly: false,
    });
  });
});

describe("buildPayload", () => {
  it("实例不支持时不下发 author / preview 字段", () => {
    const payload = buildPayload(draft, baseCapabilities, { clientMetadata: true });
    expect(payload.bookmark).not.toHaveProperty("author");
    expect(payload.bookmark).not.toHaveProperty("preview_image_remote_url");
    expect(payload.bookmark.shared).toBe(false);
  });

  it("支持时下发，并且标签按内核规则切分", () => {
    const capabilities: Capabilities = {
      ...baseCapabilities,
      author: true,
      previewImageRemoteUrl: true,
      shareEnabled: true,
    };
    const payload = buildPayload(draft, capabilities, { clientMetadata: true });

    expect(payload.bookmark.author).toBe("作者");
    expect(payload.bookmark.preview_image_remote_url).toBe("https://example.com/a.png");
    expect(payload.bookmark.tag_names).toEqual(["Python", "中国", "中文"]);
    expect(payload.bookmark.shared).toBe(true);
  });

  it("服务端只读预览图只展示，不当作远程字段回写", () => {
    const capabilities: Capabilities = {
      ...baseCapabilities,
      previewImageRemoteUrl: true,
    };
    const payload = buildPayload(
      {
        ...draft,
        previewImage: "http://localhost:8000/static/previews/abc.png",
        previewImageReadOnly: true,
      },
      capabilities,
      { clientMetadata: true },
    );
    expect(payload.bookmark).not.toHaveProperty("preview_image_remote_url");
  });

  it("预览图为空串或相对路径时不下发，避免 URLField 校验失败", () => {
    const capabilities: Capabilities = {
      ...baseCapabilities,
      previewImageRemoteUrl: true,
    };
    for (const previewImage of ["", "   ", "/static/og.png", "images/a.png"]) {
      const payload = buildPayload({ ...draft, previewImage }, capabilities, {
        clientMetadata: true,
      });
      expect(payload.bookmark).not.toHaveProperty("preview_image_remote_url");
    }
  });

  it("抓取与快照开关由调用方决定，快照默认交给服务端", () => {
    const basic = buildPayload(draft, baseCapabilities, { clientMetadata: true });
    expect(basic.options).toEqual({
      disableScraping: true,
      disableHtmlSnapshot: false,
      disableAutoTags: false,
    });

    // 自己用 SingleFile 抓时才禁用服务端快照
    const singlefile = buildPayload(draft, baseCapabilities, {
      clientMetadata: true,
      disableHtmlSnapshot: true,
    });
    expect(singlefile.options.disableHtmlSnapshot).toBe(true);

    // 实例支持 disable_auto_tags 时，标签按提交值原样落库
    const authoritative = buildPayload(
      draft,
      { ...baseCapabilities, disableAutoTags: true },
      { clientMetadata: false },
    );
    expect(authoritative.options.disableAutoTags).toBe(true);
  });
});

describe("mergePageMetadata", () => {
  const browserMeta = {
    title: "Browser title",
    description: "Browser description",
    author: "Browser author",
    image: "https://browser.example/i.png",
  };
  const serverMeta = {
    title: "Server title",
    description: "Server description",
    author: "Server author",
    preview_image: "https://server.example/i.png",
  };

  it("浏览器优先时页面字段压过服务端字段", () => {
    expect(mergePageMetadata(browserMeta, serverMeta, true)).toEqual({
      title: "Browser title",
      description: "Browser description",
      author: "Browser author",
      previewImage: "https://browser.example/i.png",
    });
  });

  it("服务器优先时服务端字段压过页面字段", () => {
    expect(mergePageMetadata(browserMeta, serverMeta, false)).toEqual({
      title: "Server title",
      description: "Server description",
      author: "Server author",
      previewImage: "https://server.example/i.png",
    });
  });

  it("首选来源缺字段时由另一来源补齐", () => {
    expect(
      mergePageMetadata(
        { title: "Browser title", description: "", author: "", image: "" },
        { title: "Server title", description: "Server description" },
        true,
      ),
    ).toEqual({
      title: "Browser title",
      description: "Server description",
      author: "",
      previewImage: "",
    });
  });

  it("页面抓取失败时完全回落到服务端", () => {
    expect(mergePageMetadata(undefined, serverMeta, true)).toEqual({
      title: "Server title",
      description: "Server description",
      author: "Server author",
      previewImage: "https://server.example/i.png",
    });
  });
});

describe("validateUrl", () => {
  it("只接受 http(s)", () => {
    expect(validateUrl("https://example.com")).toBe(true);
    expect(validateUrl("http://example.com/a?b=1")).toBe(true);
    expect(validateUrl("javascript:alert(1)")).toBe(false);
    expect(validateUrl("example.com")).toBe(false);
    expect(validateUrl("")).toBe(false);
  });
});

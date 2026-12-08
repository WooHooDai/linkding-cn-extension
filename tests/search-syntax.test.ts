import { describe, expect, it } from "vitest";
import type { Capabilities, SearchSyntaxPayload } from "../src/core/types";
import {
  resolveSearchSyntax,
  resolveSearchSyntaxSupport,
  searchSyntaxHint,
} from "../src/core/search-syntax";

describe("search syntax", () => {
  it("没有服务端声明时使用内置字段和存在性清单", () => {
    const syntax = resolveSearchSyntax(null, "zh");
    expect(syntax.fields.map((item) => item.name)).toEqual([
      "title",
      "desc",
      "note",
      "url",
      "domain",
      "author",
      "hl",
      "ann",
    ]);
    expect(syntax.presence.map((item) => item.name)).toContain("preview_image");
    expect(syntax.fields[0].label).toBe("标题");
  });

  it("有服务端声明时完全采信服务端，新名字用服务端文案兜底", () => {
    const payload: SearchSyntaxPayload = {
      fields: [
        { name: "title", label: "Server title" },
        { name: "future", label: "Future field" },
      ],
      keywords: [],
      presence: [{ name: "future", label: "Future presence" }],
    };
    const syntax = resolveSearchSyntax(payload, "zh");

    expect(syntax.fields.map((item) => item.name)).toEqual(["title", "future"]);
    // 已知名字仍用扩展语言，未知名字才用服务端文案
    expect(syntax.fields[0].label).toBe("标题");
    expect(syntax.fields[1].label).toBe("Future field");
    expect(syntax.presence).toEqual([
      { name: "future", label: "Future presence", dimension: null },
    ]);
  });
});

describe("search syntax availability", () => {
  it("未知实例保留全部候选，避免首次探测前误伤", () => {
    expect(resolveSearchSyntaxSupport(null)).toEqual({
      fields: true,
      presence: true,
      bundles: true,
    });
  });

  it("上游 linkding 只保留标签语法；linkding-cn 才开字段和存在性", () => {
    const upstream = {
      metaAvailable: false,
      bundles: false,
    } as Capabilities;
    expect(resolveSearchSyntaxSupport(upstream)).toEqual({
      fields: false,
      presence: false,
      bundles: false,
    });

    const linkdingCn = {
      metaAvailable: true,
      bundles: true,
      searchSyntax: null,
    } as Capabilities;
    expect(resolveSearchSyntaxSupport(linkdingCn)).toEqual({
      fields: true,
      presence: true,
      bundles: true,
    });
  });

  it("帮助文案按能力拼接，不再向所有实例展示 ~ 和 /", () => {
    expect(searchSyntaxHint("zh", { fields: true, presence: true, bundles: true })).toBe(
      "`#` 选择标签；`/` 选择条件；`+`/`-` 选择有/无；`~` 选择智能过滤器",
    );
    expect(searchSyntaxHint("zh", { fields: false, presence: false, bundles: false })).toBe(
      "`#` 选择标签",
    );
    expect(searchSyntaxHint("en", { fields: false, presence: false, bundles: false })).toBe(
      "`#` tags",
    );
  });
});

import { describe, expect, it } from "vitest";
import { narrowQuery } from "../src/core/query";

describe("narrowQuery", () => {
  it("把普通词改写为标题或 URL", () => {
    expect(narrowQuery("foo")).toBe("(title:foo or url:foo)");
  });

  it("多个普通词各自改写（隐式 AND 不变）", () => {
    expect(narrowQuery("foo bar")).toBe("(title:foo or url:foo) (title:bar or url:bar)");
  });

  it("保留标签、显式字段与布尔词", () => {
    expect(narrowQuery("#待读 desc:笔记 foo")).toBe("#待读 desc:笔记 (title:foo or url:foo)");
    expect(narrowQuery("foo or bar")).toBe("(title:foo or url:foo) or (title:bar or url:bar)");
  });

  it("带空格的中文/英文短语加引号", () => {
    expect(narrowQuery('"foo bar"')).toBe('(title:"foo bar" or url:"foo bar")');
  });

  it("空查询与不完整引号原样返回", () => {
    expect(narrowQuery("   ")).toBe("");
    expect(narrowQuery('"foo')).toBe('"foo');
  });
});

describe("narrowQuery presence syntax", () => {
  it("保留 linkding-cn 的 + / - 存在性条件", () => {
    expect(narrowQuery("+tag -favicon")).toBe("+tag -favicon");
    expect(narrowQuery("+PREVIEW_IMAGE")).toBe("+PREVIEW_IMAGE");
  });

  it("未知名字仍按普通词收窄，避免误当语法", () => {
    expect(narrowQuery("-1 +nope a+b")).toBe(
      "(title:-1 or url:-1) (title:+nope or url:+nope) (title:a+b or url:a+b)",
    );
  });

  it("服务端新增的 presence 名字也能原样保留", () => {
    expect(narrowQuery("+future -future", new Set(["future"]))).toBe("+future -future");
    expect(narrowQuery("+tag", new Set(["future"]))).toBe("(title:+tag or url:+tag)");
  });
});

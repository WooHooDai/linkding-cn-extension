import { describe, expect, it } from "vitest";
import {
  DEFAULT_TAG_RULES,
  getCurrentWord,
  parseTagInput,
  scoreTag,
  sortTagsForAutocomplete,
  suggestTags,
} from "../src/core/kernel.js";
import type { Tag } from "../src/core/types.js";

const tags: Tag[] = [
  { name: "docker", bookmark_count: 9 },
  { name: "中国", bookmark_count: 7, pinyin_full: "zhongguo", pinyin_first: "zg" },
  { name: "docker-compose", bookmark_count: 4 },
];

describe("scoreTag", () => {
  it("打分顺序：名称前缀 > 全拼前缀 > 首字母前缀 > 名称子串", () => {
    const tag: Tag = { name: "中国", pinyin_full: "zhongguo", pinyin_first: "zg" };
    expect(scoreTag(tag, "中")).toBe(0);
    expect(scoreTag(tag, "zhong")).toBe(1);
    expect(scoreTag(tag, "zg")).toBe(2);
    expect(scoreTag(tag, "国")).toBe(3);
    expect(scoreTag(tag, "nothing")).toBe(-1);
  });

  it("拼音只做前缀，避免子串噪音", () => {
    const tag: Tag = { name: "中国", pinyin_full: "zhongguo" };
    expect(scoreTag(tag, "guo")).toBe(-1);
  });
});

describe("suggestTags", () => {
  it("按打分分层，同层内保持传入顺序（即频次顺序）", () => {
    const result = suggestTags(tags, "docker");
    expect(result.map((tag) => tag.name)).toEqual(["docker", "docker-compose"]);
  });

  it("候选上限来自规则，弹窗用 compact 上限", () => {
    const many: Tag[] = Array.from({ length: 120 }, (_, index) => ({ name: `tag-${index}` }));
    expect(suggestTags(many, "tag", DEFAULT_TAG_RULES).length).toBe(
      DEFAULT_TAG_RULES.max_suggestions,
    );
    expect(suggestTags(many, "tag", { ...DEFAULT_TAG_RULES, max_suggestions: 3 }).length).toBe(3);
  });

  it("空词不返回候选", () => {
    expect(suggestTags(tags, "")).toEqual([]);
  });
});

describe("sortTagsForAutocomplete", () => {
  it("频次降序，避免每次打开顺序抖动", () => {
    const result = sortTagsForAutocomplete([
      { name: "low", bookmark_count: 1 },
      { name: "high", bookmark_count: 8 },
    ]);
    expect(result.map((tag) => tag.name)).toEqual(["high", "low"]);
  });

  it("不改动入参", () => {
    const input = [...tags];
    sortTagsForAutocomplete(input);
    expect(input).toEqual(tags);
  });
});

describe("取词与切分", () => {
  it("光标前的词，空白与中英文逗号都是分隔符", () => {
    const input = { value: "docker, 中国，fast", selectionStart: "docker, 中国，fast".length };
    expect(getCurrentWord(input)).toBe("fast");
  });

  it("光标在词中间时只取到光标处", () => {
    const text = "doc ker";
    expect(getCurrentWord({ value: text, selectionStart: 3 })).toBe("doc");
  });

  it("切分与后端 parse_tag_string 对齐（含全角逗号、去重保序）", () => {
    expect(parseTagInput("a, b，c  A\n\n")).toEqual(["a", "b", "c"]);
  });
});

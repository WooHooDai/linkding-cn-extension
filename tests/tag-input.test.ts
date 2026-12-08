// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { TagInput } from "../src/ui/tag-input.js";
import { DEFAULT_TAG_RULES } from "../src/core/kernel.js";
import type { Tag } from "../src/core/types.js";

const tags: Tag[] = [
  { name: "中国", bookmark_count: 7, pinyin_full: "zhongguo", pinyin_first: "zg" },
  { name: "中文", bookmark_count: 3, pinyin_full: "zhongwen", pinyin_first: "zw" },
  { name: "docker", bookmark_count: 9 },
];

async function mount(): Promise<TagInput> {
  const element = new TagInput();
  element.tags = tags;
  element.rules = DEFAULT_TAG_RULES;
  element.lang = "zh";
  element.placeholder = "空格或逗号分隔";
  document.body.append(element);
  await element.updateComplete;
  return element;
}

function type(element: TagInput, text: string) {
  const input = element.querySelector("input") as HTMLInputElement;
  input.value = text;
  input.setSelectionRange(text.length, text.length);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function press(element: TagInput, key: string, init: KeyboardEventInit = {}) {
  const input = element.querySelector("input") as HTMLInputElement;
  input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("TagInput", () => {
  it("输入拼音前缀时弹出中文候选", async () => {
    const element = await mount();
    type(element, "zhong");
    await element.updateComplete;

    expect(element.suggestions.map((tag) => tag.name)).toEqual(["中国", "中文"]);
    expect(element.open).toBe(true);
  });

  it("回车补全当前选中的候选，并保留后续输入", async () => {
    const element = await mount();
    type(element, "zhong");

    const input = element.querySelector("input") as HTMLInputElement;
    input.value = "zhong 已有";
    input.setSelectionRange(5, 5);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await element.updateComplete;

    press(element, "Enter");
    await element.updateComplete;

    expect(element.value).toBe("中国 已有");
    expect(element.open).toBe(false);
  });

  it("输入法合成期间回车不抢键（中文输入时不会误补全）", async () => {
    const element = await mount();
    type(element, "zhong");
    const input = element.querySelector("input") as HTMLInputElement;
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));

    press(element, "Enter", { isComposing: true });
    await element.updateComplete;

    expect(element.value).toBe("zhong");
  });

  it("↑↓ 切换选中项且在候选内循环", async () => {
    const element = await mount();
    type(element, "zhong");
    await element.updateComplete;

    press(element, "ArrowDown");
    expect(element.selectedIndex).toBe(1);
    press(element, "ArrowDown");
    expect(element.selectedIndex).toBe(0);
  });

  it("没有候选时不会弹空下拉", async () => {
    const element = await mount();
    type(element, "zzzz");
    await element.updateComplete;
    expect(element.open).toBe(false);
  });

  it("输入变化通过 tag-change 事件冒泡出去", async () => {
    const element = await mount();
    const events: string[] = [];
    element.addEventListener("tag-change", (event) => {
      events.push((event as CustomEvent<{ value: string }>).detail.value);
    });

    type(element, "a");
    expect(events).toEqual(["a"]);
  });
});

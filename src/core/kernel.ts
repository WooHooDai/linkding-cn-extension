/**
 * 标签内核的扩展侧入口。
 *
 * 注意：vendor/tag-kernel.js 由 `npm run sync:kernel` 从主项目同步，
 * 不要在扩展仓库里手改（check-kernel 会比对哈希）。所有标签匹配、排序、
 * 切分、取词规则都从这份内核来，扩展代码里不允许再出现 CJK 偏好、
 * 拼音匹配顺序、候选上限这类常量。
 */
import * as rawKernel from "../../vendor/tag-kernel.js";
import type { Tag, TagRules } from "./types.js";

interface KernelShape {
  TAG_KERNEL_VERSION: string;
  DEFAULT_TAG_RULES: TagRules;
  scoreTag(tag: Tag, search: string): number;
  sortTagsForAutocomplete(tags: Tag[], rules?: TagRules): Tag[];
  suggestTags(tags: Tag[], word: string, rules?: TagRules): Tag[];
  getCurrentWordBounds(input: { value: string; selectionStart: number | null }): {
    start: number;
    end: number;
  };
  getCurrentWord(input: { value: string; selectionStart: number | null }): string;
  parseTagInput(text: string | null | undefined): string[];
}

export const kernel = rawKernel as unknown as KernelShape;

export const TAG_KERNEL_VERSION: string = kernel.TAG_KERNEL_VERSION;
export const DEFAULT_TAG_RULES: TagRules = kernel.DEFAULT_TAG_RULES;

export const scoreTag = kernel.scoreTag;
export const sortTagsForAutocomplete = kernel.sortTagsForAutocomplete;
export const suggestTags = kernel.suggestTags;
export const getCurrentWord = kernel.getCurrentWord;
export const getCurrentWordBounds = kernel.getCurrentWordBounds;
export const parseTagInput = kernel.parseTagInput;

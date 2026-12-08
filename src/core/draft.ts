import type { SaveOptions } from "./api.js";
import { parseTagInput } from "./kernel.js";
import type { Capabilities, PageMetadata, WebsiteMetadata } from "./types.js";

export interface Draft {
  url: string;
  title: string;
  description: string;
  notes: string;
  author: string;
  previewImage: string;
  /** previewImage 是服务端生成的只读图，不能作为远程字段回写 */
  previewImageReadOnly?: boolean;
  tagsText: string;
  unread: boolean;
  shared: boolean;
}

/**
 * 已有书签的预览图来源：优先服务端已经下载好的本地图，它更稳定，也不会受原站
 * 防盗链/过期影响；没有本地图时再退回可回写的远程 URL。
 * 本地图只用于展示，buildPayload 不会把它提交回去。
 */
export function previewDraft(
  remote: string | null | undefined,
  downloaded: string | null | undefined,
): Pick<Draft, "previewImage" | "previewImageReadOnly"> {
  const downloadedUrl = downloaded?.trim() ?? "";
  if (downloadedUrl) {
    return { previewImage: downloadedUrl, previewImageReadOnly: true };
  }
  const remoteUrl = remote?.trim() ?? "";
  if (remoteUrl) return { previewImage: remoteUrl, previewImageReadOnly: false };
  return { previewImage: "", previewImageReadOnly: false };
}

/** 大小写不敏感去重，保留首次出现的写法与顺序 */
export function uniqueTags(names: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const name of names) {
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(name);
  }
  return result;
}

/**
 * 自动标签区里显示什么、默认带上什么：
 *   - chips：快捷标签 + 规则标签（快捷标签排前面）
 *   - applied：规则标签总是带上；快捷标签只在「自动添加快捷标签」打开时带上
 */
export function resolveAutoTags(
  quickTags: string[],
  ruleTags: string[],
  quickAuto: boolean,
): { chips: string[]; applied: string[] } {
  return {
    chips: uniqueTags([...quickTags, ...ruleTags]),
    applied: uniqueTags([...(quickAuto ? quickTags : []), ...ruleTags]),
  };
}

export interface AutoTagState {
  text: string;
  applied: string[];
}

/** 把一组标签名并进输入框（大小写不敏感去重，保持用户已有顺序）。 */
export function mergeTagNames(text: string, names: string[]): string {
  const current = parseTagInput(text);
  const seen = new Set(current.map((name) => name.toLowerCase()));
  const additions: string[] = [];
  for (const name of names) {
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    additions.push(name);
  }
  return [...current, ...additions].join(" ");
}

/** 从输入框里移除指定标签（大小写不敏感）。 */
export function removeTagNames(text: string, names: string[]): string {
  const targets = new Set(names.map((name) => name.toLowerCase()));
  return parseTagInput(text)
    .filter((name) => !targets.has(name.toLowerCase()))
    .join(" ");
}

/**
 * 按新的规则标签集合刷新输入框：
 *   - 上一次由规则带进来的、这次不再命中的标签移除（不碰用户手输的）
 *   - 本次新命中的并入
 * 这正是网页端 form.html 的 applyAutoTags 语义，扩展没理由给出不同结果。
 */
export function applyAutoTags(
  text: string,
  previousApplied: string[],
  nextAutoTags: string[],
  manuallyRemoved: string[] = [],
): AutoTagState {
  const nextKeys = new Set(nextAutoTags.map((name) => name.toLowerCase()));
  const removedKeys = new Set(manuallyRemoved.map((name) => name.toLowerCase()));

  const stale = previousApplied.filter((name) => !nextKeys.has(name.toLowerCase()));
  const kept = stale.length ? removeTagNames(text, stale) : text;

  const addable = nextAutoTags.filter((name) => !removedKeys.has(name.toLowerCase()));
  return {
    text: mergeTagNames(kept, addable),
    applied: nextAutoTags.filter((name) => !removedKeys.has(name.toLowerCase())),
  };
}

export interface Payload {
  bookmark: Record<string, unknown>;
  options: Required<SaveOptions>;
}

/**
 * 组装保存请求。
 * 只带实例真的支持的字段：多余字段虽会被 DRF 静默忽略，但「看起来支持了」
 * 会让 UI 骗人。
 */
export function buildPayload(
  draft: Draft,
  capabilities: Capabilities,
  options: {
    clientMetadata: boolean;
    /** 自己抓快照（SingleFile）时让服务端别抓；失败后由后台请求服务端补建 */
    disableHtmlSnapshot?: boolean;
  },
): Payload {
  const bookmark: Record<string, unknown> = {
    url: draft.url,
    title: draft.title,
    description: draft.description,
    notes: draft.notes,
    unread: draft.unread,
    shared: capabilities.shareEnabled ? draft.shared : false,
    tag_names: parseTagInput(draft.tagsText),
  };

  if (capabilities.author) {
    bookmark.author = draft.author;
  }
  // 预览图是 URLField，空串和相对路径都会被服务端 400 掉；拿不到就不用发。
  const previewImage = draft.previewImage.trim();
  if (
    capabilities.previewImageRemoteUrl &&
    !draft.previewImageReadOnly &&
    /^https?:\/\/[^\s]+$/i.test(previewImage)
  ) {
    bookmark.preview_image_remote_url = previewImage;
  }

  return {
    bookmark,
    options: {
      // 客户端已经拿到完整元数据时让服务端跳过抓取，避免二次抓取把作者/预览图覆盖成空
      disableScraping: options.clientMetadata,
      disableHtmlSnapshot: Boolean(options.disableHtmlSnapshot),
      disableAutoTags: capabilities.disableAutoTags,
    },
  };
}

export interface MergedPageMetadata {
  title: string;
  description: string;
  author: string;
  previewImage: string;
}

/**
 * 按「元数据来源」设置合并浏览器抓取和服务端返回的字段。
 * 选择来源优先，另一来源只补空；选择 browser 时不会因为服务端也有值就改用服务端。
 */
export function mergePageMetadata(
  pageMeta: PageMetadata | null | undefined,
  serverMeta: WebsiteMetadata | null | undefined,
  preferBrowser: boolean,
): MergedPageMetadata {
  const pick = (browserValue?: string | null, serverValue?: string | null) =>
    preferBrowser ? browserValue || serverValue || "" : serverValue || browserValue || "";
  return {
    title: pick(pageMeta?.title, serverMeta?.title),
    description: pick(pageMeta?.description, serverMeta?.description),
    author: pick(pageMeta?.author, serverMeta?.author),
    previewImage: pick(pageMeta?.image, serverMeta?.preview_image),
  };
}

/** 表单校验：只有合法 http(s) 地址允许保存。 */
export function validateUrl(url: string): boolean {
  if (!url) return false;
  return /^http(s)?:\/\/[^\s]+/.test(url.trim());
}

/**
 * 页面上是否已经拿全「能替代服务端抓取」的字段。
 * 只要求标题 / 描述 / 作者：预览图多数页面没有 og:image，
 * 拿它当门槛会让绝大多数页面都退回抓取，等于没优化。
 */
export function hasCompletePageMetadata(
  meta: { title?: string; description?: string; author?: string } | null | undefined,
): boolean {
  if (!meta) return false;
  return Boolean(meta.title?.trim() && meta.description?.trim() && meta.author?.trim());
}

import { DEFAULT_ENDPOINTS, LinkdingApi } from "./api.js";
import { instanceFingerprint, type Instance } from "./config.js";
import { DEFAULT_TAG_RULES } from "./kernel.js";
import { storageGet, storageSet } from "./storage.js";
import type {
  Bookmark,
  Capabilities,
  ExtensionMeta,
  SearchSyntaxField,
  SearchSyntaxKeyword,
  SearchSyntaxPayload,
  SearchSyntaxPresence,
  Tag,
  TagRules,
} from "./types.js";

const CACHE_KEY = "ldcn.capabilities";
const CACHE_TTL = 30 * 60 * 1000;
const CACHE_LIMIT = 8;

interface CachedCapabilities {
  at: number;
  capabilities: Capabilities;
}

type CacheBucket = Record<string, CachedCapabilities>;

async function readBucket(): Promise<CacheBucket> {
  const bucket = await storageGet<CacheBucket>(CACHE_KEY);
  return bucket && typeof bucket === "object" ? bucket : {};
}

/** 只读缓存，不发请求：用于在构造 API 时带上服务端声明的端点 */
export async function cachedCapabilities(instance: Instance): Promise<Capabilities | null> {
  const fingerprint = instanceFingerprint(instance);
  const entry = (await readBucket())[fingerprint];
  if (!entry || Date.now() - entry.at >= CACHE_TTL) return null;
  return entry.capabilities;
}

/** 构造请求客户端：有缓存就带上端点和能力，没有就用默认路径 */
export async function apiFor(instance: Instance): Promise<LinkdingApi> {
  const capabilities = await cachedCapabilities(instance);
  return new LinkdingApi(instance, capabilities?.endpoints, capabilities?.searchSyntax);
}

/**
 * 探测顺序：
 *   1. 有 /api/extension-meta/ → 采信服务端声明
 *   2. 没有 → 拉样本做字段嗅探
 */
export async function probeCapabilities(
  api: LinkdingApi,
  instance: Instance,
  options: { force?: boolean } = {},
): Promise<Capabilities> {
  const fingerprint = instanceFingerprint(instance);
  if (!options.force) {
    const cached = (await readBucket())[fingerprint];
    if (cached && Date.now() - cached.at < CACHE_TTL) {
      return cached.capabilities;
    }
  }

  const meta = await api.meta();
  const capabilities = meta ? fromMeta(meta) : await sniffUpstream(api);

  const bucket = await readBucket();
  bucket[fingerprint] = { at: Date.now(), capabilities };
  const pruned = Object.fromEntries(
    Object.entries(bucket)
      .sort((left, right) => right[1].at - left[1].at)
      .slice(0, CACHE_LIMIT),
  );
  await storageSet(CACHE_KEY, pruned);

  return capabilities;
}

function normalizeRules(rules?: Partial<TagRules> | null): TagRules {
  return { ...DEFAULT_TAG_RULES, ...(rules ?? {}) };
}

function normalizeSearchSyntax(value: unknown): SearchSyntaxPayload | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const strings = (item: unknown): item is Record<string, unknown> =>
    Boolean(item && typeof item === "object");

  const nameOf = (item: Record<string, unknown>): string =>
    typeof item.name === "string" ? item.name : "";
  const labelOf = (item: Record<string, unknown>): string =>
    typeof item.label === "string" && item.label ? item.label : nameOf(item);

  const fields: SearchSyntaxField[] = (Array.isArray(raw.fields) ? raw.fields : [])
    .filter(strings)
    .map((item) => ({
      name: nameOf(item),
      label: labelOf(item),
      value_source: typeof item.value_source === "string" ? item.value_source : null,
    }))
    .filter((item) => Boolean(item.name));

  const keywords: SearchSyntaxKeyword[] = (Array.isArray(raw.keywords) ? raw.keywords : [])
    .filter(strings)
    .map((item) => ({
      name: nameOf(item),
      label: labelOf(item),
    }))
    .filter((item) => Boolean(item.name));

  const presence: SearchSyntaxPresence[] = (Array.isArray(raw.presence) ? raw.presence : [])
    .filter(strings)
    .map((item) => ({
      name: nameOf(item),
      label: labelOf(item),
      dimension: typeof item.dimension === "string" ? item.dimension : null,
    }))
    .filter((item) => Boolean(item.name));

  // 保留「服务端明确下发了 search_syntax，但某一类为空」这个信息：
  // 调用方据此隐藏对应候选；只有字段缺失才返回 null，交给内置兜底。
  return { fields, keywords, presence };
}

function fromMeta(meta: ExtensionMeta): Capabilities {
  const caps = meta.capabilities ?? {};
  return {
    metaAvailable: true,
    pinyinTags: Boolean(caps.pinyin_tags),
    autoTagsInCheck: caps.auto_tags_in_check !== false,
    autoTagsEndpoint: Boolean(caps.auto_tags_endpoint),
    disableAutoTags: Boolean(caps.disable_auto_tags),
    author: Boolean(caps.author),
    previewImageRemoteUrl: Boolean(caps.preview_image_remote_url),
    trash: Boolean(caps.trash || caps.restore),
    archive: Boolean(caps.archive),
    bundles: Boolean(caps.bundles),
    shareEnabled: Boolean(meta.features?.enable_sharing || meta.features?.enable_public_sharing),
    snapshotsEnabled: meta.features?.enable_automatic_html_snapshots !== false,
    rulesVersion: meta.rules_version ?? 0,
    tagRules: normalizeRules(meta.tag_rules),
    endpoints: { ...DEFAULT_ENDPOINTS, ...(meta.endpoints ?? {}) },
    searchSyntax: normalizeSearchSyntax(meta.search_syntax),
  };
}

/** 无 extension-meta 实例的保守能力矩阵：只声明确定存在的部分。 */
function legacyCapabilities(): Capabilities {
  return {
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
    snapshotsEnabled: true,
    rulesVersion: 0,
    tagRules: normalizeRules(),
    endpoints: { ...DEFAULT_ENDPOINTS },
  };
}

async function sniffUpstream(api: LinkdingApi): Promise<Capabilities> {
  const capabilities = legacyCapabilities();

  const [tags, bookmarks, profile] = await Promise.all([
    api.tags(2).catch(() => [] as Tag[]),
    api.search("", 1).catch(() => [] as Bookmark[]),
    api.profile().catch(() => null),
  ]);

  const tagSample = tags[0];
  capabilities.pinyinTags = Boolean(tagSample && "pinyin_full" in tagSample);

  // 没有样本书签时按「支持」处理：多余字段会被服务端忽略，
  // 真不认时保存返回 400，调用方会去掉这两个字段重试一次
  const bookmarkSample = bookmarks[0];
  capabilities.author = bookmarkSample ? "author" in bookmarkSample : true;
  capabilities.previewImageRemoteUrl = bookmarkSample
    ? "preview_image_remote_url" in bookmarkSample
    : true;

  capabilities.shareEnabled = Boolean(profile?.enable_sharing);

  return capabilities;
}

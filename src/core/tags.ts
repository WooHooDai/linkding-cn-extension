import type { LinkdingApi } from "./api.js";
import type { Instance } from "./config.js";
import { instanceFingerprint } from "./config.js";
import { sortTagsForAutocomplete } from "./kernel.js";
import { storageGet, storageSet } from "./storage.js";
import type { Capabilities, Tag } from "./types.js";

const TAGS_CACHE_KEY = "ldcn.tags";
const TAGS_TTL = 10 * 60 * 1000;
const TAGS_CACHE_LIMIT = 8;

interface TagsCache {
  rulesVersion: number;
  at: number;
  tags: Tag[];
}

type TagsBucket = Record<string, TagsCache>;

async function readBucket(): Promise<TagsBucket> {
  const bucket = await storageGet<TagsBucket>(TAGS_CACHE_KEY);
  return bucket && typeof bucket === "object" ? bucket : {};
}

/**
 * 拉全量标签并交给内核排序。
 * 缓存带 rules_version：实例改了规则参数，缓存自动失效，
 * 展示顺序跟着服务端走，而不是等下次发版。
 */
export async function loadTags(
  api: LinkdingApi,
  instance: Instance,
  capabilities: Capabilities,
  options: { force?: boolean } = {},
): Promise<Tag[]> {
  const fingerprint = instanceFingerprint(instance);
  if (!options.force) {
    const cached = (await readBucket())[fingerprint];
    if (
      cached &&
      cached.rulesVersion === capabilities.rulesVersion &&
      Date.now() - cached.at < TAGS_TTL
    ) {
      return cached.tags;
    }
  }

  const tags = sortTagsForAutocomplete(await api.tags(5000), capabilities.tagRules);
  const bucket = await readBucket();
  bucket[fingerprint] = {
    rulesVersion: capabilities.rulesVersion,
    at: Date.now(),
    tags,
  };
  const pruned = Object.fromEntries(
    Object.entries(bucket)
      .sort((left, right) => right[1].at - left[1].at)
      .slice(0, TAGS_CACHE_LIMIT),
  );
  await storageSet(TAGS_CACHE_KEY, pruned);
  return tags;
}

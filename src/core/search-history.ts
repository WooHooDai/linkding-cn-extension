import { t, type Lang } from "../i18n/index.js";
import { DEFAULT_SEARCH_FIELDS, type ResolvedSearchField } from "./search-syntax.js";
import { storageGet, storageRemove, storageSet, storageSetMany } from "./storage.js";

/** 内置兜底字段；服务端下发 search_syntax 时以服务端清单为准 */
const SEARCH_FIELDS = DEFAULT_SEARCH_FIELDS;

/** 旧版按时间戳记录的键，只用于一次性迁移到 FIELD_RECENT_KEY */
const LEGACY_FIELD_USAGE_KEY = "ldcn.field-usage";
/** 最近用过的条件字段：数组顺序即「最近使用」顺序，最新的在前 */
const FIELD_RECENT_KEY = "ldcn.field-recent";
const FIELD_RECENT_LIMIT = 8;
/** 隐藏浮层里的帮助信息（placeholder、空态引导、拖拽提示等） */
const HELP_HIDDEN_KEY = "ldcn.help-hidden";

const RECENT_OPENED_KEY = "ldcn.recent-opened";
const RECENT_OPENED_LIMIT = 20;

const RECENT_SEARCH_KEY = "ldcn.recent-searches";
const RECENT_SEARCH_LIMIT = 8;
/** 常用搜索：用户从「最近搜索」里星标过来的，顺序是手动拖出来的，不参与任何自动排序 */
const PINNED_SEARCH_KEY = "ldcn.pinned-searches";
const PINNED_SEARCH_LIMIT = 100;

export interface RecentOpened {
  url: string;
  title: string;
  tags: string;
  instanceId: string;
  at: number;
}

const FIELD_NAMES = new Set<string>(SEARCH_FIELDS.map((item) => item.name));

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

export async function readHelpHidden(): Promise<boolean> {
  return (await storageGet<boolean>(HELP_HIDDEN_KEY)) === true;
}

export async function writeHelpHidden(hidden: boolean): Promise<void> {
  await storageSet(HELP_HIDDEN_KEY, hidden);
}

export async function readFieldRecent(
  knownFields: ReadonlySet<string> = FIELD_NAMES,
): Promise<string[]> {
  const list = await storageGet<unknown>(FIELD_RECENT_KEY);
  if (Array.isArray(list)) {
    return stringList(list).filter((item) => knownFields.has(item));
  }

  // 迁移：老版本存的是 { field: 时间戳 }，按时间倒序转成数组，顺手删掉旧键
  const legacy = await storageGet<Record<string, unknown>>(LEGACY_FIELD_USAGE_KEY);
  if (legacy && typeof legacy === "object") {
    const migrated = Object.entries(legacy)
      .filter(([field]) => knownFields.has(field))
      .sort((left, right) => Number(right[1] ?? 0) - Number(left[1] ?? 0))
      .map(([field]) => field)
      .slice(0, FIELD_RECENT_LIMIT);
    await storageSet(FIELD_RECENT_KEY, migrated);
    await storageRemove(LEGACY_FIELD_USAGE_KEY);
    return migrated;
  }

  return [];
}

export async function recordFieldRecent(
  fields: string[],
  knownFields: ReadonlySet<string> = FIELD_NAMES,
): Promise<void> {
  const known = fields.filter((field) => knownFields.has(field));
  if (!known.length) return;

  const list = await readFieldRecent(knownFields);
  // 同一次查询里出现多个字段时，后写的算更新
  const ordered: string[] = [];
  for (const field of known) {
    const index = ordered.indexOf(field);
    if (index >= 0) ordered.splice(index, 1);
    ordered.push(field);
  }
  const next = [...ordered.reverse(), ...list.filter((field) => !ordered.includes(field))].slice(
    0,
    FIELD_RECENT_LIMIT,
  );
  await storageSet(FIELD_RECENT_KEY, next);
}

/** 最近用过的字段排前面（最新在前），没用过的按默认顺序跟在后面 */
export function orderSearchFields(
  recent: string[],
  lang: Lang,
  fields?: readonly ResolvedSearchField[],
): Array<{ field: string; label: string }> {
  const specs: readonly ResolvedSearchField[] = fields?.length
    ? fields
    : SEARCH_FIELDS.map((item) => ({
        name: item.name,
        label: t(item.labelKey, lang),
      }));
  const names = new Set(specs.map((item) => item.name));
  const labels = new Map(specs.map((item) => [item.name, item.label]));
  const ordered: string[] = [];
  for (const field of recent) {
    if (names.has(field) && !ordered.includes(field)) ordered.push(field);
  }
  for (const field of specs) {
    if (!ordered.includes(field.name)) ordered.push(field.name);
  }
  return ordered.map((field) => ({
    field,
    label: labels.get(field) ?? field,
  }));
}

function scopedKey(base: string, instanceId?: string): string {
  return instanceId ? `${base}:${instanceId}` : base;
}

export async function readRecentSearches(instanceId?: string): Promise<string[]> {
  return stringList(await storageGet<unknown>(scopedKey(RECENT_SEARCH_KEY, instanceId)));
}

export async function readPinnedSearches(instanceId?: string): Promise<string[]> {
  return stringList(await storageGet<unknown>(scopedKey(PINNED_SEARCH_KEY, instanceId)));
}

/**
 * 最近搜索的存储写法：带过滤器时把 id 写在前面 `~<id>`，后面跟关键词。
 * 名字会变，所以只存 id；展示时再换成过滤器的完整路径。
 */
function encodeRecentSearch(query: string, bundleId: number): string {
  const value = query.trim();
  if (!bundleId) return value;
  return `~${bundleId}${value ? ` ${value}` : ""}`;
}

export async function recordSearch(
  query: string,
  bundleId = 0,
  instanceId?: string,
): Promise<void> {
  const value = encodeRecentSearch(query, bundleId);
  if (!value) return;
  const pinned = await readPinnedSearches(instanceId);
  // 已在常用里：什么都不做。常用是手动排的顺序，不能因为搜了一次就被挪走。
  if (pinned.includes(value)) return;
  const list = await readRecentSearches(instanceId);
  const next = [value, ...list.filter((item) => item !== value)].slice(0, RECENT_SEARCH_LIMIT);
  await storageSet(scopedKey(RECENT_SEARCH_KEY, instanceId), next);
}

/** 星标：从「最近搜索」挪到「常用搜索」的末尾（顺序由用户自己拖） */
export async function pinSearch(raw: string, instanceId?: string): Promise<void> {
  const value = raw.trim();
  if (!value) return;
  const [pinned, recent] = await Promise.all([
    readPinnedSearches(instanceId),
    readRecentSearches(instanceId),
  ]);
  const next = [...pinned.filter((item) => item !== value), value];
  // 满了就挤掉最早的那条，新加的一定留在末尾
  while (next.length > PINNED_SEARCH_LIMIT) next.shift();
  await storageSetMany({
    [scopedKey(PINNED_SEARCH_KEY, instanceId)]: next,
    [scopedKey(RECENT_SEARCH_KEY, instanceId)]: recent.filter((item) => item !== value),
  });
}

/** 取消星标：从「常用搜索」放回「最近搜索」开头 */
export async function unpinSearch(raw: string, instanceId?: string): Promise<void> {
  const value = raw.trim();
  if (!value) return;
  const [pinned, recent] = await Promise.all([
    readPinnedSearches(instanceId),
    readRecentSearches(instanceId),
  ]);
  await storageSetMany({
    [scopedKey(PINNED_SEARCH_KEY, instanceId)]: pinned.filter((item) => item !== value),
    [scopedKey(RECENT_SEARCH_KEY, instanceId)]: [
      value,
      ...recent.filter((item) => item !== value),
    ].slice(0, RECENT_SEARCH_LIMIT),
  });
}

/**
 * 拖动排序后的落盘：以浮层给的顺序为准，但只保留仍然存在的条目，
 * 并以原列表顺序把浮层期间新增的条目补到末尾（多标签页同时操作时不会丢）。
 */
export async function reorderPinnedSearches(order: string[], instanceId?: string): Promise<void> {
  const pinned = await readPinnedSearches(instanceId);
  const known = new Set(pinned);
  const seen = new Set<string>();
  const next: string[] = [];
  for (const raw of order) {
    const value = String(raw).trim();
    if (!value || seen.has(value) || !known.has(value)) continue;
    seen.add(value);
    next.push(value);
  }
  for (const value of pinned) {
    if (!seen.has(value)) next.push(value);
  }
  await storageSet(scopedKey(PINNED_SEARCH_KEY, instanceId), next.slice(0, PINNED_SEARCH_LIMIT));
}

/** 彻底删掉一条历史：两个列表都清，避免同一条在别处又冒出来 */
export async function removeSearch(raw: string, instanceId?: string): Promise<void> {
  const value = raw.trim();
  if (!value) return;
  const [pinned, recent] = await Promise.all([
    readPinnedSearches(instanceId),
    readRecentSearches(instanceId),
  ]);
  await storageSetMany({
    [scopedKey(PINNED_SEARCH_KEY, instanceId)]: pinned.filter((item) => item !== value),
    [scopedKey(RECENT_SEARCH_KEY, instanceId)]: recent.filter((item) => item !== value),
  });
}

export async function clearSearches(instanceId?: string): Promise<void> {
  await storageSet(scopedKey(RECENT_SEARCH_KEY, instanceId), []);
}

export async function readRecentOpened(): Promise<RecentOpened[]> {
  const list = await storageGet<unknown>(RECENT_OPENED_KEY);
  return Array.isArray(list) ? (list as RecentOpened[]) : [];
}

export async function recordOpened(entry: RecentOpened): Promise<void> {
  if (!entry?.url) return;
  const list = await readRecentOpened();
  const next = [entry, ...list.filter((item) => item.url !== entry.url)].slice(
    0,
    RECENT_OPENED_LIMIT,
  );
  await storageSet(RECENT_OPENED_KEY, next);
}

export async function removeOpened(url: string): Promise<void> {
  const list = await readRecentOpened();
  await storageSet(
    RECENT_OPENED_KEY,
    list.filter((item) => item.url !== url),
  );
}

export async function clearOpened(): Promise<void> {
  await storageSet(RECENT_OPENED_KEY, []);
}

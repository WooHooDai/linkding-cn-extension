import type { Capabilities, SearchSyntaxPayload } from "./types.js";
import { t, type Lang, type TranslationKey } from "../i18n/index.js";

/**
 * 搜索语法的扩展侧兜底与本地化。
 *
 * 首选来源是 `/api/extension-meta/` 下发的 `search_syntax`。有该端点但未下发
 * `search_syntax` 时回落到内置清单；没有该端点的实例不会展示这些高级语法。
 * 这样 `/`、`+`/`-` 和新维度不会在扩展里各维护一份。
 */
export const DEFAULT_SEARCH_FIELDS = [
  { name: "title", labelKey: "search.field.title" },
  { name: "desc", labelKey: "search.field.desc" },
  { name: "note", labelKey: "search.field.note" },
  { name: "url", labelKey: "search.field.url" },
  { name: "domain", labelKey: "search.field.domain" },
  { name: "author", labelKey: "search.field.author" },
  { name: "hl", labelKey: "search.field.hl" },
  { name: "ann", labelKey: "search.field.ann" },
] as const satisfies ReadonlyArray<{ name: string; labelKey: TranslationKey }>;

export const PRESENCE_FIELDS = [
  { name: "tag", labelKey: "search.presence.tag" },
  { name: "hl", labelKey: "search.presence.hl" },
  { name: "ann", labelKey: "search.presence.ann" },
  { name: "snapshot", labelKey: "search.presence.snapshot" },
  { name: "favicon", labelKey: "search.presence.favicon" },
  { name: "preview_image", labelKey: "search.presence.preview_image" },
  { name: "title", labelKey: "search.presence.title" },
  { name: "desc", labelKey: "search.presence.desc" },
  { name: "author", labelKey: "search.presence.author" },
  { name: "note", labelKey: "search.presence.note" },
] as const satisfies ReadonlyArray<{ name: string; labelKey: TranslationKey }>;

export const PRESENCE_NAMES = new Set<string>(PRESENCE_FIELDS.map((item) => item.name));
export const DEFAULT_FIELD_NAMES = new Set<string>(DEFAULT_SEARCH_FIELDS.map((item) => item.name));

export interface ResolvedSearchField {
  name: string;
  label: string;
  valueSource?: string | null;
}

export interface ResolvedSearchPresence {
  name: string;
  label: string;
  dimension?: string | null;
}

export interface ResolvedSearchSyntax {
  fields: ResolvedSearchField[];
  presence: ResolvedSearchPresence[];
  keywords: Array<{ name: string; label: string }>;
}

const FIELD_LABEL_KEYS = new Map<string, TranslationKey>(
  DEFAULT_SEARCH_FIELDS.map((item) => [item.name, item.labelKey]),
);
const PRESENCE_LABEL_KEYS = new Map<string, TranslationKey>(
  PRESENCE_FIELDS.map((item) => [item.name, item.labelKey]),
);

function fieldLabel(name: string, remoteLabel: string | undefined, lang: Lang): string {
  const key = FIELD_LABEL_KEYS.get(name);
  return key ? t(key, lang) : remoteLabel || name;
}

function presenceLabel(name: string, remoteLabel: string | undefined, lang: Lang): string {
  const key = PRESENCE_LABEL_KEYS.get(name);
  return key ? t(key, lang) : remoteLabel || name;
}

/**
 * 服务端有 `search_syntax` 就完全采信服务端；没有时
 * 才用内置清单。已知名字的展示文案仍走扩展的 i18n，未知名字用服务端文案，
 * 避免扩展语言和实例语言不一致时把常见项翻错。
 */
export function resolveSearchSyntax(
  source: SearchSyntaxPayload | null | undefined,
  lang: Lang,
): ResolvedSearchSyntax {
  const remoteFields = source?.fields ?? [];
  const fields =
    remoteFields.length > 0
      ? remoteFields.map((item) => ({
          name: item.name,
          label: fieldLabel(item.name, item.label, lang),
          valueSource: item.value_source ?? null,
        }))
      : DEFAULT_SEARCH_FIELDS.map((item) => ({
          name: item.name,
          label: t(item.labelKey, lang),
          valueSource: null,
        }));

  const remotePresence = source?.presence ?? [];
  const presence =
    remotePresence.length > 0
      ? remotePresence.map((item) => ({
          name: item.name,
          label: presenceLabel(item.name, item.label, lang),
          dimension: item.dimension ?? null,
        }))
      : PRESENCE_FIELDS.map((item) => ({
          name: item.name,
          label: t(item.labelKey, lang),
          dimension: null,
        }));

  return {
    fields,
    presence,
    keywords: (source?.keywords ?? []).map((item) => ({
      name: item.name,
      label: item.label || item.name,
    })),
  };
}

/** `+tag` / `-favicon` 是存在性条件；`-1`、`+nope` 仍是普通词 */
export function isPresenceToken(
  token: string,
  names: ReadonlySet<string> = PRESENCE_NAMES,
): boolean {
  if (token.length < 2 || (token[0] !== "+" && token[0] !== "-")) return false;
  return names.has(token.slice(1).toLowerCase());
}

/** 当前实例是否真的支持某类高级搜索语法；未知时按支持处理，避免首次探测前误伤。 */
export interface SearchSyntaxSupport {
  fields: boolean;
  presence: boolean;
  bundles: boolean;
}

export function resolveSearchSyntaxSupport(
  capabilities: Capabilities | null | undefined,
): SearchSyntaxSupport {
  if (!capabilities) return { fields: true, presence: true, bundles: true };

  const server = capabilities.searchSyntax;
  // 只有声明了 extension-meta 的实例才可能解析字段和 presence；
  // 新版服务端若明确下发了空列表，也按不支持处理。
  const fields = capabilities.metaAvailable && (!server || server.fields.length > 0);
  const presence = capabilities.metaAvailable && (!server || server.presence.length > 0);
  return { fields, presence, bundles: capabilities.bundles };
}

/** 空态帮助里的语法提示，只列出当前实例真正会生效的部分。 */
export function searchSyntaxHint(lang: Lang, support: SearchSyntaxSupport): string {
  const parts = [t("search.syntaxHintTag", lang)];
  if (support.fields) parts.push(t("search.syntaxHintField", lang));
  if (support.presence) parts.push(t("search.syntaxHintPresence", lang));
  if (support.bundles) parts.push(t("search.syntaxHintBundle", lang));
  return parts.join(t("search.syntaxHintSeparator", lang));
}

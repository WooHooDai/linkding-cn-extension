import { storageGet, storageSet } from "./storage.js";

export const CONFIG_KEY = "ldcn.config";

/** auto = 跟随浏览器语言 */
export type Language = "auto" | "zh" | "en";

/** auto = 跟随系统明暗；其余为强制浅色 / 深色 */
export type Theme = "auto" | "light" | "dark";

/** 元数据来源：两种模式都会让服务端抓取，区别只在「显示谁的值」 */
export type MetadataSource = "server" | "browser";

/** 搜索浮层关闭后，搜索结果保留多久 */
export type SearchRetention = "never" | "always" | "timed";

export const SEARCH_RETENTION_MIN_SECONDS = 1;
export const SEARCH_RETENTION_MAX_SECONDS = 86400;
export const SEARCH_RETENTION_DEFAULT_SECONDS = 60;

export function normalizeRetentionSeconds(value: unknown): number {
  const seconds = Number(value);
  if (!Number.isFinite(seconds)) return SEARCH_RETENTION_DEFAULT_SECONDS;
  return Math.min(
    SEARCH_RETENTION_MAX_SECONDS,
    Math.max(SEARCH_RETENTION_MIN_SECONDS, Math.round(seconds)),
  );
}

/** 一个书签实例：用户可以配多个，弹窗里切换 */
export interface Instance {
  id: string;
  /** 显示名，默认 linkding-cn 1 / 2 … */
  name: string;
  baseUrl: string;
  token: string;
  /** 禁用后不出现在弹窗的实例下拉框里 */
  enabled: boolean;
}

export interface ExtensionConfig {
  instances: Instance[];
  /** 当前实例：设置页单选、弹窗下拉、预取/角标共用同一个 */
  activeInstanceId: string;
  /** 保存后自动关闭弹窗 */
  autoClose: boolean;
  /** 关闭延迟（毫秒），留一点时间让「已保存」可见 */
  autoCloseDelay: number;
  /** 快捷标签（空格分隔）：显示在弹窗「自动标签」区，可点选 */
  quickTags: string;
  /** 自动添加快捷标签：新建时直接并入标签框 */
  quickTagsAuto: boolean;
  /** 新书签默认「未读」，覆盖服务端的 default_mark_unread */
  defaultUnread: boolean;
  /** 新书签默认「分享」，仅当服务端分享范围不是「禁用」时生效 */
  defaultShared: boolean;
  /** 搜索浮层用的实例（独立于 popup / 设置页） */
  searchInstanceId: string;
  /** 浏览器优先：页面里有的字段（通常是标题/描述）用浏览器的，其余仍取服务端 */
  metadataSource: MetadataSource;
  /** 保存新书签后再让 SingleFile 存一份 */
  runSinglefile: boolean;
  /** 页面加载后查询是否已收藏，用于工具栏角标；不预取标题/描述 */
  precache: boolean;
  /** 搜索浮层关闭后是否保留结果，以及限时保留的秒数 */
  searchRetention: SearchRetention;
  searchRetentionSeconds: number;
  language: Language;
  /** 扩展各页面（弹窗、设置、搜索页、页面内浮层）的明暗主题 */
  theme: Theme;
}

export const DEFAULT_CONFIG: ExtensionConfig = {
  instances: [],
  activeInstanceId: "",
  autoClose: false,
  autoCloseDelay: 500,
  quickTags: "",
  quickTagsAuto: false,
  defaultUnread: true,
  defaultShared: false,
  searchInstanceId: "",
  metadataSource: "browser",
  runSinglefile: false,
  precache: true,
  searchRetention: "never",
  searchRetentionSeconds: SEARCH_RETENTION_DEFAULT_SECONDS,
  language: "auto",
  theme: "auto",
};

/** 旧版本的扁平配置，只为了迁移时能认出来 */
interface LegacyConfig {
  baseUrl?: string;
  token?: string;
  defaultTags?: string;
  quickTags?: string;
  quickTagsAuto?: boolean;
  defaultUnread?: boolean;
  defaultShared?: boolean;
  /** 更早版本的命名 */
  markUnread?: boolean;
  share?: boolean;
  autoClose?: boolean;
  closeAddBookmarkWindowOnSaveMs?: number;
  searchInstanceId?: string;
  language?: Language;
  theme?: Theme;
  useBrowserMetadata?: boolean;
  metadataSource?: MetadataSource;
  runSinglefile?: boolean;
  precache?: boolean;
  searchRetention?: SearchRetention;
  searchRetentionSeconds?: number;
  instances?: Instance[];
  activeInstanceId?: string;
}

export function newInstanceId(): string {
  const cryptoApi = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID();
  return `inst-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 默认名：linkding-cn 1、linkding-cn 2 …（避开已有编号） */
export function nextInstanceName(instances: Instance[]): string {
  const used = new Set(instances.map((item) => item.name.trim()));
  let index = instances.length + 1;
  while (used.has(`linkding-cn ${index}`)) index += 1;
  return `linkding-cn ${index}`;
}

export function createInstance(instances: Instance[], patch: Partial<Instance> = {}): Instance {
  return {
    id: patch.id ?? newInstanceId(),
    name: patch.name ?? nextInstanceName(instances),
    baseUrl: patch.baseUrl ?? "",
    token: patch.token ?? "",
    enabled: patch.enabled ?? true,
  };
}

/**
 * 读盘迁移：
 *   - 0.3.x 之前是「一个 baseUrl + 一堆默认值」，迁移成一个实例
 *   - 旧的「默认标签」改名为「快捷标签」，值直接沿用
 *   - 旧布尔开关 useBrowserMetadata 迁移成两态 metadataSource
 */
export function migrateConfig(stored: LegacyConfig): ExtensionConfig {
  const config: ExtensionConfig = { ...DEFAULT_CONFIG };

  if (typeof stored.autoClose === "boolean") config.autoClose = stored.autoClose;
  if (typeof stored.closeAddBookmarkWindowOnSaveMs === "number") {
    config.autoCloseDelay = stored.closeAddBookmarkWindowOnSaveMs;
  }
  // 旧的「默认标签」现在叫「快捷标签」，值直接沿用
  if (typeof stored.quickTags === "string") config.quickTags = stored.quickTags;
  else if (typeof stored.defaultTags === "string") config.quickTags = stored.defaultTags;
  if (typeof stored.quickTagsAuto === "boolean") config.quickTagsAuto = stored.quickTagsAuto;
  if (typeof stored.defaultUnread === "boolean") config.defaultUnread = stored.defaultUnread;
  else if (typeof stored.markUnread === "boolean") config.defaultUnread = stored.markUnread;
  if (typeof stored.defaultShared === "boolean") config.defaultShared = stored.defaultShared;
  else if (typeof stored.share === "boolean") config.defaultShared = stored.share;
  if (typeof stored.searchInstanceId === "string")
    config.searchInstanceId = stored.searchInstanceId;
  if (stored.language === "zh" || stored.language === "en" || stored.language === "auto") {
    config.language = stored.language;
  }
  if (stored.theme === "light" || stored.theme === "dark" || stored.theme === "auto") {
    config.theme = stored.theme;
  }
  // 旧布尔开关迁移成两态来源
  if (stored.metadataSource === "browser" || stored.metadataSource === "server") {
    config.metadataSource = stored.metadataSource;
  } else if (stored.useBrowserMetadata === true) {
    config.metadataSource = "browser";
  }
  if (typeof stored.runSinglefile === "boolean") config.runSinglefile = stored.runSinglefile;
  if (typeof stored.precache === "boolean") config.precache = stored.precache;
  if (
    stored.searchRetention === "never" ||
    stored.searchRetention === "always" ||
    stored.searchRetention === "timed"
  ) {
    config.searchRetention = stored.searchRetention;
  }
  config.searchRetentionSeconds = normalizeRetentionSeconds(stored.searchRetentionSeconds);

  const instances = Array.isArray(stored.instances)
    ? stored.instances
        .filter((item): item is Instance => Boolean(item && item.id && item.name))
        .map((item) => ({
          id: item.id,
          name: item.name,
          baseUrl: item.baseUrl ?? "",
          token: item.token ?? "",
          // 旧配置没有这个字段，默认启用
          enabled: item.enabled !== false,
        }))
    : [];

  if (instances.length) {
    config.instances = instances;
    const active = stored.activeInstanceId;
    config.activeInstanceId =
      active && instances.some((item) => item.id === active) ? active : instances[0].id;

    return config;
  }

  // 旧版单一实例
  if (stored.baseUrl || stored.token) {
    const instance = createInstance([], {
      name: "linkding-cn 1",
      baseUrl: stored.baseUrl ?? "",
      token: stored.token ?? "",
    });
    config.instances = [instance];
    config.activeInstanceId = instance.id;
  }
  return config;
}

export async function loadConfig(): Promise<ExtensionConfig> {
  const stored = await storageGet<LegacyConfig>(CONFIG_KEY);
  return migrateConfig(stored ?? {});
}

export async function saveConfig(patch: Partial<ExtensionConfig>): Promise<ExtensionConfig> {
  // 设置页防抖保存、弹窗切实例可能同时发生：用 Web Locks 串行化读-改-写，
  // 避免两边各自读到旧配置再互相覆盖。没有 locks 的环境（老浏览器/测试）直接落盘。
  const locks = (globalThis.navigator as Navigator & { locks?: LockManager })?.locks;
  const write = async () => {
    const current = await loadConfig();
    const next = { ...current, ...patch };
    await storageSet(CONFIG_KEY, next);
    return next;
  };
  if (!locks?.request) return write();
  return locks.request("ldcn-config-write", write);
}

export function isInstanceConfigured(instance?: Instance | null): boolean {
  return Boolean(instance?.baseUrl && instance?.token);
}

/** 可用的实例：启用且地址/令牌齐全 */
export function usableInstances(config: ExtensionConfig): Instance[] {
  return config.instances.filter((item) => item.enabled !== false && isInstanceConfigured(item));
}

/**
 * 当前实例：优先 activeInstanceId，但它被禁用或被删掉时回落到第一个可用实例。
 * 全部不可用则返回 null（弹窗会给出提示，而不是拿一个禁用实例去发请求）。
 */
export function activeInstance(config: ExtensionConfig): Instance | null {
  const usable = usableInstances(config);
  const active = usable.find((item) => item.id === config.activeInstanceId);
  return active ?? usable[0] ?? null;
}

/**
 * 规范化实例地址：
 *   - 缺协议按 https 补
 *   - 去掉尾部斜杠、查询串和锚点
 *   - 保留路径，兼容 LD_CONTEXT_PATH 子路径部署
 * 非法地址抛错，由设置页展示给用户。
 */
export function normalizeBaseUrl(input: string): string {
  const trimmed = (input || "").trim();
  if (!trimmed) throw new Error("empty");
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const parsed = new URL(withScheme);
  const path = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${path}`;
}

/** 缓存指纹：能力/标签缓存都按实例区分，换实例不会串味 */
export function instanceFingerprint(instance: Instance): string {
  return `${instance.baseUrl}|${instance.token}`;
}

import { LinkdingApi } from "../core/api.js";
import { apiFor, cachedCapabilities, probeCapabilities } from "../core/capabilities.js";
import {
  activeInstance,
  isInstanceConfigured,
  loadConfig,
  saveConfig,
  usableInstances,
  type ExtensionConfig,
  type Instance,
} from "../core/config.js";
import {
  bundleNameCache,
  flattenBundles,
  readBundleNameCache,
  writeBundleNameCache,
} from "../core/bundles.js";
import { suggestTags } from "../core/kernel.js";
import {
  resolveSearchSyntax,
  resolveSearchSyntaxSupport,
  searchSyntaxHint,
  type ResolvedSearchSyntax,
  type SearchSyntaxSupport,
} from "../core/search-syntax.js";
import { loadTags } from "../core/tags.js";
import {
  clearOpened,
  clearSearches,
  orderSearchFields,
  pinSearch,
  readFieldRecent,
  readHelpHidden,
  readPinnedSearches,
  readRecentOpened,
  readRecentSearches,
  recordFieldRecent,
  recordOpened,
  recordSearch,
  removeOpened,
  removeSearch,
  reorderPinnedSearches,
  unpinSearch,
  writeHelpHidden,
} from "../core/search-history.js";
import { browser } from "../core/storage.js";
import type { UiMessage } from "../core/messages.js";
import { closeSearchSession, openSearchSession, updateSearchSession } from "./search-session.js";
import { resolveLang, t, type Lang } from "../i18n/index.js";
import { forgetBookmark, rememberBookmarkState } from "./badge.js";
import { faviconDataUrl } from "./favicon.js";
import { currentInstance } from "./instance.js";
import { finishSnapshot, openReader } from "./snapshot.js";
import { closeSearchPage } from "./action.js";

const api = browser();

interface SearchSyntaxContext {
  config: ExtensionConfig;
  lang: Lang;
  instance: Instance | null;
  syntax: ResolvedSearchSyntax;
  support: SearchSyntaxSupport;
  fields: Set<string>;
}

/**
 * 搜索语法上下文：选中实例的 extension-meta 缓存优先；缓存没建立时可先探测一次。
 * 有 extension-meta 但未下发 search_syntax 时用内置清单兜底；没有该端点时
 * 把 `/`、`+`/`-`、`~` 都判为不可用，避免帮助和候选“看起来支持”。
 */
async function searchSyntaxContext(
  options: { probe?: boolean } = {},
): Promise<SearchSyntaxContext> {
  const config = await loadConfig();
  const lang = resolveLang(config.language);
  const usable = usableInstances(config);
  const instance =
    usable.find((item) => item.id === config.searchInstanceId) ??
    usable.find((item) => item.id === config.activeInstanceId) ??
    usable[0] ??
    null;
  let capabilities = instance ? await cachedCapabilities(instance) : null;
  // 浮层第一次打开时缓存可能还没建立；先探测一次，避免在受限实例上短暂露出
  // `/`、`+`/`-`、`~` 的候选，把“看起来支持”演给用户看。
  if (!capabilities && instance && options.probe) {
    capabilities = await probeCapabilities(await apiFor(instance), instance).catch(() => null);
  }
  const syntax = resolveSearchSyntax(capabilities?.searchSyntax, lang);
  const support = resolveSearchSyntaxSupport(capabilities);
  return {
    config,
    lang,
    instance,
    syntax,
    support,
    fields: new Set((support.fields ? syntax.fields : []).map((item) => item.name)),
  };
}

type MessageContext = {
  sender: chrome.runtime.MessageSender;
};

type MessageResult = unknown;

/**
 * 消息处理表：一个消息类型对应一个函数，返回值就是响应体。
 * 监听器只负责「查表 → 等结果 → respond」，不再用二十多个 if 串在一起。
 * 新增消息时在这里补一条；未登记的类型会被忽略，不会误回响应。
 */
type HandledMessageType = Exclude<
  UiMessage["type"],
  "ldcn:bookmark-saved" | "ldcn:bookmark-removed"
>;

const messageHandlers: {
  [K in HandledMessageType]: (
    message: Extract<UiMessage, { type: K }>,
    context: MessageContext,
  ) => Promise<MessageResult>;
} = {
  "ldcn:overlay-config": async () => {
    const {
      config,
      lang,
      instance: selected,
      syntax,
      support,
    } = await searchSyntaxContext({
      probe: true,
    });
    return {
      placeholder: t("search.placeholder", lang),
      // 帮助信息可以整体隐藏，浮层按这个开关决定要不要画 placeholder / 引导语
      helpVisible: !(await readHelpHidden()),
      hideHelp: t("search.hideHelp", lang),
      showHelp: t("search.showHelp", lang),
      empty: t("search.empty", lang),
      opened: t("search.opened", lang),
      searches: t("search.searches", lang),
      pinned: t("search.pinned", lang),
      pinnedEmpty: t("search.pinnedEmpty", lang),
      pinnedDragHint: t("search.pinnedDragHint", lang),
      pin: t("search.pin", lang),
      unpin: t("search.unpin", lang),
      clearAll: t("search.clearAll", lang),
      remove: t("search.remove", lang),
      hintSuggest: t("search.hintSuggest", lang),
      hintOpen: t("search.hintOpen", lang),
      hintSearch: t("search.hintSearch", lang),
      emptyStart: t("search.emptyStart", lang),
      syntaxHint: searchSyntaxHint(lang, support),
      bundles: support.bundles,
      fieldSyntax: support.fields,
      presenceSyntax: support.presence,
      pendingHint: t("search.pendingHint", lang),
      hintField: t("search.hintField", lang),
      hintBundle: t("search.hintBundle", lang),
      hintPresence: t("search.hintPresence", lang),
      presence: support.presence
        ? syntax.presence.map((item) => ({
            name: item.name,
            label: item.label,
          }))
        : [],
      inBundle: t("search.inBundle", lang),
      hint: t("search.hint", lang),
      loading: t("common.loading", lang),
      instanceId: selected?.id ?? "",
      // 上次拉到的过滤器名字：浮层第一帧就能把 `~<id>` 画成名字，不用等这一次请求回来
      bundleNames: selected ? await readBundleNameCache(selected.id) : {},
      instances: usableInstances(config).map((item) => ({ id: item.id, name: item.name })),
      // 浮层不读配置，明暗由这里决定：auto 时浮层自己跟系统
      theme: config.theme,
    };
  },

  "ldcn:search-session-open": async (_message, context) => {
    const tabId = context.sender.tab?.id;
    if (typeof tabId !== "number") return null;
    return openSearchSession(tabId);
  },

  "ldcn:search-session-update": async (message, context) => {
    const tabId = context.sender.tab?.id;
    if (typeof tabId !== "number") return false;
    await updateSearchSession(tabId, message.state);
    return true;
  },

  "ldcn:search-session-close": async (_message, context) => {
    const tabId = context.sender.tab?.id;
    if (typeof tabId === "number") await closeSearchSession(tabId);
    return true;
  },

  "ldcn:bundle-list": async (message) => {
    let instance: Instance | null = null;
    if (typeof message.instanceId === "string" && message.instanceId) {
      const config = await loadConfig();
      instance = usableInstances(config).find((item) => item.id === message.instanceId) ?? null;
    }
    if (!instance) instance = (await currentInstance()).instance;
    if (!instance) return [];
    try {
      const flat = flattenBundles(await (await apiFor(instance)).bundles());
      // 拉成功就存一份名字：历史里存的是 id，名字只能靠这一份缓存随时拿得到
      await writeBundleNameCache(instance.id, bundleNameCache(flat)).catch(() => {});
      return flat;
    } catch {
      // 实例没有分类接口：当作没有分类，浮层显示「没有匹配」即可
      return [];
    }
  },

  "ldcn:search": async (message) => {
    const query = typeof message.query === "string" ? message.query.trim() : "";

    // 浮层可以自己指定实例（独立于弹窗/设置页的选择）
    let instance: Instance | null = null;
    if (typeof message.instanceId === "string" && message.instanceId) {
      const config = await loadConfig();
      instance = usableInstances(config).find((item) => item.id === message.instanceId) ?? null;
    }
    if (!instance) instance = (await currentInstance()).instance;
    if (!instance) return [];

    const client = await apiFor(instance);
    const limit = 20;
    const offset = Number.isFinite(message.offset) ? Math.max(0, Number(message.offset)) : 0;
    // 选中分类时把 bundle=<id> 交给服务端，由它套用该分类的筛选（分组取子树并集）
    const bundleId = Number.isFinite(message.bundleId) ? Number(message.bundleId) : null;
    // 空查询 = 打开浮层时的默认列表：最近添加的书签（分类里的默认列表交给分类自己的排序）
    const page = query
      ? await client
          .searchPage(query, limit, offset, undefined, bundleId)
          .catch(() => ({ results: [], count: 0 }))
      : bundleId
        ? await client
            .searchPage("", limit, offset, undefined, bundleId)
            .catch(() => ({ results: [], count: 0 }))
        : await client.searchPage("", 12, 0, "added_desc").catch(() => ({
            results: [],
            count: 0,
          }));

    const items = await Promise.all(
      page.results.map(async (bookmark: any) => ({
        title: bookmark.title || bookmark.url,
        url: bookmark.url,
        tags: (bookmark.tag_names ?? []).join(" "),
        favicon: await faviconDataUrl(bookmark.url),
      })),
    );

    return {
      items,
      // count 拿得到就按它判断，拿不到再看这一页是否满页
      hasMore: page.count ? offset + items.length < page.count : items.length === limit,
    };
  },

  "ldcn:set-search-instance": async (message) => {
    await saveConfig({ searchInstanceId: message.instanceId });
    return true;
  },

  "ldcn:help-hidden": async (message) => {
    await writeHelpHidden(message.hidden);
    return true;
  },

  "ldcn:tag-suggest": async (message) => {
    const word = message.word.replace(/^#/, "");
    const config = await loadConfig();
    let instance = usableInstances(config).find((item) => item.id === message.instanceId) ?? null;
    if (!instance) instance = activeInstance(config);
    if (!instance || !isInstanceConfigured(instance)) return [];
    try {
      const client = await apiFor(instance);
      const capabilities = await probeCapabilities(client, instance);
      const activeClient = new LinkdingApi(
        instance,
        capabilities.endpoints,
        capabilities.searchSyntax,
      );
      const tags = await loadTags(activeClient, instance, capabilities);
      // 候选上限跟实例规则走（弹窗用 compact 档），再兜个 30 防止极端情况
      const limit = Math.min(capabilities.tagRules?.max_suggestions_compact ?? 10, 30);
      // 只打了个 # 时给最常用的几个，而不是空列表
      const suggestions = word
        ? suggestTags(tags, word, capabilities.tagRules).slice(0, limit)
        : tags.slice(0, limit);
      return suggestions.map((tag) => tag.name);
    } catch {
      return [];
    }
  },

  "ldcn:record-opened": async (message) => {
    await recordOpened({
      url: message.url,
      title: typeof message.title === "string" ? message.title : message.url,
      tags: typeof message.tags === "string" ? message.tags : "",
      instanceId: typeof message.instanceId === "string" ? message.instanceId : "",
      at: Date.now(),
    });
    return true;
  },

  "ldcn:record-search": async (message) => {
    // 顺手记一下这次用了哪些 field: 条件，用于「最近使用」排序。
    // 写完再返回：MV3 里 respond 之后事件生命周期就结束了，未落盘的写有可能被丢掉。
    const bundleId = Number.isFinite(message.bundleId) ? Number(message.bundleId) : 0;
    const instanceId = typeof message.instanceId === "string" ? message.instanceId : undefined;
    await recordSearch(message.query, bundleId, instanceId);
    const { fields } = await searchSyntaxContext();
    const used: string[] = [];
    const pattern = /\b([a-z_][a-z0-9_]*):/g;
    let found: RegExpExecArray | null;
    while ((found = pattern.exec(message.query))) {
      if (fields.has(found[1])) used.push(found[1]);
    }
    if (used.length) await recordFieldRecent(used, fields);
    return true;
  },

  // 选字段的那一刻就记账，不依赖「这句搜索真的跑完」
  "ldcn:field-used": async (message) => {
    const { fields } = await searchSyntaxContext();
    await recordFieldRecent([message.field], fields);
    return true;
  },

  "ldcn:field-list": async () => {
    const { lang, syntax, fields, support } = await searchSyntaxContext();
    if (!support.fields) return [];
    return orderSearchFields(await readFieldRecent(fields), lang, syntax.fields);
  },

  "ldcn:remove-search": async (message) => {
    await removeSearch(message.query, message.instanceId);
    return true;
  },

  "ldcn:pin-search": async (message) => {
    await pinSearch(message.query, message.instanceId);
    return true;
  },

  "ldcn:unpin-search": async (message) => {
    await unpinSearch(message.query, message.instanceId);
    return true;
  },

  "ldcn:reorder-pinned": async (message) => {
    await reorderPinnedSearches(message.order, message.instanceId);
    return true;
  },

  "ldcn:remove-opened": async (message) => {
    await removeOpened(message.url);
    return true;
  },

  "ldcn:clear-opened": async () => {
    await clearOpened();
    return true;
  },

  "ldcn:clear-searches": async (message) => {
    await clearSearches(message.instanceId);
    return true;
  },

  "ldcn:recent-searches": async (message) => readRecentSearches(message.instanceId),

  "ldcn:pinned-searches": async (message) => readPinnedSearches(message.instanceId),

  "ldcn:recent-opened": async (message) => {
    const list = await readRecentOpened();
    const instanceId = typeof message.instanceId === "string" ? message.instanceId : "";
    const filtered = instanceId
      ? list.filter((item) => !item.instanceId || item.instanceId === instanceId)
      : list;
    return Promise.all(
      filtered.slice(0, 8).map(async (item) => ({
        ...item,
        favicon: await faviconDataUrl(item.url),
      })),
    );
  },

  "ldcn:open-bookmark": async (message, context) => {
    void api.tabs.create({ url: message.url, openerTabId: context.sender?.tab?.id });
    return true;
  },

  // 搜索专用页的浮层关掉后：先回到触发它的标签页，再把这个临时页移除
  "ldcn:close-search-tab": async (_message, context) => {
    await closeSearchPage(context.sender.tab?.id);
    return true;
  },

  // 阅读页：没有快照时先用浏览器里的 SingleFile 生成并上传，失败只提示原因
  "ldcn:open-reader": async (message) => openReader(message),

  "ldcn:snapshot": async (message) => finishSnapshot(message),
};

export function startMessageWatcher(): void {
  api.runtime.onMessage.addListener(
    (
      message: UiMessage | undefined,
      _sender: chrome.runtime.MessageSender,
      respond: (value?: unknown) => void,
    ) => {
      // 弹窗保存后同步角标；删除还要清缓存，避免刷新页面后又从旧缓存点亮星标
      if (message?.type === "ldcn:bookmark-saved") {
        rememberBookmarkState(message.url, message.instanceId, message.tabId, true);
        return undefined;
      }
      if (message?.type === "ldcn:bookmark-removed") {
        void (async () => {
          const instanceId = message.instanceId ?? "";
          if (instanceId) {
            await forgetBookmark(message.url, instanceId);
          } else {
            rememberBookmarkState(message.url, undefined, message.tabId, false);
          }
          respond();
        })();
        return true;
      }

      const type = message?.type;
      if (!type) return undefined;
      const handler = messageHandlers[type];
      if (!handler) return undefined;

      void (async () => {
        try {
          // 表里每个函数的参数类型是按 key 收窄的，调用处统一按联合类型传入
          const result = await (
            handler as (value: UiMessage, context: MessageContext) => Promise<MessageResult>
          )(message, { sender: _sender });
          respond(result);
        } catch {
          // 处理消息时抛错不能让 UI 一直等；调用方本来也会对空结果做兜底
          respond(undefined);
        }
      })();
      return true;
    },
  );
}

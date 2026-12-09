/**
 * 页面内搜索浮层（命令 search-bookmarks 触发）。
 *
 * 以「按需注入」的方式运行：background 用 scripting.executeScript 注入本文件，
 * 因此这里不能依赖扩展页面的 CSS，样式全部塞进 shadow root，避免和站点样式互相污染。
 * 搜索结果、语言文案都通过 runtime.sendMessage 找 background 要。
 */

const HOST_ID = OVERLAY_HOST_ID;
/** 新一次注入关闭旧浮层时，先让旧闭包把「关闭会话」的消息发出去 */
const CLOSE_EVENT = "ldcn:overlay-close";

import type { Theme } from "../core/config.js";
import STYLE from "./search-overlay.css?inline";
import { resolveBundleLabel, type BundleNameCache } from "../core/bundles.js";
import {
  OVERLAY_HOST_ID,
  type OverlayCommandEvent,
  type SearchSessionEvent,
  type SearchSessionState,
  type UiMessage,
} from "../core/messages.js";

/**
 * 过滤器触发符：半角 `~` 和中文输入法常见的全角 `～` 都认。
 * 取值部分同时排除两个波浪号，避免把下一段触发符吃进来。
 */
const BUNDLE_TRIGGER = /(?:~|～)([^\s~～]*)$/;

interface OverlayLabels {
  placeholder: string;
  empty: string;
  opened: string;
  searches: string;
  /** 常用搜索（星标过的） */
  pinned: string;
  /** 常用搜索为空时的引导文案 */
  pinnedEmpty: string;
  /** 常用搜索标题行右侧的「拖拽可排序」提示 */
  pinnedDragHint: string;
  pin: string;
  unpin: string;
  clearAll: string;
  remove: string;
  hintSuggest: string;
  hintOpen: string;
  hintSearch: string;
  syntaxHint: string;
  /** 当前实例是否支持 `~` 分类、`/` 字段、`+`/`-` 存在性 */
  bundles: boolean;
  fieldSyntax: boolean;
  presenceSyntax: boolean;
  pendingHint: string;
  hintField: string;
  /** ~ 唤出的分类列表的操作提示 */
  hintBundle: string;
  /** + / - 唤出的存在性条件操作提示 */
  hintPresence: string;
  /** + / - 可用的存在性维度 */
  presence: Array<{ name: string; label: string }>;
  /** 「分类「{name}」」这种当前分类的展示文案 */
  inBundle: string;
  emptyStart: string;
  hint: string;
  /** 「?」按钮的两态 tooltip */
  hideHelp: string;
  showHelp: string;
  /** 打开浮层时帮助信息是否可见（持久化在扩展存储里） */
  helpVisible: boolean;
  loading: string;
  /** 当前搜索用的实例（独立于弹窗/设置页） */
  instanceId: string;
  instances: Array<{ id: string; name: string }>;
  /** 上次拉到的过滤器名字（id → 完整路径），用于列表还没回来时先显示名字 */
  bundleNames: BundleNameCache;
  /** 明暗偏好：auto 跟系统，light/dark 强制 */
  theme?: Theme;
}

interface SearchPage {
  items: ResultItem[];
  hasMore: boolean;
}

interface ResultItem {
  title: string;
  url: string;
  tags: string;
  /** 背景侧用浏览器 favicon 缓存转出来的 data URL；拿不到就 null */
  favicon?: string | null;
}

/** 分类（bundle）：背景侧已经按树先序拍平并带上层级 */
interface BundleItem {
  id: number;
  name: string;
  depth: number;
  path: string;
  icon?: string;
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function post<T>(message: UiMessage): Promise<T | undefined> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (response: T) => {
        void chrome.runtime.lastError;
        resolve(response);
      });
    } catch {
      resolve(undefined);
    }
  });
}

/** 系统明暗切换的监听：浮层关掉时摘掉，别留着继续改已移除的节点 */
let themeWatcher: (() => void) | null = null;

async function toggleOverlay(): Promise<void> {
  const existing = document.getElementById(HOST_ID);
  if (existing) {
    // 直接 remove 会绕过旧闭包的 close()，先发个事件让它把结果存下来
    existing.dispatchEvent(new Event(CLOSE_EVENT));
    existing.remove();
    return;
  }

  const labels: OverlayLabels = (await post<OverlayLabels>({ type: "ldcn:overlay-config" })) ?? {
    placeholder: "Search bookmarks…",
    empty: "No matching bookmarks",
    opened: "Recently opened",
    searches: "Recent searches",
    pinned: "Favorites",
    pinnedEmpty: "Click ☆ in Recent searches to add",
    pinnedDragHint: "Drag to reorder",
    pin: "Pin to favorites",
    unpin: "Remove from favorites",
    clearAll: "Clear all",
    remove: "Remove",
    hintSuggest: "↑↓ select · Enter to complete · Esc to dismiss",
    hintOpen: "↑↓ select · Enter to open · Esc to exit",
    hintSearch: "Enter to search · Esc to exit",
    syntaxHint: "`#` tags",
    bundles: true,
    fieldSyntax: true,
    presenceSyntax: true,
    pendingHint: "Press Enter to search",
    hintField: "↑↓ select · Enter to insert · Esc to exit condition list",
    hintBundle: "↑↓ select · Enter to enter that bundle · Esc to exit bundle list",
    hintPresence: "↑↓ select · Enter to insert · Esc to exit presence list",
    presence: [
      { name: "tag", label: "Tags" },
      { name: "hl", label: "Highlights" },
      { name: "ann", label: "Annotations" },
      { name: "snapshot", label: "Snapshot" },
      { name: "favicon", label: "Favicon" },
      { name: "preview_image", label: "Preview image" },
      { name: "title", label: "Title" },
      { name: "desc", label: "Description" },
      { name: "author", label: "Author" },
      { name: "note", label: "Notes" },
    ],
    inBundle: "Bundle “{name}”",
    emptyStart: "Type keywords and press Enter to search bookmarks, syntax:",
    hint: "",
    hideHelp: "Hide all hints for a cleaner panel",
    showHelp: "Show interface hints",
    helpVisible: true,
    loading: "",
    instanceId: "",
    instances: [],
    bundleNames: {},
  };

  const host = document.createElement("div");
  host.id = HOST_ID;

  // 明暗：强制值直接定；auto 跟系统，且系统切换时当场跟着变
  const darkQuery =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)")
      : null;
  const paintTheme = () => {
    const forced = labels.theme === "light" || labels.theme === "dark" ? labels.theme : null;
    host.dataset.theme = forced ?? (darkQuery?.matches ? "dark" : "light");
  };
  paintTheme();
  const onSystemTheme = () => {
    if (labels.theme === "light" || labels.theme === "dark") return;
    paintTheme();
  };
  darkQuery?.addEventListener("change", onSystemTheme);
  themeWatcher = () => darkQuery?.removeEventListener("change", onSystemTheme);

  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>${STYLE}</style>
    <div class="backdrop" part="backdrop">
      <div class="panel" role="dialog" aria-modal="true">
        <input
          class="search-input"
          type="search"
          autocomplete="off"
          spellcheck="false"
          placeholder="${labels.placeholder}"
          aria-label="${labels.placeholder}"
        />
        <div class="bundle-bar" hidden></div>
        <div class="suggest" hidden></div>
        <div class="chips-block" hidden></div>
        <div class="results"></div>
        <div class="footer">
          <button class="help-toggle" type="button" aria-label="${labels.hideHelp}">
            <svg class="help-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
              <path d="M0 0h16v16H0z" fill="none" />
              <path fill="currentColor" d="M5.255 5.786a.237.237 0 0 0 .241.247h.825c.138 0 .248-.113.266-.25c.09-.656.54-1.134 1.342-1.134c.686 0 1.314.343 1.314 1.168c0 .635-.374.927-.965 1.371c-.673.489-1.206 1.06-1.168 1.987l.003.217a.25.25 0 0 0 .25.246h.811a.25.25 0 0 0 .25-.25v-.105c0-.718.273-.927 1.01-1.486c.609-.463 1.244-.977 1.244-2.056c0-1.511-1.276-2.241-2.673-2.241c-1.267 0-2.655.59-2.75 2.286m1.557 5.763c0 .533.425.927 1.01.927c.609 0 1.028-.394 1.028-.927c0-.552-.42-.94-1.029-.94c-.584 0-1.009.388-1.009.94" />
            </svg>
          </button>
          <span class="hint">${labels.hint}</span>
          <select class="instance-picker" aria-label="instance"></select>
        </div>
      </div>
    </div>
  `;

  const input = shadow.querySelector<HTMLInputElement>(".search-input")!;
  const picker = shadow.querySelector<HTMLSelectElement>(".instance-picker")!;
  let instanceId = labels.instanceId;
  const body = shadow.querySelector<HTMLElement>(".results")!;
  const backdrop = shadow.querySelector<HTMLElement>(".backdrop")!;

  let results: ResultItem[] = [];
  let activeIndex = 0;
  let requestId = 0;
  let offset = 0;
  let hasMore = false;
  let loadingMore = false;
  /** 空查询时展示「最近打开 / 最近添加」，输入后切回搜索 */
  let mode: "recent" | "search" = "recent";
  /** 列表里的分区标题：key 是 results 的起始下标 */
  let sections: Array<{ title: string; from: number; clear?: "opened" }> = [];

  const suggestBox = shadow.querySelector<HTMLElement>(".suggest")!;
  const chipsBox = shadow.querySelector<HTMLElement>(".chips-block")!;
  const bundleBar = shadow.querySelector<HTMLElement>(".bundle-bar")!;
  const hintEl = shadow.querySelector<HTMLElement>(".hint")!;
  const helpToggle = shadow.querySelector<HTMLButtonElement>(".help-toggle")!;
  /** 界面帮助是否可见：placeholder、空态引导、拖拽提示、底部操作提示都算在内 */
  let helpVisible = labels.helpVisible !== false;
  /** 当前生效的分类筛选：id 透传给服务端 ?bundle=<id> */
  let bundleId: number | null = null;
  let bundleName = "";
  let bundleList: BundleItem[] = [];
  /** 搜索历史：常用（星标）与最近，存的是 `~<id> 关键词` 这种原始串 */
  let pinnedSearches: string[] = [];
  let recentSearches: string[] = [];
  /** 常用搜索的拖动状态：拖的是第几条 / 松手后插到哪个位置（0..n） */
  let dragIndex: number | null = null;
  let dropAt: number | null = null;
  /** 联想打开时底部的操作提示要跟着变，避免"说回车搜索、实际回车补全" */
  const updateFooterHint = () => {
    // 关了帮助就整条提示都不显示，footer 只留「?」和实例下拉
    hintEl.hidden = !helpVisible;
    if (!helpVisible) return;
    if (!suggestBox.hidden && suggestions.length) {
      const kind = suggestions[0]?.kind;
      hintEl.textContent =
        kind === "field"
          ? labels.hintField
          : kind === "bundle"
            ? labels.hintBundle
            : kind === "presence"
              ? labels.hintPresence || labels.hintSuggest
              : labels.hintSuggest;
      return;
    }
    hintEl.textContent = results.length ? labels.hintOpen : labels.hintSearch;
  };

  /**
   * 空态语法提示：文案里用反引号包住的符号（`#` `/` `~`）渲染成按键样式，
   * 其余文本原样输出；没有反引号就整句按文本走，不会丢内容。
   */
  const renderSyntaxHint = (text: string): DocumentFragment => {
    const fragment = document.createDocumentFragment();
    const pattern = /`([^`]+)`/g;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text))) {
      if (match.index > last) {
        fragment.append(document.createTextNode(text.slice(last, match.index)));
      }
      const key = document.createElement("kbd");
      key.className = "empty-key";
      key.textContent = match[1];
      fragment.append(key);
      last = match.index + match[0].length;
    }
    if (last < text.length) {
      fragment.append(document.createTextNode(text.slice(last)));
    }
    return fragment;
  };
  let openedCount = 0;
  /** 刚用键盘移动过：这段时间内鼠标划过不抢高亮 */
  let lastKeyNavAt = 0;
  /** 当前列表对应的查询串；和输入框不一致时说明还没搜索 */
  let lastQuery = "";
  type SuggestItem =
    | { kind: "tag"; value: string }
    | { kind: "field"; value: string; label: string }
    | { kind: "presence"; sign: "+" | "-"; value: string; label: string }
    | { kind: "bundle"; item: BundleItem };
  let suggestions: SuggestItem[] = [];
  /**
   * / 触发的字段条件列表。每次唤出都重新取：顺序来自「最近使用」，
   * 本次浮层里已经选过的字段要能立刻反映到下一次唤出上。
   */
  let fieldList: Array<{ field: string; label: string }> = [];
  let suggestIndex = 0;
  let suggestTimer: number | undefined;

  /** 输入框里的文本改了但还没回车执行：界面显示「按回车搜索」 */
  let pending = false;

  /**
   * 主动关闭浮层：通知 background 关闭全局单例。
   * background 会广播给其它已经打开的标签页，并决定是否按设置保留状态。
   */
  const close = () => {
    // 关掉浮层时作废还在飞的搜索/联想请求，避免回包再碰已移除的 DOM。
    requestId += 1;
    loadingMore = false;
    if (suggestTimer) window.clearTimeout(suggestTimer);
    void post({ type: "ldcn:search-session-close" });
    stopSyncListener();
    themeWatcher?.();
    host.remove();
  };

  const open = (item: ResultItem | undefined) => {
    if (!item) return;
    // 打开这条书签：记「最近搜索」（用了哪个词）和「最近打开」；
    // 浮层保持打开，方便继续看下一条或改关键词，不自动退回页面。
    const query = input.value.trim();
    if (query) void post({ type: "ldcn:record-search", query, bundleId, instanceId });
    void post({
      type: "ldcn:record-opened",
      url: item.url,
      title: item.title,
      tags: item.tags,
      instanceId,
    });
    void post({ type: "ldcn:open-bookmark", url: item.url });
  };

  /** 造一行结果；render 与「追加下一页」共用 */
  const createRow = (item: ResultItem, index: number): HTMLButtonElement => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `item${index === activeIndex ? " is-active" : ""}`;

    const indexLabel = document.createElement("span");
    indexLabel.className = "index";
    // 连续编号，不补位
    indexLabel.textContent = String(index + 1);

    const icon = document.createElement(item.favicon ? "img" : "span");
    if (item.favicon) {
      (icon as HTMLImageElement).src = item.favicon;
      (icon as HTMLImageElement).alt = "";
      icon.className = "favicon";
    } else {
      icon.className = "favicon-fallback";
      icon.textContent = hostnameOf(item.url).slice(0, 1) || "?";
    }

    const text = document.createElement("span");
    const title = document.createElement("span");
    title.className = "title";
    title.textContent = item.title || item.url;

    const meta = document.createElement("span");
    meta.className = "meta";
    if (item.tags) {
      const tags = document.createElement("span");
      tags.className = "tags";
      tags.textContent = item.tags
        .split(" ")
        .filter(Boolean)
        .map((tag) => `#${tag}`)
        .join(" ");
      meta.append(tags);
    }
    const url = document.createElement("span");
    url.className = "url";
    url.textContent = item.url;
    meta.append(url);

    text.append(title, meta);
    button.append(indexLabel, icon, text);

    // 最近打开的行可以单条删除（只删本地记录，不动书签）
    if (mode === "recent" && index < openedCount) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "row-remove";
      remove.textContent = "×";
      remove.title = labels.remove;
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        void post({ type: "ldcn:remove-opened", url: item.url });
        results.splice(index, 1);
        openedCount -= 1;
        if (!openedCount) sections = [];
        render();
        syncState();
      });
      button.append(remove);
    }

    button.addEventListener("click", () => open(item));
    return button;
  };

  const render = () => {
    if (!results.length) {
      body.innerHTML = "";
      if (input.value.trim() || bundleId) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = labels.empty;
        body.append(empty);
      } else if (helpVisible) {
        // 既没有最近搜索也没有最近打开：给一句引导，面板不至于塌掉
        // （关了帮助就整块不画，结果区高度直接收掉）
        const state = document.createElement("div");
        state.className = "empty-state";
        const line = document.createElement("div");
        line.textContent = labels.emptyStart;
        const syntax = document.createElement("div");
        syntax.className = "empty-syntax";
        syntax.append(renderSyntaxHint(labels.syntaxHint));
        state.append(line, syntax);
        body.append(state);
      }
      updateFooterHint();
      return;
    }
    body.innerHTML = "";
    results.forEach((item, index) => {
      const section = sections.find((entry) => entry.from === index);
      if (section) {
        body.append(
          createSectionTitle(section.title, section.clear === "opened" ? clearOpened : undefined),
        );
      }
      body.append(createRow(item, index));
    });
    scrollActiveIntoView();
    // 有结果时底栏要变成「Enter 打开」，这里必须刷新
    updateFooterHint();
  };

  /** 只把新一页接在后面：不重建列表，滚动位置不会被弹回顶部 */
  const appendRows = (from: number) => {
    if (body.querySelector(".empty")) body.innerHTML = "";
    for (let index = from; index < results.length; index += 1) {
      body.append(createRow(results[index], index));
    }
  };

  /** 只更新高亮，不重建 DOM：键盘移动和鼠标划过共用同一份选中状态 */
  const paintResultActive = (scroll = false) => {
    const rows = body.querySelectorAll<HTMLElement>(".item");
    rows.forEach((row, index) => row.classList.toggle("is-active", index === activeIndex));
    if (scroll) rows[activeIndex]?.scrollIntoView({ block: "nearest" });
  };

  const paintSuggestActive = (scroll = false) => {
    const rows = suggestBox.querySelectorAll<HTMLElement>(".suggest-item");
    rows.forEach((row, index) => row.classList.toggle("is-active", index === suggestIndex));

    // Space 键帽跟着高亮项走
    suggestBox.querySelectorAll(".suggest-key").forEach((key) => key.remove());
    const active = rows[suggestIndex];
    if (active) {
      const key = document.createElement("kbd");
      key.className = "suggest-key";
      key.textContent = "Enter";
      active.append(key);
    }

    if (scroll && active) {
      const boxRect = suggestBox.getBoundingClientRect();
      const itemRect = active.getBoundingClientRect();
      if (itemRect.top < boxRect.top) suggestBox.scrollTop -= boxRect.top - itemRect.top;
      else if (itemRect.bottom > boxRect.bottom) {
        suggestBox.scrollTop += itemRect.bottom - boxRect.bottom;
      }
    }
    updateFooterHint();
  };

  /** 键盘移动时才需要把选中项滚进视野；普通渲染不碰滚动位置 */
  const scrollActiveIntoView = () => {
    body.querySelector(".item.is-active")?.scrollIntoView({ block: "nearest" });
  };

  /** 最近搜索里带过滤器的写法：`~<id>`，后面可跟关键词 */
  const parseRecentSearch = (raw: string): { bundleId: number | null; query: string } => {
    const match = /^(?:~|～)(\d+)\s*([\s\S]*)$/.exec(raw.trim());
    if (!match) return { bundleId: null, query: raw };
    return { bundleId: Number(match[1]), query: match[2] ?? "" };
  };

  /** 过滤器列表只在需要时取（~ 唤出、或历史里出现 ~id 要换名字） */
  let bundlesPromise: Promise<void> | null = null;
  /** 真正去取列表：成功才重画，失败什么都不做，留给下一次调用再试 */
  const loadBundles = async (): Promise<void> => {
    const list = (await post<BundleItem[]>({ type: "ldcn:bundle-list", instanceId })) ?? [];
    if (!list.length || !host.isConnected) return;
    bundleList = list;
    // 名字到位后立刻重画：历史 chip 和过滤器栏里还是 id 的，就地换成名字，
    // 不必等用户再搜一次。（这两个函数不回头调 ensureBundles，不会递归）
    if (bundleId) {
      bundleName = resolveBundleLabel(bundleId, {
        flat: bundleList,
        cache: labels.bundleNames,
        fallback: bundleName,
      });
    }
    renderChips();
    renderBundleBar();
  };

  /** 同一时间只发一次请求：打开浮层时的预取和 `~`/历史唤出共用这份结果 */
  const ensureBundles = async (): Promise<void> => {
    if (!labels.bundles || bundleList.length) return;
    bundlesPromise ??= loadBundles().finally(() => {
      bundlesPromise = null;
    });
    await bundlesPromise;
  };

  /** 过滤器 id → 展示名；名字变了也不影响历史记录，因为存的只有 id */
  const bundleLabel = (id: number, fallback = ""): string =>
    resolveBundleLabel(id, { flat: bundleList, cache: labels.bundleNames, fallback });

  /**
   * 一条搜索历史 chip：「最近」里带 ☆（点了进常用）+ 文本 + ×（彻底删除）；
   * 「常用」里没有星标，× 只是移回最近。文本点击 = 重放（过滤器与关键词一起还原）。
   */
  const createSearchChip = (raw: string, section: "pinned" | "recent"): HTMLElement => {
    const entry = parseRecentSearch(raw);
    // 实例不支持分类：历史里即使存过 ~id，也只还原关键词，不显示假的分类筛选。
    const showBundle = Boolean(entry.bundleId && labels.bundles);
    const text = showBundle
      ? `~${bundleLabel(entry.bundleId!)}${entry.query ? ` ${entry.query}` : ""}`
      : entry.query;

    const wrap = document.createElement("span");
    wrap.className = `chip${section === "pinned" ? " chip-pinned" : ""}`;

    const replay = () => {
      // 重放这条历史：过滤器（若有，且实例支持）和关键词一起还原
      if (entry.bundleId && labels.bundles) {
        bundleId = entry.bundleId;
        bundleName = bundleLabel(entry.bundleId);
      } else {
        bundleId = null;
        bundleName = "";
      }
      renderBundleBar();
      input.value = entry.query;
      input.focus();
      void run();
    };

    // 常用里的文本用 span：拖动要从文本上起手，button 会吞掉 dragstart
    const textEl = document.createElement(section === "pinned" ? "span" : "button");
    textEl.className = "chip-text";
    textEl.textContent = text;
    textEl.title = text;
    if (section === "pinned") {
      textEl.addEventListener("click", replay);
    } else {
      (textEl as HTMLButtonElement).type = "button";
      textEl.addEventListener("mousedown", (event) => {
        event.preventDefault();
        replay();
      });
    }

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "chip-remove";
    remove.textContent = "×";
    remove.title = section === "pinned" ? labels.unpin : labels.remove;
    remove.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (section === "pinned") {
        // 常用里的 ×：只是移回最近搜索，不是删掉
        void post({ type: "ldcn:unpin-search", query: raw, instanceId });
        pinnedSearches = pinnedSearches.filter((item) => item !== raw);
        recentSearches = [raw, ...recentSearches.filter((item) => item !== raw)];
      } else {
        void post({ type: "ldcn:remove-search", query: raw, instanceId });
        recentSearches = recentSearches.filter((item) => item !== raw);
        pinnedSearches = pinnedSearches.filter((item) => item !== raw);
      }
      renderChips();
      syncState();
    });

    if (section === "pinned") {
      wrap.append(textEl, remove);
      return wrap;
    }

    const star = document.createElement("button");
    star.type = "button";
    star.className = "chip-star";
    star.textContent = "☆";
    star.title = labels.pin;
    star.setAttribute("aria-label", star.title);
    star.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      // 新人加在常用列表末尾，常用内部的顺序完全由用户拖动决定
      void post({ type: "ldcn:pin-search", query: raw, instanceId });
      recentSearches = recentSearches.filter((item) => item !== raw);
      pinnedSearches = [...pinnedSearches.filter((item) => item !== raw), raw];
      renderChips();
      syncState();
    });

    wrap.append(star, textEl, remove);
    return wrap;
  };

  /** 清掉落点提示线 */
  const clearDropMarkers = (list: HTMLElement) => {
    list.querySelectorAll<HTMLElement>(".chip").forEach((chip) => {
      chip.classList.remove("drop-before", "drop-after");
    });
  };

  /** 只在目标条目的左/右画一条内侧竖线，不移动 DOM、不挤动布局 */
  const paintDropMarker = (list: HTMLElement, chip: HTMLElement | undefined, after: boolean) => {
    clearDropMarkers(list);
    if (!chip) return;
    chip.classList.add(after ? "drop-after" : "drop-before");
  };

  /** 把拖动结果写进状态并落盘，然后按新顺序重绘 */
  const commitPinnedDrag = () => {
    if (dragIndex === null || dropAt === null) return;
    const from = dragIndex;
    // dropAt 是「插到第几个位置之前」，往后拖时源项已经被拿走一格
    const to = dropAt > from ? dropAt - 1 : dropAt;
    dragIndex = null;
    dropAt = null;
    if (to === from) {
      renderChips();
      return;
    }
    const next = [...pinnedSearches];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    pinnedSearches = next;
    void post({ type: "ldcn:reorder-pinned", order: next, instanceId });
    renderChips();
    syncState();
  };

  /** 搜索历史：常用（星标）在上，最近在下；两段都能点、都能删 */
  const renderChips = () => {
    if (mode !== "recent" || (!pinnedSearches.length && !recentSearches.length)) {
      chipsBox.hidden = true;
      chipsBox.innerHTML = "";
      return;
    }
    chipsBox.hidden = false;
    chipsBox.innerHTML = "";

    /** 一段 = 标题 + 内容，段内 6px、段间 12px，由 CSS 的 gap 统一控制 */
    const makeGroup = (...nodes: HTMLElement[]) => {
      const group = document.createElement("div");
      group.className = "chips-group";
      group.append(...nodes);
      return group;
    };

    // 「常用搜索」这一段的标题：标题前放一个空心星星，和最近搜索里的 ☆ 呼应
    const head = document.createElement("div");
    head.className = "chips-head";
    const titleWrap = document.createElement("span");
    titleWrap.className = "chips-head-title";
    const headStar = document.createElement("span");
    headStar.className = "chips-head-star";
    headStar.textContent = "☆";
    headStar.setAttribute("aria-hidden", "true");
    const title = document.createElement("span");
    title.textContent = labels.pinned;
    titleWrap.append(headStar, title);
    head.append(titleWrap);
    // 有内容才提「拖拽可排序」：空的时候没有可拖的东西；关了帮助也不显示
    if (pinnedSearches.length && helpVisible) {
      const dragHint = document.createElement("span");
      dragHint.className = "chips-head-hint";
      dragHint.textContent = labels.pinnedDragHint;
      head.append(dragHint);
    }

    if (!pinnedSearches.length) {
      if (helpVisible) {
        // 有「最近搜索」但没有常用：这里给引导语，而不是整段消失。
        // 文案里的 {star} 换成真正的星星图标，而不是写「空心星星」四个字。
        const empty = document.createElement("div");
        empty.className = "chips-empty";
        const [before, after] = labels.pinnedEmpty.split("{star}");
        if (after === undefined) {
          empty.textContent = labels.pinnedEmpty;
        } else {
          const star = document.createElement("span");
          star.className = "chips-empty-star";
          star.textContent = "☆";
          star.setAttribute("aria-hidden", "true");
          empty.append(document.createTextNode(before), star, document.createTextNode(after));
        }
        chipsBox.append(makeGroup(head, empty));
      }
      // 帮助关掉且没有常用：整段不画——只留一个空标题反而更碍眼
    } else {
      const list = document.createElement("div");
      list.className = "chips chips-pinned";
      const chips = pinnedSearches.map((raw) => createSearchChip(raw, "pinned"));
      chips.forEach((chip, index) => {
        // 常用搜索的顺序完全手动：这里只负责把拖动结果落到状态和存储
        chip.draggable = true;
        chip.addEventListener("dragstart", (event) => {
          dragIndex = index;
          dropAt = null;
          chip.classList.add("is-dragging");
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = "move";
            // Firefox 必须写点数据才允许 drop
            event.dataTransfer.setData("text/plain", String(index));
          }
        });
        chip.addEventListener("dragend", () => {
          chip.classList.remove("is-dragging");
          clearDropMarkers(list);
          dragIndex = null;
          dropAt = null;
        });
        chip.addEventListener("dragover", (event) => {
          if (dragIndex === null) return;
          event.preventDefault();
          const rect = chip.getBoundingClientRect();
          const after = event.clientX > rect.left + rect.width / 2;
          dropAt = index + (after ? 1 : 0);
          paintDropMarker(list, chip, after);
        });
        chip.addEventListener("drop", (event) => {
          event.preventDefault();
          commitPinnedDrag();
        });
        list.append(chip);
      });

      // 拖到最后一个条目之后的空白处 = 放到末尾；中间的空隙交给各条目的 dragover
      list.addEventListener("dragover", (event) => {
        if (dragIndex === null || event.target !== list) return;
        const last = chips[chips.length - 1];
        if (!last) return;
        const rect = last.getBoundingClientRect();
        const past = event.clientY > rect.bottom || event.clientX > rect.right;
        if (!past) return;
        event.preventDefault();
        dropAt = pinnedSearches.length;
        paintDropMarker(list, last, true);
      });
      list.addEventListener("drop", (event) => {
        if (dragIndex === null) return;
        event.preventDefault();
        commitPinnedDrag();
      });

      chipsBox.append(makeGroup(head, list));
    }

    if (recentSearches.length) {
      const head = document.createElement("div");
      head.className = "chips-head";
      const title = document.createElement("span");
      title.textContent = labels.searches;
      const clear = document.createElement("button");
      clear.type = "button";
      clear.className = "clear-all";
      clear.textContent = labels.clearAll;
      clear.addEventListener("mousedown", (event) => {
        event.preventDefault();
        event.stopPropagation();
        // 只清「最近」，常用是用户自己挑的，不能被顺带清掉
        void post({ type: "ldcn:clear-searches", instanceId });
        recentSearches = [];
        renderChips();
        syncState();
      });
      head.append(title, clear);

      const list = document.createElement("div");
      list.className = "chips";
      for (const raw of recentSearches) list.append(createSearchChip(raw, "recent"));
      chipsBox.append(makeGroup(head, list));
    }
  };

  /** 分类状态条：让「现在搜的是哪个分类」始终可见，右侧 × 取消 */
  const renderBundleBar = () => {
    if (!bundleId || !labels.bundles) {
      bundleBar.hidden = true;
      bundleBar.innerHTML = "";
      return;
    }
    bundleBar.hidden = false;
    bundleBar.innerHTML = "";

    const label = document.createElement("span");
    label.className = "bundle-prefix";
    label.textContent = labels.inBundle;

    const name = document.createElement("span");
    name.className = "bundle-name";
    // 名字一律按 id 现查：列表/缓存里有就用最新的，手上那份旧名字只当兜底
    const display = bundleId ? bundleLabel(bundleId, bundleName) : "";
    name.textContent = display;
    name.title = display;

    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "bundle-clear";
    clear.textContent = "×";
    clear.title = labels.remove;
    clear.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      bundleId = null;
      bundleName = "";
      renderBundleBar();
      void run();
    });

    bundleBar.append(label, name, clear);
  };

  /** 清空「最近打开」：只清本地记录 */
  const clearOpened = () => {
    void post({ type: "ldcn:clear-opened" });
    openedCount = 0;
    results = [];
    sections = [];
    render();
    syncState();
  };

  /** 分区标题：右侧可带「全部清除」 */
  const createSectionTitle = (title: string, onClear?: () => void) => {
    const row = document.createElement("div");
    row.className = "section-title";
    const label = document.createElement("span");
    label.textContent = title;
    row.append(label);
    if (onClear) {
      const clear = document.createElement("button");
      clear.type = "button";
      clear.className = "clear-all";
      clear.textContent = labels.clearAll;
      clear.addEventListener("mousedown", (event) => {
        event.preventDefault();
        event.stopPropagation();
        onClear();
      });
      row.append(clear);
    }
    return row;
  };

  const renderSuggest = () => {
    if (!suggestions.length) {
      suggestBox.hidden = true;
      suggestBox.innerHTML = "";
      body.hidden = false;
      updateFooterHint();
      return;
    }
    suggestBox.hidden = false;
    // 联想期间先藏起结果列表：两套列表同时出现会挤高度，方向键也说不清归谁
    body.hidden = true;
    suggestBox.innerHTML = "";
    suggestions.forEach((item, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `suggest-item${index === suggestIndex ? " is-active" : ""}`;
      const tag = document.createElement("span");
      if (item.kind === "tag") {
        tag.className = "suggest-tag";
        tag.textContent = `#${item.value}`;
      } else if (item.kind === "bundle") {
        tag.className = "suggest-bundle";
        // 层级用缩进表达，父链在右侧小字里补全
        tag.style.paddingLeft = `${item.item.depth * 12}px`;
        tag.textContent = item.item.icon ? `${item.item.icon} ${item.item.name}` : item.item.name;
      } else if (item.kind === "presence") {
        tag.className = "suggest-field";
        tag.textContent = `${item.sign}${item.value}`;
      } else {
        tag.className = "suggest-field";
        tag.textContent = `${item.value}:`;
      }
      button.append(tag);
      if (item.kind === "field" || item.kind === "presence") {
        const label = document.createElement("span");
        label.className = "suggest-label";
        label.textContent = item.label;
        button.append(label);
      } else if (item.kind === "bundle") {
        const parentPath = item.item.path.split(" / ").slice(0, -1).join(" / ");
        // 只补父路径；分组与否不再额外写「分组」，避免每行都多一个标签
        const hint = parentPath;
        if (hint) {
          const label = document.createElement("span");
          label.className = "suggest-label";
          label.textContent = hint;
          button.append(label);
        }
      }
      if (index === suggestIndex) {
        const key = document.createElement("kbd");
        key.className = "suggest-key";
        key.textContent = "Enter";
        button.append(key);
      }
      button.addEventListener("mousedown", (event) => {
        event.preventDefault();
        applySuggestion(item);
      });
      suggestBox.append(button);
    });

    // 键盘移动时候选保持在视野内（手动算，scrollIntoView 在 shadow 里不可靠）
    const activeItem = suggestBox.querySelector<HTMLElement>(".suggest-item.is-active");
    if (activeItem) {
      const boxRect = suggestBox.getBoundingClientRect();
      const itemRect = activeItem.getBoundingClientRect();
      if (itemRect.top < boxRect.top) {
        suggestBox.scrollTop -= boxRect.top - itemRect.top;
      } else if (itemRect.bottom > boxRect.bottom) {
        suggestBox.scrollTop += itemRect.bottom - boxRect.bottom;
      }
    }
    updateFooterHint();
  };

  /** 补全：标签补成 `#tag `，字段补成 `/field:`（后面等用户输入值） */
  const applySuggestion = (item: SuggestItem) => {
    const value = input.value;
    if (item.kind === "bundle") {
      if (!labels.bundles) return;
      // 选中分类：把 ~ 连同后面输入的一半一起撤掉，分类本身作为独立筛选条件
      const match = BUNDLE_TRIGGER.exec(value);
      input.value = (match ? value.slice(0, match.index) : value).replace(/\s+$/, "");
      bundleId = item.item.id;
      bundleName = item.item.path || item.item.name;
      renderBundleBar();
      input.focus();
      suggestions = [];
      renderSuggest();
      void run();
      return;
    }

    if (item.kind === "tag") {
      const match = /#([^\s#]*)$/.exec(value);
      if (!match) return;
      input.value = `${value.slice(0, match.index)}#${item.value} `;
      input.focus();
      suggestions = [];
      renderSuggest();
      void run();
      return;
    }

    if (item.kind === "presence") {
      if (!labels.presenceSyntax) return;
      const match = /(^|\s)([+-])([A-Za-z_]*)$/.exec(value);
      if (!match) return;
      const start = value.length - match[2].length - match[3].length;
      input.value = `${value.slice(0, start)}${match[2]}${item.value} `;
      input.focus();
      suggestions = [];
      renderSuggest();
      void run();
      return;
    }

    if (!labels.fieldSyntax) return;
    const match = /\/([A-Za-z]*)$/.exec(value);
    if (!match) return;
    // "/" 只是唤出列表的触发符，落地的条件里不带它
    input.value = `${value.slice(0, match.index)}${item.value}:`;
    input.focus();
    suggestions = [];
    // 选中的这一刻就算「最近使用」，不管后面这句搜索跑不跑
    void post({ type: "ldcn:field-used", field: item.value });
    fieldList = [];
    renderSuggest();
  };

  const loadMore = async () => {
    const query = input.value.trim();
    if ((!query && !bundleId) || !hasMore || loadingMore) return;
    loadingMore = true;
    const id = requestId;
    const page = await post<SearchPage>({
      type: "ldcn:search",
      query,
      instanceId,
      bundleId,
      offset: offset + results.length,
    });
    if (id !== requestId) {
      loadingMore = false;
      return;
    }
    const fresh = page?.items ?? [];
    const from = results.length;
    results = [...results, ...fresh];
    hasMore = Boolean(page?.hasMore) && fresh.length > 0;
    loadingMore = false;
    appendRows(from);
    syncState();
  };

  const run = async () => {
    const query = input.value.trim();
    const id = ++requestId;

    // 别让打字时排队的联想请求在搜索之后再冒出候选
    if (suggestTimer) window.clearTimeout(suggestTimer);
    if (query) {
      suggestions = [];
      renderSuggest();
    }
    offset = 0;
    hasMore = false;
    // 实例不支持分类时，远端状态或旧历史可能还带着 bundleId，不能让 UI 显示假筛选。
    if (!labels.bundles) {
      bundleId = null;
      bundleName = "";
    }
    // 选中分类时，即使输入框是空的也算「在搜索」：结果就是该分类下的书签
    mode = query || bundleId ? "search" : "recent";
    lastQuery = query;
    renderBundleBar();

    // 已有结果就让它留着，等新结果回来再替换，避免闪一下白屏
    if (labels.loading && !results.length) {
      body.innerHTML = `<div class="empty">${labels.loading}</div>`;
    }

    if (mode === "recent") {
      const [opened, searches, pinned] = await Promise.all([
        post<Array<ResultItem & { at?: number }>>({
          type: "ldcn:recent-opened",
          instanceId,
        }),
        post<string[]>({ type: "ldcn:recent-searches", instanceId }),
        post<string[]>({ type: "ldcn:pinned-searches", instanceId }),
      ]);
      if (id !== requestId) return;

      results = (opened ?? []).map((item) => ({
        title: item.title || item.url,
        url: item.url,
        tags: item.tags ?? "",
        favicon: item.favicon ?? null,
      }));
      openedCount = results.length;
      sections = results.length
        ? [{ title: labels.opened, from: 0, clear: "opened" as const }]
        : [];
      hasMore = false;
      activeIndex = 0;
      recentSearches = searches ?? [];
      pinnedSearches = pinned ?? [];
      render();
      // 历史里带 ~id 的要先拿到过滤器列表才能把 id 换成名字
      if ([...recentSearches, ...pinnedSearches].some((item) => parseRecentSearch(item).bundleId)) {
        await ensureBundles();
        if (id !== requestId) return;
      }
      renderChips();
      pending = false;
      syncState();
      return;
    }

    sections = [];
    const page = await post<SearchPage>({
      type: "ldcn:search",
      query,
      instanceId,
      bundleId,
      offset: 0,
    });
    if (id !== requestId) return;
    results = page?.items ?? [];
    hasMore = Boolean(page?.hasMore);
    activeIndex = 0;
    render();
    // 等新结果落地后再收起 chips，避免点击历史搜索时"闪一下"
    renderChips();
    pending = false;
    syncState();
    // 回车/进入过滤器都算一次真实搜索：带过滤器时记成 `~<id> 关键词`
    void post({ type: "ldcn:record-search", query, bundleId, instanceId });
  };

  /** 正在应用其它标签页的状态：此时不要再把自己的状态广播回去 */
  let applyingRemote = false;
  let syncTimer: number | undefined;

  const snapshotState = (): SearchSessionState => ({
    instanceId,
    inputValue: input.value,
    lastQuery,
    pending,
    mode,
    bundleId,
    // 同步给别的标签页的必须是名字，不能是把 id 当名字传过去
    bundleName: bundleId ? bundleLabel(bundleId, bundleName) : "",
    results: results.map(({ title, url, tags, favicon }) => ({
      title,
      url,
      tags,
      favicon,
    })),
    sections: sections.map(({ title, from, clear }) => ({ title, from, clear })),
    openedCount,
    hasMore,
    activeIndex,
    pinnedSearches: [...pinnedSearches],
    recentSearches: [...recentSearches],
  });

  const syncState = () => {
    if (applyingRemote || !host.isConnected) return;
    void post({ type: "ldcn:search-session-update", state: snapshotState() });
  };

  const scheduleSync = (delay = 0) => {
    if (applyingRemote || !host.isConnected) return;
    if (syncTimer) window.clearTimeout(syncTimer);
    syncTimer = window.setTimeout(() => {
      syncTimer = undefined;
      syncState();
    }, delay);
  };

  /** 另一个标签页的状态更新：只渲染，不再回写，避免来回广播 */
  const applyRemoteState = (state: SearchSessionState) => {
    applyingRemote = true;
    try {
      // 远端状态优先：作废本地还在飞的请求，避免晚到的响应把共享状态覆盖回去。
      requestId += 1;
      loadingMore = false;
      if (suggestTimer) window.clearTimeout(suggestTimer);
      const selection = input.selectionStart ?? input.value.length;
      input.value = state.inputValue;
      if (document.activeElement === input) {
        const end = Math.min(selection, input.value.length);
        input.setSelectionRange(end, end);
      }
      instanceId = state.instanceId;
      if ([...picker.options].some((option) => option.value === instanceId)) {
        picker.value = instanceId;
      }
      lastQuery = state.lastQuery;
      pending = Boolean(state.pending);
      mode = state.mode;
      bundleId = labels.bundles ? state.bundleId : null;
      // 远端状态可能来自还没拿到列表的标签页（名字是 id 串），这里按 id 重新解析一次
      bundleName = "";
      if (bundleId) {
        bundleName = resolveBundleLabel(bundleId, {
          flat: bundleList,
          cache: labels.bundleNames,
          fallback: state.bundleName,
        });
      }
      results = state.results.map(({ title, url, tags, favicon }) => ({
        title,
        url,
        tags,
        favicon,
      }));
      sections = state.sections.map(({ title, from, clear }) => ({ title, from, clear }));
      openedCount = state.openedCount;
      hasMore = Boolean(state.hasMore);
      activeIndex = Math.min(Math.max(0, state.activeIndex), Math.max(0, results.length - 1));
      pinnedSearches = [...state.pinnedSearches];
      recentSearches = [...state.recentSearches];
      suggestions = [];
      suggestBox.hidden = true;
      suggestBox.innerHTML = "";
      body.hidden = false;
      renderBundleBar();

      if (pending) {
        chipsBox.hidden = true;
        body.innerHTML = "";
        if (helpVisible && input.value.trim()) {
          const hint = document.createElement("div");
          hint.className = "empty-state";
          hint.textContent = labels.pendingHint;
          body.append(hint);
        }
        updateFooterHint();
      } else {
        render();
        renderChips();
      }
    } finally {
      applyingRemote = false;
    }
  };

  const closeFromRemote = () => {
    requestId += 1;
    loadingMore = false;
    if (suggestTimer) window.clearTimeout(suggestTimer);
    stopSyncListener();
    host.remove();
  };

  const onSessionEvent = (message: SearchSessionEvent | OverlayCommandEvent | undefined) => {
    if (!message || !host.isConnected) return;
    if (message.type === "ldcn:search-session-sync") {
      applyRemoteState(message.state);
      return;
    }
    if (message.type === "ldcn:search-session-close") closeFromRemote();
    // 停在搜索专用页上再按一次快捷键：收起搜索（那个临时页会自己关掉）
    if (message.type === "ldcn:overlay-toggle") close();
  };

  /** 关闭浮层时把 background 广播监听也摘掉，避免旧闭包继续收消息 */
  const stopSyncListener = () => {
    chrome.runtime.onMessage.removeListener(onSessionEvent);
  };

  // 中文输入法：候选词上按回车是「选词」，不能当成「打开结果」
  let composing = false;
  input.addEventListener("compositionstart", () => {
    composing = true;
  });
  input.addEventListener("compositionend", () => {
    // Safari 会在 compositionend 之后才派发 keydown，延后一拍再复位
    window.setTimeout(() => {
      composing = false;
    }, 0);
  });

  // 实例下拉：只影响这个浮层，选择会记住（配置里的 searchInstanceId）
  if (labels.instances.length > 1) {
    picker.replaceChildren();
    for (const item of labels.instances) {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = item.name;
      option.selected = item.id === instanceId;
      picker.append(option);
    }
    picker.addEventListener("change", () => {
      const requested = picker.value;
      instanceId = requested;
      // 过滤器 id 和名字都是按实例来的，换实例就得一起作废
      bundleId = null;
      bundleName = "";
      bundleList = [];
      labels.bundleNames = {};
      renderBundleBar();

      void (async () => {
        // 先落盘新的搜索实例，再重新取配置；顺序反了会继续读到上一个实例的能力。
        await post({ type: "ldcn:set-search-instance", instanceId: requested });
        const next = await post<OverlayLabels>({ type: "ldcn:overlay-config" });
        // 用户在请求期间又切了别的实例，旧响应直接丢掉
        if (!next || requested !== instanceId) return;

        labels.bundles = next.bundles;
        labels.bundleNames = next.bundleNames ?? {};
        labels.fieldSyntax = next.fieldSyntax;
        labels.presenceSyntax = next.presenceSyntax;
        labels.presence = next.presence ?? [];
        labels.syntaxHint = next.syntaxHint;
        suggestions = [];
        renderSuggest();
        render();

        await run();
        // 搜索期间用户又切了别的实例时，不要再拿旧实例的能力刷新联想
        if (requested !== instanceId) return;
        // run() 会清掉输入中的联想，这里按当前输入重新触发一次，
        // 让 /、+、-、~ 立刻以新实例的能力出现，不用关掉浮层再开。
        input.dispatchEvent(new Event("input"));
      })();
    });
  } else {
    picker.remove();
  }

  /**
   * 输入变了但还没回车：清掉旧列表即可，不再回显输入框里的词
   *（底部的操作提示已经写了「回车搜索」）。
   */
  const showPendingHint = () => {
    const query = input.value.trim();
    if (!query) {
      pending = true;
      void run();
      return;
    }
    if (query === lastQuery) {
      pending = false;
      return;
    }
    pending = true;
    chipsBox.hidden = true;
    body.innerHTML = "";
    // 帮助关掉时「按 Enter 搜索」也一并隐藏，结果区保持空白（高度自然收掉）
    if (!helpVisible) {
      updateFooterHint();
      return;
    }
    const state = document.createElement("div");
    state.className = "empty-state";
    state.textContent = labels.pendingHint;
    body.append(state);
    updateFooterHint();
  };

  input.addEventListener("input", () => {
    showPendingHint();
    // 跨标签页同步输入中的文本；等一小会儿合并连续按键
    scheduleSync(80);

    // 光标前是 #xxx / /xxx 就弹候选（标签 / 字段条件）
    if (suggestTimer) window.clearTimeout(suggestTimer);
    suggestTimer = window.setTimeout(async () => {
      const value = input.value;

      // + / - 存在性条件：只认词首（前面是行首或空白），a+b 不触发
      const presence = labels.presenceSyntax ? /(^|\s)([+-])([A-Za-z_]*)$/.exec(value) : null;
      if (presence) {
        const prefix = presence[3].toLowerCase();
        suggestions = (labels.presence ?? [])
          .filter(
            (item) =>
              !prefix ||
              item.name.startsWith(prefix) ||
              item.label.toLowerCase().startsWith(prefix),
          )
          .map((item) => ({
            kind: "presence" as const,
            sign: presence[2] as "+" | "-",
            value: item.name,
            label: item.label,
          }));
        suggestIndex = 0;
        renderSuggest();
        return;
      }

      const slash = labels.fieldSyntax ? /\/([A-Za-z]*)$/.exec(value) : null;
      if (slash && !/#([^\s#]*)$/.test(value)) {
        const prefix = slash[1].toLowerCase();
        fieldList =
          (await post<Array<{ field: string; label: string }>>({
            type: "ldcn:field-list",
          })) ?? [];
        // 期间又改了输入就不再展示
        if (!/\/([A-Za-z]*)$/.test(input.value)) return;
        suggestions = fieldList
          .filter((item) => item.field.startsWith(prefix))
          .map((item) => ({ kind: "field" as const, value: item.field, label: item.label }));
        suggestIndex = 0;
        renderSuggest();
        return;
      }

      const match = /#([^\s#]*)$/.exec(value);
      const tilde = BUNDLE_TRIGGER.exec(value);
      // / 唤出字段条件，~ 唤出分类列表；实例不支持时不弹候选
      if (labels.bundles && tilde && !match) {
        const word = tilde[1].toLowerCase();
        await ensureBundles();
        // 期间又改了输入就不再展示
        if (!BUNDLE_TRIGGER.test(input.value)) return;
        suggestions = bundleList
          .filter(
            (item) =>
              !word ||
              item.name.toLowerCase().includes(word) ||
              item.path.toLowerCase().includes(word),
          )
          .map((item) => ({ kind: "bundle" as const, item }));
        suggestIndex = 0;
        renderSuggest();
        return;
      }

      if (!match) {
        suggestions = [];
        renderSuggest();
        return;
      }
      const found =
        (await post<string[]>({
          type: "ldcn:tag-suggest",
          word: match[1],
          instanceId,
        })) ?? [];
      // 期间又改了输入就不再展示
      if (!/#([^\s#]*)$/.test(input.value)) return;
      suggestions = found.map((name) => ({ kind: "tag" as const, value: name }));
      suggestIndex = 0;
      renderSuggest();
    }, 120);
  });

  // 鼠标划过：把「选中」挪过去，而不是再叠加一份 hover 高亮
  suggestBox.addEventListener("mousemove", (event) => {
    if (Date.now() - lastKeyNavAt < 400) return;
    const row = (event.target as HTMLElement | null)?.closest<HTMLElement>(".suggest-item");
    if (!row) return;
    const index = [...suggestBox.querySelectorAll(".suggest-item")].indexOf(row);
    if (index >= 0 && index !== suggestIndex) {
      suggestIndex = index;
      paintSuggestActive(false);
    }
  });

  body.addEventListener("mousemove", (event) => {
    if (Date.now() - lastKeyNavAt < 400) return;
    const row = (event.target as HTMLElement | null)?.closest<HTMLElement>(".item");
    if (!row) return;
    const index = [...body.querySelectorAll(".item")].indexOf(row);
    if (index >= 0 && index !== activeIndex) {
      activeIndex = index;
      paintResultActive(false);
      scheduleSync(0);
    }
  });

  body.addEventListener("scroll", () => {
    if (body.scrollTop + body.clientHeight >= body.scrollHeight - 80) void loadMore();
  });

  backdrop.addEventListener("mousedown", (event) => {
    if (event.target === backdrop) close();
  });

  // 页面自己的全局快捷键是挂在 document 上的，
  // shadow DOM 里的按键会冒泡出去、而 e.target 被重定向成 host（不是 input），
  // 站点就以为「焦点不在输入框里」而触发单键快捷键。这里在 host 上截停冒泡。
  for (const type of ["keydown", "keypress", "keyup"] as const) {
    host.addEventListener(type, (event) => event.stopPropagation());
  }

  // 浮层覆盖页面时，滚轮只允许滚动内部列表；到顶/到底或没有可滚动内容时
  // 吃掉事件，避免滚动链传到下面的网页。CSS 的 overscroll-behavior 是第二层保险。
  host.addEventListener(
    "wheel",
    (event) => {
      event.stopPropagation();
      const scroller = event
        .composedPath()
        .find(
          (node): node is HTMLElement =>
            node instanceof HTMLElement &&
            (node.classList.contains("results") ||
              node.classList.contains("suggest") ||
              node.classList.contains("chips-block")),
        );
      if (!scroller) {
        event.preventDefault();
        return;
      }
      const atTop = scroller.scrollTop <= 0;
      const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
      const canScroll = scroller.scrollHeight > scroller.clientHeight + 1;
      if (!canScroll || (event.deltaY < 0 && atTop) || (event.deltaY > 0 && atBottom)) {
        event.preventDefault();
      }
    },
    { passive: false },
  );

  /**
   * 关闭浮层后，触发关闭的那次按键还会有一个 keyup 落回页面
   * （Esc 关闭、Enter 打开结果都会这样），这里补一个短命拦截把它吃掉。
   */
  const swallowNextKeyup = () => {
    const swallow = (upEvent: KeyboardEvent) => {
      upEvent.preventDefault();
      upEvent.stopPropagation();
      document.removeEventListener("keyup", swallow, true);
    };
    document.addEventListener("keyup", swallow, true);
    window.setTimeout(() => document.removeEventListener("keyup", swallow, true), 400);
  };

  const closeByKey = () => {
    swallowNextKeyup();
    close();
  };

  /**
   * 所有按键统一在 host 的捕获阶段处理：焦点在输入框、结果行、实例下拉都能用同一套键位，
   * 顺带截停冒泡，不让页面自己的单键快捷键接走。
   * 页面若在 window/document 的捕获阶段监听，我们拦不住（那会先于这里执行）——
   * 要拦只能自己转发按键，会牺牲输入法，不做。
   */
  host.addEventListener(
    "keydown",
    (event) => {
      // 输入法组词期间不处理（含 Safari 的 keyCode 229）
      if (composing || event.isComposing || event.keyCode === 229) return;

      const stop = () => {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
      };

      if (event.key === "Escape") {
        stop();
        // 逐级退出：先收联想 → 再清空输入回到最近页 → 最后关浮层
        if (!suggestBox.hidden && suggestions.length) {
          suggestions = [];
          renderSuggest();
          return;
        }
        if (input.value) {
          // Esc 先清空输入、回到最近页；清空后关闭浮层，暂存的搜索也一并作废。
          input.value = "";
          lastQuery = "";
          suggestions = [];
          renderSuggest();
          void run();
          return;
        }
        // 输入已经空了：还停在某个分类里就先退分类，再按一次才关浮层
        if (bundleId) {
          bundleId = null;
          bundleName = "";
          renderBundleBar();
          void run();
          return;
        }
        closeByKey();
        return;
      }

      // 联想下拉打开时，方向键/回车先服务于它
      if (!suggestBox.hidden && suggestions.length) {
        if (event.key === "ArrowDown") {
          stop();
          suggestIndex = (suggestIndex + 1) % suggestions.length;
          lastKeyNavAt = Date.now();
          paintSuggestActive(true);
          return;
        }
        if (event.key === "ArrowUp") {
          stop();
          suggestIndex = (suggestIndex - 1 + suggestions.length) % suggestions.length;
          lastKeyNavAt = Date.now();
          paintSuggestActive(true);
          return;
        }
        // Enter 补全（Tab 也保留）；搜索时若想用原始关键词，先 Esc 收起候选
        if (event.key === "Enter" || event.key === "Tab") {
          stop();
          applySuggestion(suggestions[suggestIndex]);
          return;
        }
      }

      if (event.key === "ArrowDown") {
        stop();
        if (!results.length) return;
        if (activeIndex === results.length - 1 && hasMore) {
          void loadMore();
          return;
        }
        activeIndex = (activeIndex + 1) % results.length;
        lastKeyNavAt = Date.now();
        paintResultActive(true);
        scheduleSync(0);
        return;
      }

      if (event.key === "ArrowUp") {
        stop();
        if (!results.length) return;
        activeIndex = (activeIndex - 1 + results.length) % results.length;
        lastKeyNavAt = Date.now();
        paintResultActive(true);
        scheduleSync(0);
        return;
      }

      if (event.key === "Enter") {
        stop();
        // 输入框里的词还没搜过 → 先搜索；已经搜过 → 打开当前选中项
        if (input.value.trim() !== lastQuery) {
          // 回车是"搜索"，顺手收起标签联想
          suggestions = [];
          renderSuggest();
          void run();
          return;
        }
        open(results[activeIndex]);
      }
    },
    true,
  );

  host.addEventListener(CLOSE_EVENT, () => close());

  /** 把「帮助可见性」应用到各处：placeholder、底部提示、占位框与空态引导 */
  const applyHelp = () => {
    input.placeholder = helpVisible ? labels.placeholder : "";
    hintEl.hidden = !helpVisible;
    helpToggle.classList.toggle("is-off", !helpVisible);
    helpToggle.setAttribute("aria-pressed", helpVisible ? "true" : "false");
    // 两态各说各的：开启时告诉用户点了会隐藏，隐藏时告诉用户点了会回来
    const tip = helpVisible ? labels.hideHelp : labels.showHelp;
    helpToggle.title = tip;
    helpToggle.setAttribute("aria-label", tip);
  };

  helpToggle.addEventListener("click", (event) => {
    event.preventDefault();
    helpVisible = !helpVisible;
    // 记住选择，下次开浮层保持同样状态
    void post({ type: "ldcn:help-hidden", hidden: !helpVisible });
    applyHelp();
    input.focus();
    render();
    renderChips();
  });

  applyHelp();
  // 先监听 background 的广播，再请求打开：这样在「另一个标签页已经开着」时，
  // 后续的输入、结果和关闭动作都能实时同步过来。
  chrome.runtime.onMessage.addListener(onSessionEvent);
  document.documentElement.appendChild(host);
  input.focus();
  // 先把过滤器列表拉起来：历史 chip 和过滤器栏里的 `~<id>` 要立刻换成名字，
  // 恢复的会话状态里也可能带着上一次的过滤器，不能等用户再搜一次才去取。
  void ensureBundles();
  const initial = await post<SearchSessionState | null>({ type: "ldcn:search-session-open" });
  if (!host.isConnected) return;
  if (initial && Array.isArray(initial.results)) applyRemoteState(initial);
  else void run();
}

void toggleOverlay();

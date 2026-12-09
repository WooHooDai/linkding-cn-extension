import { LitElement, html, nothing } from "lit";
import { ApiError, LinkdingApi } from "../core/api.js";
import { apiFor, probeCapabilities } from "../core/capabilities.js";
import {
  activeInstance,
  usableInstances,
  isInstanceConfigured,
  loadConfig,
  saveConfig,
  type ExtensionConfig,
  type Instance,
} from "../core/config.js";
import {
  applyAutoTags,
  buildPayload,
  hasCompletePageMetadata,
  mergePageMetadata,
  mergeTagNames,
  previewDraft,
  removeTagNames,
  resolveAutoTags,
  validateUrl,
  type Draft,
} from "../core/draft.js";
import { parseTagInput } from "../core/kernel.js";
import { clearCachedCheck, readCachedCheck, writeCachedCheck } from "../core/metadata-cache.js";
import { classifyPage, type PageSupport } from "../core/page.js";
import {
  BADGE_COLOR,
  BADGE_TEXT,
  capturePage,
  closeWindow,
  getActiveTab,
  setBadge,
  takePanelNotice,
  takePendingPanel,
} from "../core/platform.js";
import { browser, requestHostPermission } from "../core/storage.js";
import { loadTags } from "../core/tags.js";
import { applyTheme } from "../core/theme.js";
import type { Bookmark, Capabilities, CheckResponse, PageMetadata, Tag } from "../core/types.js";
import { errorMessage, resolveLang, t, type Lang } from "../i18n/index.js";
import { icons } from "./icons.js";
import "./tag-input.js";

/** 新建书签的初始状态，来自扩展设置 */
interface InstanceDefaults {
  unread: boolean;
  shared: boolean;
}

interface LatestSnapshot {
  id: number;
  url: string;
}

interface Model {
  lang: Lang;
  loaded: boolean;
  needsSetup: boolean;
  saving: boolean;
  savedAt: number;
  /** 已收藏页面的手动快照正在后台抓取/上传 */
  snapshotting: boolean;
  error: string;
  permissionMissing: boolean;
  /** 静默收藏/后台快照失败带来的提示；不当成保存错误，只做信息展示 */
  notice: string;
  existing: Bookmark | null;
  /** 已收藏条目的最新快照；null 表示接口确认过没有 */
  latestSnapshot: LatestSnapshot | null;
  /** 书签存在但被移入回收站：展示恢复入口，不让直接编辑保存 */
  trashed: boolean;
  /** 服务端说 URL 已收藏，但按 URL 搜索无法精确定位条目：禁止保存，避免覆盖别的书签 */
  existingUnknown: boolean;
  capabilities: Capabilities | null;
  defaults: InstanceDefaults;
  tags: Tag[];
  draft: Draft;
  autoTags: string[];
  autoApplied: string[];
  excluded: string[];
  deleteConfirm: boolean;
  /** 标签的「显示态 / 编辑态」，与书签详情弹窗一致：默认显示 #tag，点一下才编辑 */
  tagEditing: boolean;
  urlLoading: boolean;
  /** favicon 候选的下标：依次尝试浏览器缓存 → 实例端点 → 通用图标 */
  faviconIndex: number;
  support: PageSupport;
  instances: Instance[];
  activeInstanceId: string;
  /** 有实例，但全被禁用了 */
  allDisabled: boolean;
  tabId?: number;
  /** 当前标签页的实际 URL；用于判断 SingleFile 抓的是不是用户要保存的页面 */
  pageUrl?: string;
}

const emptyDraft = (): Draft => ({
  url: "",
  title: "",
  description: "",
  notes: "",
  author: "",
  previewImage: "",
  previewImageReadOnly: false,
  tagsText: "",
  unread: false,
  shared: false,
});

function formatDate(value?: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
}

/** textarea 长得像纯文本，高度跟着内容走（详情弹窗同款行为） */
function autosize(element: HTMLTextAreaElement) {
  element.style.height = "auto";
  element.style.height = `${element.scrollHeight}px`;
}

export class BookmarkForm extends LitElement {
  private model: Model = {
    lang: "zh",
    loaded: false,
    needsSetup: false,
    saving: false,
    savedAt: 0,
    snapshotting: false,
    error: "",
    permissionMissing: false,
    notice: "",
    existing: null,
    latestSnapshot: null,
    trashed: false,
    existingUnknown: false,
    capabilities: null,
    defaults: { unread: false, shared: false },
    tags: [],
    draft: emptyDraft(),
    autoTags: [],
    autoApplied: [],
    excluded: [],
    deleteConfirm: false,
    tagEditing: false,
    urlLoading: false,
    faviconIndex: 0,
    support: { supported: true },
    instances: [],
    activeInstanceId: "",
    allDisabled: false,
    tabId: undefined,
  };

  private config!: ExtensionConfig;
  private instance: Instance | null = null;
  private initToken = 0;
  private api?: LinkdingApi;
  private urlTimer?: number;
  private checkRequestId = 0;
  /** 新增书签首次渲染时，是否已把空备注行滚入可视区 */
  private notesRevealed = false;

  createRenderRoot() {
    return this;
  }

  firstUpdated() {
    this.classList.add("bookmark-form");
    void this.init();
  }

  updated() {
    document.documentElement.lang = this.model.lang === "en" ? "en" : "zh-CN";
    this.querySelectorAll<HTMLTextAreaElement>(
      "textarea.detail-textarea, textarea.title-input, textarea.detail-author-input",
    ).forEach((element) => autosize(element));
    this.revealNewBookmarkNotes();
  }

  /**
   * 新增书签时备注为空，且标题/描述有最大高度，弹窗高度刚好卡在浏览器
   * action popup 的 600px 上限。若服务端规则标签等把备注行顶到滚动区外，
   * 首屏只滚动主体，把空备注行带进来；标题栏和页脚保持可操作。
   */
  private revealNewBookmarkNotes() {
    if (this.notesRevealed || !this.model.loaded || this.model.existing) return;
    if (this.model.draft.notes) return;
    const body = this.querySelector<HTMLElement>(".popup-body");
    const notes = this.querySelector<HTMLElement>("#input-notes");
    if (!body || !notes) return;

    this.notesRevealed = true;
    requestAnimationFrame(() => {
      const bodyRect = body.getBoundingClientRect();
      const noteRect = notes.getBoundingClientRect();
      const overflow = noteRect.bottom - bodyRect.bottom + 8;
      if (overflow > 0) body.scrollTop += overflow;
    });
  }

  private setModel(patch: Partial<Model>) {
    this.model = { ...this.model, ...patch };
    this.requestUpdate();
  }

  /** 异常 → 用户可读文案：ApiError 带状态码与服务端原文，其余统一「未知错误」 */
  private errorText(error: unknown): string {
    return error instanceof ApiError
      ? errorMessage(error.status, this.model.lang, error.detail)
      : t("error.unknown", this.model.lang);
  }

  private updateDraft(patch: Partial<Draft>) {
    this.model.draft = { ...this.model.draft, ...patch };
    this.requestUpdate();
  }

  async init() {
    // 每次 init 领一个号：快速切实例/重复调用时，只有最后一次的结果能落地
    const token = ++this.initToken;
    this.notesRevealed = false;

    const config = await loadConfig();
    if (token !== this.initToken) return;
    this.config = config;
    applyTheme(config.theme);
    // 下拉框只列启用的实例，选中项是「上次弹窗里选的」，没有就回落到设置页的当前实例
    const instance = activeInstance(config);
    this.instance = isInstanceConfigured(instance) ? instance : null;

    this.setModel({
      lang: resolveLang(config.language),
      instances: usableInstances(config),
      // activeInstance 会回落到第一个可用实例，选中项要跟着它走
      activeInstanceId: this.instance?.id ?? config.activeInstanceId,
      allDisabled: config.instances.length > 0 && !this.instance,
    });

    if (!config.instances.length) {
      this.setModel({ needsSetup: true, loaded: true });
      return;
    }
    if (!this.instance) {
      // 有实例但全被禁用（activeInstance 只会返回启用且填全的）
      this.setModel({ loaded: true });
      return;
    }

    let api = await apiFor(this.instance!);
    this.api = api;

    const tabInfo = await getActiveTab();
    // 右键「添加此链接」会预置目标 URL（不是当前页面）；静默失败也会带一条提示
    const pending = await takePendingPanel();
    const pendingUrl = pending.url;
    const targetUrl = pendingUrl || tabInfo.url;
    const notice = pending.notice || (await takePanelNotice(targetUrl)) || "";
    const support = classifyPage(targetUrl);
    if (!support.supported) {
      // 内置页/本地文件没有可抓取的内容，直接给结论，不渲染表单
      this.setModel({ loaded: true, support, tabId: tabInfo.id });
      return;
    }

    try {
      let capabilities = await probeCapabilities(api, this.instance!);
      // 能力缓存可能是在服务端升级前写入的；删除文案/恢复入口依赖 trash，
      // 缓存说没有时再强制刷一次，避免把「移入回收站」误报成永久删除。
      if (capabilities.metaAvailable && !capabilities.trash) {
        try {
          capabilities = await probeCapabilities(api, this.instance!, { force: true });
          api = new LinkdingApi(this.instance!, capabilities.endpoints, capabilities.searchSyntax);
          this.api = api;
        } catch {
          /* 刷新失败就沿用旧能力，至少不影响打开表单 */
        }
      }
      if (token !== this.initToken) return;
      // probe 可能刚拿到服务端声明的端点覆盖，后续请求换用带端点的 client
      api = new LinkdingApi(this.instance!, capabilities.endpoints, capabilities.searchSyntax);
      this.api = api;
      const defaults = {
        // 扩展里的设置优先于服务端的 default_mark_unread / default_mark_shared
        unread: config.defaultUnread,
        shared: config.defaultShared,
      };

      // 目标是「页面里的某个链接」时，当前页的 og/meta 不属于它，不能拿来用
      const canUsePageMeta = !pendingUrl || pendingUrl === tabInfo.url;

      const [tags, pageMeta] = await Promise.all([
        loadTags(api, this.instance!, capabilities).catch(() => [] as Tag[]),
        canUsePageMeta ? capturePage(tabInfo.id) : Promise.resolve(undefined),
      ]);

      // 浏览器优先 + 页面四个字段都有值 → 不需要服务端抓取，只用轻量端点拿存在性与规则标签
      const canSkipScrape =
        this.config.metadataSource === "browser" &&
        hasCompletePageMetadata(pageMeta) &&
        capabilities.autoTagsEndpoint;

      // 打开弹窗是一次明确的用户动作：优先向服务器确认，不能拿预取缓存
      // 当最终结论。缓存只在请求失败（离线/没授权）时兜底。
      const remoteCheck = canSkipScrape
        ? await this.lightweightCheck(targetUrl)
        : await this.runCheck(targetUrl);
      let check = remoteCheck;
      let checkVerified = remoteCheck !== null;
      if (!check) {
        check = await readCachedCheck(targetUrl, this.instance!.id);
        checkVerified = false;
      }

      // 角标只缓存了「在回收站」标志，没有书签本体；弹窗需要 id 才能恢复
      if (check?.bookmark_is_deleted && !check.bookmark) {
        check = (await this.runCheck(targetUrl)) ?? check;
      }

      const existing = await this.resolveExisting(api, targetUrl, check);
      if (token !== this.initToken) return;

      const latestSnapshot =
        existing && !existing.is_deleted ? await this.findLatestSnapshot(api, existing.id) : null;
      if (token !== this.initToken) return;

      // 能力声明可能缺失或过期；只要当前条目存在就实测一次 trash 路由。
      // 不能再看 metaAvailable 兜底：声明里有 extension-meta 不代表它声明了回收站。
      if (existing && !capabilities.trash) {
        if (await api.probeTrash().catch(() => false)) {
          capabilities = { ...capabilities, trash: true };
          this.api = api;
        }
      }

      const trashed = Boolean(existing?.is_deleted || check?.bookmark_is_deleted);
      const existingUnknown = Boolean(
        !existing && check?.bookmark_exists && !check.bookmark_is_deleted,
      );

      // draftFromCheck 只算数据，副作用统一在这里做，避免二次渲染与隐式依赖
      const { draft, autoTags, autoApplied } = this.draftFromCheck(
        targetUrl,
        check,
        pageMeta,
        capabilities,
        defaults,
      );

      this.setModel({
        loaded: true,
        support,
        capabilities,
        defaults,
        tags,
        draft,
        existing,
        latestSnapshot,
        trashed,
        existingUnknown,
        autoTags,
        autoApplied,
        excluded: [],
        tabId: tabInfo.id,
        pageUrl: tabInfo.url,
        notice,
      });
      // 只有服务器明确答复过、且弹窗目标就是当前页时才动角标；
      // 右键「添加此链接」的目标不是当前页，不能污染当前页的星标。
      if (checkVerified && targetUrl === tabInfo.url) {
        void setBadge(tabInfo.id, existing && !trashed ? BADGE_TEXT : "", BADGE_COLOR);
      }
      this.focusFirstField();
    } catch (error) {
      if (error instanceof ApiError) {
        this.setModel({
          loaded: true,
          support,
          error: errorMessage(error.status, resolveLang(config.language)),
          permissionMissing: error.status === 0,
        });
      } else {
        this.setModel({ loaded: true, support, error: String(error) });
      }
    }
  }

  /** 切换实例：记住选择，然后整页重新加载（标签、能力、默认值都按新实例来） */
  private async switchInstance(event: Event) {
    const id = (event.target as HTMLSelectElement).value;
    if (!id || id === this.model.activeInstanceId) return;
    // 弹窗和设置页共用同一个「当前实例」：换实例后角标、预取目标都要跟着换
    this.config = await saveConfig({ activeInstanceId: id });
    // 页面缓存按「实例 + URL」分开存，换实例各自命中，不需要清空
    this.instance = null;
    this.api = undefined;
    this.setModel({
      activeInstanceId: id,
      instances: usableInstances(this.config),
      loaded: false,
      needsSetup: false,
      error: "",
      capabilities: null,
      existing: null,
      trashed: false,
      existingUnknown: false,
      notice: "",
      autoTags: [],
      autoApplied: [],
      excluded: [],
      tagEditing: false,
      savedAt: 0,
      draft: emptyDraft(),
    });
    await this.init();
  }

  /**
   * 一律走普通 check（服务端抓取 + 站点适配器）。
   *
   * 不再用 from_client：作者、预览图这些字段基本都是站点适配器从页面结构里取的，
   * 浏览器侧只有 og/meta，拿到的是空的；为了这两个字段也必须让服务端抓一次。
   * 抓取只发生在打开 / 编辑弹窗时；预取缓存只保存轻量结果，不能替代这次抓取。
   */
  private async runCheck(url: string): Promise<CheckResponse | null> {
    if (!this.api || !url) return null;
    try {
      return await this.api.check(url);
    } catch {
      return null;
    }
  }

  /**
   * 不抓网页的 check：只问「这个 URL 收藏过没有 + 规则标签」。
   * 已收藏时再按 URL 搜一次拿回书签本体（同样不触发抓取）。
   */
  private async lightweightCheck(url: string): Promise<CheckResponse | null> {
    if (!this.api || !url) return null;
    try {
      const info = await this.api.autoTags(url);
      // auto-tags 发现书签在回收站：轻量结果拿不到书签本体，改用一次完整
      // check 取回带 id 的条目，弹窗才能展示并执行「恢复」。
      if (info.bookmark_is_deleted) {
        const full = await this.runCheck(url);
        if (full?.bookmark?.is_deleted) {
          void writeCachedCheck(url, this.instance!.id, full);
          return full;
        }
      }
      const existing = await this.resolveExisting(this.api, url, {
        bookmark: null,
        bookmark_exists: info.bookmark_exists,
      });
      // 服务端未回传 bookmark_is_deleted；auto-tags 说存在但搜索查不到
      // （已删除的条目通常不在搜索结果里）时，用完整 check 取回本体和 id。
      if (info.bookmark_exists && !existing) {
        const full = await this.runCheck(url);
        if (full?.bookmark) {
          void writeCachedCheck(url, this.instance!.id, full);
          return full;
        }
      }
      const check: CheckResponse = {
        bookmark: existing,
        bookmark_exists: info.bookmark_exists,
        bookmark_is_deleted: info.bookmark_is_deleted === true,
        bookmark_id: info.bookmark_id ?? existing?.id ?? null,
        metadata: { url, title: "", description: "" },
        auto_tags: info.auto_tags ?? [],
      };
      // 顺手更新缓存：角标和下次打开都能直接命中
      void writeCachedCheck(url, this.instance!.id, check);
      return check;
    } catch {
      return null;
    }
  }

  /**
   * 已收藏条目的两种来源：
   *   - check 直接回 bookmark 时直接用
   *   - 只回 bookmark_exists 时按 URL 搜一次，否则会走 POST 撞上唯一键冲突
   */
  private async resolveExisting(
    api: LinkdingApi,
    url: string,
    check: { bookmark?: Bookmark | null; bookmark_exists?: boolean } | null,
  ): Promise<Bookmark | null> {
    if (check?.bookmark) return check.bookmark;
    if (!check?.bookmark_exists || !url) return null;
    try {
      const results = await api.search(url, 5);
      // 只接受 URL 完全一致的结果。搜索会返回包含关键词的其他书签，
      // 取第一条会误把另一条书签当成目标，后续 PATCH/DELETE 会改错条目。
      return results.find((item) => item.url === url) ?? null;
    } catch {
      return null;
    }
  }

  /** 从资源列表里挑最新一张已完成的快照，返回可直接打开的查看页地址 */
  private async findLatestSnapshot(
    api: LinkdingApi,
    bookmarkId: number,
  ): Promise<LatestSnapshot | null> {
    try {
      const assets = await api.assets(bookmarkId);
      const latest = assets
        .filter((asset) => asset.asset_type === "snapshot" && asset.status === "complete")
        .sort((left, right) => right.id - left.id)[0];
      return latest ? { id: latest.id, url: api.assetViewUrl(latest.id) } : null;
    } catch {
      // 老版本/受限实例可能没有 assets 接口；有快照创建入口就够了
      return null;
    }
  }

  /** 把一条已存在的书签载入表单；改 URL 命中别的条目时先展示它的字段，避免拿旧字段覆盖 */
  private async loadExistingDraft(bookmark: Bookmark, url: string): Promise<void> {
    if (!this.model.capabilities) return;
    const { draft, autoTags, autoApplied } = this.draftFromCheck(
      url,
      { bookmark, bookmark_exists: true, metadata: { url, title: "", description: "" } },
      undefined,
      this.model.capabilities,
      this.model.defaults,
    );
    const latestSnapshot =
      !bookmark.is_deleted && this.api
        ? await this.findLatestSnapshot(this.api, bookmark.id)
        : null;
    this.setModel({
      existing: bookmark,
      latestSnapshot,
      trashed: Boolean(bookmark.is_deleted),
      existingUnknown: false,
      draft,
      autoTags,
      autoApplied,
      excluded: [],
      tagEditing: false,
    });
  }

  private draftFromCheck(
    url: string,
    check: CheckResponse | null,
    pageMeta: PageMetadata | undefined,
    capabilities: Capabilities,
    defaults: InstanceDefaults,
  ): { draft: Draft; autoTags: string[]; autoApplied: string[] } {
    const metadata = check?.metadata ?? {};
    const bookmark = check?.bookmark ?? null;
    // check 无论是否已收藏都会回传规则标签：已收藏的也要展示，
    // 否则用户删掉某个规则标签后，保存时又会被服务端补回来，而界面上看不见原因
    const ruleTags = capabilities.autoTagsInCheck ? (check?.auto_tags ?? []) : [];
    const quickTags = parseTagInput(this.config.quickTags);
    const { chips, applied } = resolveAutoTags(quickTags, ruleTags, this.config.quickTagsAuto);

    if (bookmark) {
      const names = bookmark.tag_names ?? [];
      const lower = new Set(names.map((name) => name.toLowerCase()));
      const appliedOnBookmark = chips.filter((name) => lower.has(name.toLowerCase()));
      return {
        draft: {
          url: bookmark.url,
          title: bookmark.title ?? "",
          description: bookmark.description ?? "",
          notes: bookmark.notes ?? "",
          author: bookmark.author ?? "",
          ...previewDraft(bookmark.preview_image_remote_url, bookmark.preview_image_url),
          tagsText: names.join(" "),
          unread: bookmark.unread,
          shared: bookmark.shared,
        },
        autoTags: chips,
        autoApplied: appliedOnBookmark,
      };
    }

    // 浏览器优先：页面上按「服务端内置提取规则」拿到的值优先，服务端返回只做补齐；
    // 服务器优先则反过来。作者、预览图同样遵守这条规则。
    const { title, description, author, previewImage } = mergePageMetadata(
      pageMeta,
      metadata,
      this.config.metadataSource === "browser",
    );

    const withAuto = applied.join(" ");

    return {
      draft: {
        url,
        title,
        description,
        notes: "",
        author,
        previewImage,
        previewImageReadOnly: false,
        tagsText: withAuto,
        unread: defaults.unread,
        shared: capabilities.shareEnabled ? defaults.shared : false,
      },
      autoTags: chips,
      autoApplied: applied,
    };
  }

  private focusFirstField() {
    // 有 URL 时先去写标题/标签；URL 为空（手动添加）才聚焦 URL
    const target = this.model.draft.url ? "#input-title" : "#input-url";
    requestAnimationFrame(() => {
      const element = this.querySelector<HTMLInputElement | HTMLTextAreaElement>(target);
      element?.focus();
      if (element instanceof HTMLTextAreaElement) {
        // 长标题聚焦时浏览器默认把光标放到末尾并滚到最后一行；
        // 这里显式回到开头，打开弹窗先看到标题的第一行。
        element.setSelectionRange(0, 0);
        element.scrollTop = 0;
        element.scrollLeft = 0;
      }
    });
  }

  private handleUrlInput(event: Event) {
    const value = (event.target as HTMLInputElement).value;
    this.updateDraft({ url: value });
    this.setModel({ urlLoading: true, faviconIndex: 0 });
    if (this.urlTimer) window.clearTimeout(this.urlTimer);
    this.urlTimer = window.setTimeout(() => void this.recheckUrl(), 500);
  }

  /** 改 URL 后刷新「是否已收藏」与规则标签——网页表单就是这么做的，插件不该落后 */
  private async recheckUrl() {
    const requestId = ++this.checkRequestId;
    const url = this.model.draft.url;
    if (!this.api || !validateUrl(url)) {
      this.setModel({ urlLoading: false });
      return;
    }

    const check = await this.runCheck(url);
    if (requestId !== this.checkRequestId) return;

    const bookmark = check?.bookmark ?? null;
    const latestSnapshot =
      bookmark && !bookmark.is_deleted && this.api
        ? await this.findLatestSnapshot(this.api, bookmark.id)
        : null;
    if (requestId !== this.checkRequestId) return;

    const ruleTags =
      this.model.capabilities?.autoTagsInCheck !== false ? (check?.auto_tags ?? []) : [];
    const { chips, applied } = resolveAutoTags(
      parseTagInput(this.config.quickTags),
      ruleTags,
      this.config.quickTagsAuto,
    );
    const state = applyAutoTags(
      this.model.draft.tagsText,
      this.model.autoApplied,
      applied,
      this.model.excluded,
    );

    this.setModel({
      urlLoading: false,
      existing: bookmark,
      latestSnapshot,
      trashed: Boolean(bookmark?.is_deleted || check?.bookmark_is_deleted),
      existingUnknown: Boolean(!bookmark && check?.bookmark_exists && !check.bookmark_is_deleted),
      autoTags: chips,
      autoApplied: state.applied,
    });
    this.updateDraft({ tagsText: state.text });

    // 改 URL 后可能命中一条已收藏的条目；回收站能力要跟着这条新目标补测。
    if (check?.bookmark && !this.model.capabilities?.trash && this.api) {
      if (await this.api.probeTrash().catch(() => false)) {
        this.setModel({
          capabilities: this.model.capabilities
            ? { ...this.model.capabilities, trash: true }
            : null,
        });
      }
    }
  }

  private handleTagChange(event: CustomEvent<{ value: string }>) {
    this.updateDraft({ tagsText: event.detail.value });
  }

  private startTagEditing() {
    this.setModel({ tagEditing: true });
  }

  /**
   * 标签整行可点：标签名、值单元格和右侧空白都能进入编辑。
   * 自动标签 chip、标签输入框等交互元素自己处理点击，不能让行把手势抢走。
   */
  private handleTagsRowClick(event: MouseEvent) {
    if (this.model.tagEditing) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest(".auto-tag, button, input, textarea, select, a, ldcn-tag-input")) return;
    this.startTagEditing();
  }

  private stopTagEditing() {
    if (this.model.tagEditing) this.setModel({ tagEditing: false });
  }

  private isTagApplied(name: string): boolean {
    if (!this.model.autoApplied.some((item) => item.toLowerCase() === name.toLowerCase())) {
      return false;
    }
    return parseTagInput(this.model.draft.tagsText).some(
      (tag) => tag.toLowerCase() === name.toLowerCase(),
    );
  }

  private toggleAutoTag(name: string, enable: boolean) {
    const lower = name.toLowerCase();
    const draft = this.model.draft;

    if (enable) {
      this.updateDraft({ tagsText: mergeTagNames(draft.tagsText, [name]) });
      this.setModel({
        excluded: this.model.excluded.filter((tag) => tag.toLowerCase() !== lower),
        autoApplied: [...this.model.autoApplied.filter((tag) => tag.toLowerCase() !== lower), name],
      });
      return;
    }

    // 记进 excluded：URL 变化重算规则标签时不会把用户刚删的加回来
    this.setModel({
      autoApplied: this.model.autoApplied.filter((tag) => tag.toLowerCase() !== lower),
      excluded: [...this.model.excluded.filter((tag) => tag.toLowerCase() !== lower), name],
    });
    this.updateDraft({ tagsText: removeTagNames(draft.tagsText, [name]) });
  }

  private async save() {
    const { draft, capabilities, existing } = this.model;
    if (!this.api || !capabilities || this.model.saving) return;
    if (!validateUrl(draft.url)) {
      this.setModel({ error: t("error.urlInvalid", this.model.lang) });
      return;
    }
    if (this.model.existingUnknown) {
      this.setModel({ error: t("form.existingUnavailable", this.model.lang) });
      return;
    }

    // 改过 URL 之后不能拿旧书签的字段直接 PATCH：先按精确 URL 找回目标，
    // 把它的字段载入表单并中止本次保存，让用户确认后再次提交。
    let target = existing;
    if (existing && existing.url !== draft.url) {
      target = await this.resolveExisting(this.api, draft.url, { bookmark_exists: true });
      if (!target) {
        this.setModel({ error: t("form.existingUnavailable", this.model.lang) });
        return;
      }
      await this.loadExistingDraft(target, draft.url);
      this.setModel({ error: t("form.targetReloaded", this.model.lang) });
      return;
    }

    // 勾了 SingleFile 就自己抓快照，先让服务端别抓；抓不到再由后台请求补建，
    // 是否真的补建由实例的自动快照设置决定。
    // 右键链接/手改 URL 指向别的页面时不能抓当前页，避免把快照存到错误 URL。
    const wantsSingleFile =
      this.config.runSinglefile && !target && draft.url === this.model.pageUrl;
    const payload = buildPayload(draft, capabilities, {
      clientMetadata: Boolean(draft.title && draft.description),
      disableHtmlSnapshot: wantsSingleFile,
    });

    this.setModel({ saving: true, error: "" });
    try {
      const write = (body: Record<string, unknown>) =>
        target
          ? this.api!.update(target.id, body, payload.options)
          : this.api!.save(body, payload.options);

      let saved: Bookmark;
      try {
        saved = await write(payload.bookmark);
      } catch (error) {
        // 字段嗅探靠样本书签，实例里没书签时可能判断错；服务端明确拒绝就去掉重试
        const rejected =
          error instanceof ApiError &&
          error.status === 400 &&
          /author|preview_image_remote_url/.test(error.detail);
        if (!rejected) throw error;

        const trimmed = { ...payload.bookmark };
        delete trimmed.author;
        delete trimmed.preview_image_remote_url;
        saved = await write(trimmed);
      }
      this.setModel({
        saving: false,
        savedAt: Date.now(),
        existing: saved,
        latestSnapshot: target ? this.model.latestSnapshot : null,
        trashed: false,
        existingUnknown: false,
        tagEditing: false,
      });
      // 页缓存也要跟着更新：否则十分钟内再打开弹窗，读到的还是「没收藏过」的旧结果
      void writeCachedCheck(saved.url ?? draft.url, this.instance!.id, {
        bookmark: saved,
        metadata: {
          url: saved.url ?? draft.url,
          title: saved.title,
          description: saved.description,
          author: saved.author ?? "",
          preview_image: saved.preview_image_remote_url ?? "",
        },
        auto_tags: this.model.autoTags,
      });

      // 让后台把这条 URL 记成「已收藏」，工具栏角标立刻变成星标
      void browser()
        .runtime.sendMessage?.({
          type: "ldcn:bookmark-saved",
          url: saved.url ?? draft.url,
          instanceId: this.instance?.id ?? "",
          tabId: this.model.tabId,
        })
        .catch?.(() => {});

      if (wantsSingleFile) {
        // 抓取/上传交给后台：SingleFile 首次授权会打开新标签页，action 弹窗
        // 会因失焦关闭；留在弹窗里做这件事会导致请求和目标一起消失。
        const snapshotUrl = saved.url ?? draft.url;
        const api = this.api;
        this.setModel({ snapshotting: true });
        void browser()
          .runtime.sendMessage?.({
            type: "ldcn:snapshot",
            bookmarkId: saved.id,
            url: snapshotUrl,
            instanceId: this.instance?.id ?? "",
            tabId: this.model.tabId,
          })
          .then?.(async (result: unknown) => {
            // 弹窗可能已因 SingleFile 授权关闭；这时不能消费 notice，
            // 留给下一次打开时由初始化流程读取。
            if (!this.isConnected) return;
            const latestSnapshot =
              result && api ? await this.findLatestSnapshot(api, saved.id) : null;
            const notice = await takePanelNotice(snapshotUrl);
            this.setModel({
              snapshotting: false,
              latestSnapshot: latestSnapshot ?? this.model.latestSnapshot,
              notice: notice || (result ? t("form.snapshotCreated", this.model.lang) : ""),
            });
          })
          .catch?.(() => {
            if (this.isConnected) {
              this.setModel({
                snapshotting: false,
                notice: t("notice.snapshotSingleFileFailed", this.model.lang),
              });
            }
          });
      }

      if (this.config.autoClose) {
        window.setTimeout(() => closeWindow(), Math.max(0, this.config.autoCloseDelay || 0));
      }
    } catch (error) {
      console.warn("[ldcn] 保存失败", error);
      this.setModel({
        saving: false,
        error: this.errorText(error),
      });
    }
  }

  /** 当前页就是这条已收藏书签时，才允许把当前页快照挂到它上面。 */
  private canSnapshot(): boolean {
    const { existing, draft, pageUrl } = this.model;
    if (!existing || !pageUrl || existing.is_deleted) return false;
    return existing.url === pageUrl && draft.url === pageUrl;
  }

  /**
   * 已收藏页面的手动快照。SingleFile 首次授权会打开自己的选项页并夺走焦点，
   * action 弹窗会随之关闭；抓取/上传仍然由后台继续，不能放在弹窗里做。
   */
  private async createSnapshot() {
    const { existing, lang } = this.model;
    if (!existing || !this.canSnapshot() || this.model.snapshotting) return;

    this.setModel({
      snapshotting: true,
      error: "",
    });
    try {
      const result = await browser().runtime.sendMessage?.({
        type: "ldcn:snapshot",
        bookmarkId: existing.id,
        url: existing.url,
        instanceId: this.instance?.id ?? "",
        tabId: this.model.tabId,
        manual: true,
      });
      const failureNotice =
        result || !this.isConnected ? null : await takePanelNotice(existing.url);
      const latestSnapshot =
        result && this.api
          ? ((await this.findLatestSnapshot(this.api, existing.id)) ?? this.model.latestSnapshot)
          : this.model.latestSnapshot;
      this.setModel({
        snapshotting: false,
        latestSnapshot,
        notice: result
          ? t("form.snapshotCreated", lang)
          : failureNotice || t("notice.snapshotSingleFileFailed", lang),
      });
    } catch (error) {
      console.warn("[ldcn] 手动快照请求失败", error);
      this.setModel({
        snapshotting: false,
        notice: t("notice.snapshotSingleFileFailed", lang),
      });
    }
  }

  /**
   * 阅读页：有快照直接打开；没有快照先让浏览器里的 SingleFile 生成并上传，
   * 成功才打开。失败只提示原因，不请求服务端补建，也不打开一个空阅读页。
   */
  private async openReader() {
    const { existing, lang, latestSnapshot } = this.model;
    if (!existing || !this.api || this.model.snapshotting) return;
    const readerUrl = this.api.readerViewUrl(existing.id);
    if (latestSnapshot) {
      void browser().tabs.create({ url: readerUrl });
      return;
    }

    // 抓取在后台做：SingleFile 首次授权会打开它自己的选项页并让弹窗失焦
    this.setModel({ snapshotting: true, error: "" });
    try {
      const opened = await browser().runtime.sendMessage?.({
        type: "ldcn:open-reader",
        bookmarkId: existing.id,
        url: existing.url,
        readerUrl,
        tabId: this.model.tabId,
        instanceId: this.instance?.id ?? "",
        hasSnapshot: false,
        canCapture: this.canSnapshot(),
      });
      const failureNotice =
        opened || !this.isConnected ? null : await takePanelNotice(existing.url);
      const nextSnapshot =
        opened && this.isConnected
          ? ((await this.findLatestSnapshot(this.api, existing.id)) ?? this.model.latestSnapshot)
          : this.model.latestSnapshot;
      this.setModel({
        snapshotting: false,
        latestSnapshot: nextSnapshot,
        notice: opened ? "" : failureNotice || t("notice.snapshotSingleFileFailed", lang),
      });
    } catch (error) {
      console.warn("[ldcn] 打开阅读页失败", error);
      this.setModel({
        snapshotting: false,
        notice: t("notice.snapshotSingleFileFailed", lang),
      });
    }
  }

  /** 回收站里的书签：先恢复，避免继续编辑一条被隐藏的条目 */
  private async restoreBookmark() {
    const existing = this.model.existing;
    if (!existing || !this.api) return;

    this.setModel({ saving: true, error: "" });
    try {
      await this.api.restore(existing.id);
      const restored: Bookmark = { ...existing, is_deleted: false };
      const latestSnapshot = await this.findLatestSnapshot(this.api, restored.id);
      this.setModel({
        saving: false,
        existing: restored,
        latestSnapshot,
        trashed: false,
        existingUnknown: false,
        savedAt: Date.now(),
      });
      void clearCachedCheck(existing.url, this.instance!.id);
      void writeCachedCheck(existing.url, this.instance!.id, {
        bookmark: restored,
        metadata: {
          url: restored.url,
          title: restored.title,
          description: restored.description,
          author: restored.author ?? "",
          preview_image: restored.preview_image_remote_url ?? "",
        },
        auto_tags: [],
      });
      void browser()
        .runtime.sendMessage?.({
          type: "ldcn:bookmark-saved",
          url: restored.url,
          instanceId: this.instance?.id ?? "",
          tabId: this.model.tabId,
        })
        .catch?.(() => {});
    } catch (error) {
      this.setModel({
        saving: false,
        error: this.errorText(error),
      });
    }
  }

  private async confirmDelete(permanent = true) {
    const existing = this.model.existing;
    if (!existing || !this.api) return;

    this.setModel({ saving: true, error: "" });
    try {
      if (permanent) {
        await this.api.remove(existing.id);
      } else {
        // 回收站端点缺失时只提示，不把这次操作偷偷改成彻底删除
        try {
          await this.api.trash(existing.id);
        } catch (error) {
          if (error instanceof ApiError && (error.status === 404 || error.status === 405)) {
            this.setModel({
              saving: false,
              error: t("form.deleteTrashUnsupported", this.model.lang),
            });
            return;
          }
          throw error;
        }
      }
      // 弹窗随即关闭，缓存清理和角标通知都要等完成，否则后台可能收不到
      await clearCachedCheck(existing.url, this.instance!.id).catch(() => {});
      await browser()
        .runtime.sendMessage?.({
          type: "ldcn:bookmark-removed",
          url: existing.url,
          instanceId: this.instance?.id ?? "",
          tabId: this.model.tabId,
        })
        ?.catch?.(() => {});
      closeWindow();
    } catch (error) {
      this.setModel({
        deleteConfirm: false,
        saving: false,
        error: this.errorText(error),
      });
    }
  }

  /**
   * 归档是立刻生效的动作（保存载荷里没有 is_archived），但**不关闭弹窗**：
   * 详情弹窗里点归档只切换状态，这里保持一致，用户还能接着改标签。
   */
  private async toggleArchive() {
    const existing = this.model.existing;
    if (!existing || !this.api) return;
    const next = !existing.is_archived;
    try {
      if (next) await this.api.archive(existing.id);
      else await this.api.unarchive(existing.id);
      this.setModel({ existing: { ...existing, is_archived: next } });
    } catch (error) {
      this.setModel({
        error: this.errorText(error),
      });
    }
  }

  private openOptions() {
    browser().runtime.openOptionsPage();
  }

  /** 打开实例根路径：和实例的「自定义主页」保持一致，用户设了什么就进什么 */
  private openLinkding() {
    if (!this.instance) return;
    browser().tabs.create({ url: this.instance.baseUrl });
  }

  /**
   * 图标按顺序尝试：
   *   1. 浏览器自己缓存的 favicon（chrome-extension://<id>/_favicon/），零网络请求、不依赖登录态
   *   2. 实例的 /favicon/{domain}（服务端提供且登录态下才取得到）
   *   3. 通用地球图标
   * Firefox 没有 _favicon 这个虚拟路径，会直接落到第 2 步。
   */
  private faviconCandidates(): string[] {
    const url = this.model.draft.url;
    if (!url || !/^https?:/i.test(url) || !this.instance) return [];
    const list: string[] = [];
    try {
      const runtime = browser().runtime;
      if (typeof runtime?.getURL === "function") {
        list.push(runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(url)}&size=32`));
      }
    } catch {
      /* 没有就跳过 */
    }
    try {
      list.push(`${this.instance.baseUrl}/favicon/${new URL(url).host}`);
    } catch {
      /* URL 解析失败就跳过 */
    }
    return list;
  }

  // ---------- 渲染 ----------

  private renderStatusChips() {
    const { draft, capabilities, existing, lang, defaults } = this.model;
    if (!capabilities) return nothing;

    // 与详情弹窗一致：已读 = 高亮，图标是实心圆+对勾；未读 = 虚线圆
    const read = !draft.unread;
    const chips = [
      html`
        <button
          type="button"
          class="detail-status-chip ${read ? "active" : ""}"
          title=${t("form.defaultFromInstance", lang, {
            value: defaults.unread ? t("common.on", lang) : t("common.off", lang),
          })}
          aria-pressed=${read ? "true" : "false"}
          @click=${() => this.updateDraft({ unread: !draft.unread })}
        >
          ${read ? icons.read(15) : icons.unread(15)}
          <span>${read ? t("form.statusRead", lang) : t("form.statusUnread", lang)}</span>
        </button>
      `,
    ];

    if (capabilities.shareEnabled) {
      chips.push(html`
        <button
          type="button"
          class="detail-status-chip ${draft.shared ? "active" : ""}"
          title=${t("form.defaultFromInstance", lang, {
            value: defaults.shared ? t("common.on", lang) : t("common.off", lang),
          })}
          aria-pressed=${draft.shared ? "true" : "false"}
          @click=${() => this.updateDraft({ shared: !draft.shared })}
        >
          ${icons.share(15, draft.shared)}
          <span
            >${draft.shared ? t("form.statusShared", lang) : t("form.statusPrivate", lang)}</span
          >
        </button>
      `);
    }

    if (existing && capabilities.archive) {
      chips.push(html`
        <button
          type="button"
          class="detail-status-chip ${existing.is_archived ? "active" : ""}"
          title=${
            existing.is_archived
              ? t("form.chipArchiveHintOff", lang)
              : t("form.chipArchiveHintOn", lang)
          }
          @click=${() => this.toggleArchive()}
        >
          ${icons.archive(15)}
          <span
            >${existing.is_archived ? t("form.statusArchived", lang) : t("form.statusActive", lang)}</span
          >
        </button>
      `);
    }

    return html`<div class="detail-status-chips">${chips}</div>`;
  }

  /** 自动标签：与网页「添加书签」页同一套样子——虚线=未带上，实线+浅底=已带上 */
  private renderAutoTags() {
    const { autoTags, capabilities, lang } = this.model;
    if (!autoTags.length || !capabilities) return nothing;

    return html`
      <div class="auto-tags">
        ${autoTags.map((name) => {
          const applied = this.isTagApplied(name);
          const clickable = capabilities.disableAutoTags;
          return html`
            <button
              type="button"
              class="auto-tag"
              aria-pressed=${applied ? "true" : "false"}
              ?disabled=${!clickable}
              @mousedown=${(event: Event) => {
                // 拦掉「按下即夺焦」：编辑态里点 chip 不该先把标签框收走，
                // 否则 focusout 会重渲染，点击事件本身也随之丢掉
                event.preventDefault();
              }}
              @click=${() => clickable && this.toggleAutoTag(name, !applied)}
            >
              ${name}
            </button>
          `;
        })}
        ${
          capabilities.disableAutoTags
            ? nothing
            : html`<div class="auto-tags-hint">${t("form.autoTagsReadonly", lang)}</div>`
        }
      </div>
    `;
  }

  private renderTagsCell() {
    const { tags, lang, tagEditing, draft, capabilities } = this.model;
    const names = parseTagInput(draft.tagsText);

    return html`
      <div class="detail-tags-wrapper ${tagEditing ? "ld-editing" : ""}">
        <div class="detail-tags-view">
          ${
            names.length
              ? html`<span class="info-tags"
                  >${names.map((name) => html`<span class="info-tag">#${name}</span>`)}</span
                >`
              : html`<span class="info-placeholder">${t("form.tagsPlaceholderView", lang)}</span>`
          }
        </div>
        ${
          tagEditing
            ? html`
                <ldcn-tag-input
                  class="tag-editor"
                  inputId="input-tags"
                  autofocus
                  .value=${draft.tagsText}
                  .tags=${tags}
                  .rules=${capabilities?.tagRules}
                  .lang=${lang}
                  placeholder=${t("form.tagsPlaceholder", lang)}
                  @tag-change=${(event: CustomEvent<{ value: string }>) => this.handleTagChange(event)}
                  @focusout=${(event: FocusEvent) => {
                    const next = event.relatedTarget as Node | null;
                    if (!next || !this.contains(next)) this.stopTagEditing();
                  }}
                  @keydown=${(event: KeyboardEvent) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      this.stopTagEditing();
                    }
                  }}
                ></ldcn-tag-input>
              `
            : nothing
        }
      </div>
      ${this.renderAutoTags()}
    `;
  }

  /** 作者 + 添加/编辑日期：和实例详情弹窗一样收在同一行 */
  private renderMetaLine() {
    const { draft, capabilities, existing, lang } = this.model;
    const added = formatDate(existing?.date_added);
    const modified = formatDate(existing?.date_modified);
    const showAuthor = Boolean(capabilities?.author);
    if (!showAuthor && !added && !modified) return nothing;

    return html`
      <div class="detail-meta-line">
        ${
          showAuthor
            ? html`<div class="detail-author-row">
                <span class="detail-meta-icon">${icons.user(16)}</span>
                <textarea
                  class="detail-author-input"
                  rows="1"
                  placeholder=${t("form.authorPlaceholder", lang)}
                  .value=${draft.author}
                  @input=${(event: Event) => {
                    const element = event.target as HTMLTextAreaElement;
                    this.updateDraft({ author: element.value });
                    autosize(element);
                  }}
                ></textarea>
              </div>`
            : nothing
        }
        ${
          added
            ? html`<span class="detail-meta-item" title=${t("form.addedAt", lang, { date: added })}>
                ${icons.clock(16)}<span>${added}</span>
              </span>`
            : nothing
        }
        ${
          modified
            ? html`<span
                class="detail-meta-item"
                title=${t("form.modifiedAt", lang, { date: modified })}
              >
                ${icons.pencil(16)}<span>${modified}</span>
              </span>`
            : nothing
        }
      </div>
    `;
  }

  /** 作者/日期下面一行：快照和阅读页，图标与实例详情弹窗保持一致 */
  private renderWeblinks() {
    const { existing, latestSnapshot, snapshotting, lang, saving } = this.model;
    if (!existing || existing.is_deleted || !this.api) return nothing;

    const readerUrl = this.api.readerViewUrl(existing.id);
    const canCreate = this.canSnapshot();
    const actionLabel = latestSnapshot
      ? t("form.recreateSnapshot", lang)
      : t("form.snapshot", lang);
    const actionIcon = latestSnapshot ? icons.recreate(16) : icons.plus(16);
    const snapshotButton = snapshotting
      ? html`<button
          type="button"
          class="weblink-action"
          title=${t("form.snapshotRunning", lang)}
          aria-label=${t("form.snapshotRunning", lang)}
          disabled
        >
          <span class="weblink-spinner" aria-hidden="true"></span>
        </button>`
      : html`<button
          type="button"
          class="weblink-action"
          data-action="snapshot"
          title=${t("form.createSnapshotTip", lang)}
          aria-label=${actionLabel}
          ?disabled=${saving}
          @click=${() => this.createSnapshot()}
        >
          ${actionIcon}
        </button>`;

    // 没有快照时显示「暂无快照 +」；有快照时显示「最新快照 ↻」。
    // 动作收敛为图标按钮，详情行只保留状态文字，不再出现括号或文字按钮。
    const snapshotLabel = latestSnapshot
      ? html`<a
          class="weblink-text"
          href=${latestSnapshot.url}
          target="_blank"
          rel="noopener noreferrer"
          title=${t("form.latestSnapshot", lang)}
        >
          ${t("form.latestSnapshot", lang)}
        </a>`
      : html`<span class="weblink-label">${t("form.snapshotNone", lang)}</span>`;
    const snapshotAction = canCreate || snapshotting ? snapshotButton : nothing;
    const snapshotGroup = html`<span class="weblink-group">
      ${icons.snapshot(16)}
      <span class="weblink-phrase">${snapshotLabel}${snapshotAction}</span>
    </span>`;
    // 阅读页图标作为状态标记放在链接外面，点击链接本身不包含图标。
    // 没有快照时先让浏览器里的 SingleFile 生成并上传，成功才打开；
    // 直接打开会让服务端自己补一份快照，等于静默兜底。
    const readerGroup = html`<span class="weblink-group">
      ${icons.reader(16)}
      ${
        latestSnapshot
          ? html`<a
              class="weblink"
              href=${readerUrl}
              target="_blank"
              rel="noopener noreferrer"
              title=${t("form.readerPage", lang)}
            >
              ${t("form.readerPage", lang)}
            </a>`
          : html`<button
              type="button"
              class="weblink"
              data-action="reader"
              title=${t("form.readerPageNeedsSnapshot", lang)}
              ?disabled=${snapshotting || saving}
              @click=${() => this.openReader()}
            >
              ${t("form.readerPage", lang)}
            </button>`
      }
    </span>`;

    return html` <div class="detail-weblinks">${snapshotGroup} ${readerGroup}</div> `;
  }

  /** 网址行的图标：按候选顺序取，全部失败才退回通用图标 */
  private renderFavicon() {
    const candidates = this.faviconCandidates();
    const src = candidates[this.model.faviconIndex];
    if (!src) {
      return html`<span class="detail-meta-icon">${icons.globe(18)}</span>`;
    }
    return html`
      <img
        class="detail-favicon"
        src=${src}
        alt=""
        @error=${() => this.setModel({ faviconIndex: this.model.faviconIndex + 1 })}
      />
    `;
  }

  private renderPreview() {
    const { draft, capabilities, lang } = this.model;
    const url = draft.previewImage.trim();
    if (!url || (!capabilities?.previewImageRemoteUrl && !draft.previewImageReadOnly))
      return nothing;

    return html`
      <div class="detail-row">
        <div class="detail-label">${t("form.previewImage", lang)}</div>
        <div class="detail-cell">
          <img
            class="detail-preview-image"
            src=${url}
            alt=""
            referrerpolicy="no-referrer"
            @error=${(event: Event) => {
              (event.target as HTMLImageElement).style.display = "none";
            }}
          />
        </div>
      </div>
    `;
  }

  private renderDeleteConfirm() {
    const lang = this.model.lang;
    const trashSupported = this.model.capabilities?.trash === true;
    const busy = this.model.saving;
    return html`
      <div class="modal active popup-modal">
        <div
          class="modal-overlay"
          @click=${() => !busy && this.setModel({ deleteConfirm: false })}
        ></div>
        <div class="modal-container">
          <div class="modal-header">
            <h2 class="h6">${t("form.deleteTitle", lang)}</h2>
          </div>
          <div class="modal-body">
            <div class="content">
              <p>
                ${t(trashSupported ? "form.deleteBodyChoice" : "form.deleteBodyPermanent", lang)}
              </p>
              ${this.model.error ? html`<p class="text-error">${this.model.error}</p>` : nothing}
            </div>
          </div>
          <div class="modal-footer d-flex justify-between mt-2">
            <button
              type="button"
              class="btn"
              ?disabled=${busy}
              @click=${() => this.setModel({ deleteConfirm: false })}
            >
              ${t("common.cancel", lang)}
            </button>
            ${
              trashSupported
                ? html`
                    <div style="display:flex;gap:var(--unit-2)">
                      <button
                        type="button"
                        class="btn btn-primary"
                        ?disabled=${busy}
                        @click=${() => this.confirmDelete(false)}
                      >
                        ${busy ? t("common.loading", lang) : t("form.deleteToTrash", lang)}
                      </button>
                      <button
                        type="button"
                        class="btn btn-error"
                        ?disabled=${busy}
                        @click=${() => this.confirmDelete(true)}
                      >
                        ${t("form.deletePermanently", lang)}
                      </button>
                    </div>
                  `
                : html`
                    <button
                      type="button"
                      class="btn btn-error ${busy ? "loading" : ""}"
                      ?disabled=${busy}
                      @click=${() => this.confirmDelete(true)}
                    >
                      ${busy ? t("common.loading", lang) : t("form.deletePermanently", lang)}
                    </button>
                  `
            }
          </div>
        </div>
      </div>
    `;
  }

  private renderAllDisabled() {
    const { lang } = this.model;
    return html`
      <div class="popup-shell">
        <div class="popup-header">${this.renderTopbar()}</div>
        <div class="popup-empty">
          <div class="popup-empty-icon">${icons.globe(28)}</div>
          <h2 class="popup-empty-title">${t("form.allDisabled", lang)}</h2>
          <div class="popup-empty-actions">
            <button type="button" class="btn btn-primary" @click=${() => this.openOptions()}>
              ${t("common.options", lang)}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  private renderUnsupported(support: Extract<PageSupport, { supported: false }>) {
    const { lang } = this.model;
    // 内置页和本地文件的原因不同，分开说清楚，别让用户对着「URL 无效」猜
    const body =
      support.reason === "local"
        ? t("page.unsupportedLocal", lang, { scheme: support.scheme || "file" })
        : support.reason === "internal"
          ? t("page.unsupportedInternal", lang, { scheme: support.scheme || "internal" })
          : t("page.unsupportedBody", lang);

    return html`
      <div class="popup-empty popup-empty--compact">
        <h2 class="popup-empty-title">${t("page.unsupportedTitle", lang)}</h2>
        <p class="popup-empty-body">${body}</p>
        <div class="popup-empty-actions">
          <button type="button" class="btn" @click=${() => closeWindow()}>
            ${t("common.close", lang)}
          </button>
        </div>
      </div>
    `;
  }

  /** 浏览器还没授权该域名时，点一下就地申请（这个点击就是 permissions.request 需要的手势） */
  private async grantAndRetry() {
    if (!this.instance) return;
    const granted = await requestHostPermission(this.instance.baseUrl);
    if (granted) {
      this.setModel({ error: "", permissionMissing: false });
      await this.init();
      return;
    }
    this.setModel({ error: t("error.permission", this.model.lang), permissionMissing: true });
  }

  private renderLoadingError() {
    const { lang, error, permissionMissing } = this.model;
    return html`
      <div class="popup-empty">
        <div class="popup-empty-icon">${icons.globe(28)}</div>
        <h2 class="popup-empty-title">${t("form.loadFailed", lang)}</h2>
        <p class="popup-empty-body">${error}</p>
        ${
          this.model.notice
            ? html`<p class="popup-empty-body form-input-hint">${this.model.notice}</p>`
            : nothing
        }
        ${
          permissionMissing
            ? html`<p class="popup-empty-hint">${t("error.permission", lang)}</p>`
            : nothing
        }
        <div class="popup-empty-actions">
          <button type="button" class="btn" @click=${() => this.openOptions()}>
            ${t("common.options", lang)}
          </button>
          ${
            permissionMissing
              ? html`<button
                  type="button"
                  class="btn btn-primary"
                  @click=${() => this.grantAndRetry()}
                >
                  ${t("form.grantAndRetry", lang)}
                </button>`
              : html`<button type="button" class="btn btn-primary" @click=${() => this.init()}>
                  ${t("common.retry", lang)}
                </button>`
          }
        </div>
      </div>
    `;
  }

  private renderInstanceSelect() {
    const { instances, activeInstanceId, lang } = this.model;
    if (!instances.length) return nothing;

    // 只有一个可用实例时没什么可切的，直接显示名字
    if (instances.length === 1) {
      return html`<span class="instance-static">${instances[0].name}</span>`;
    }

    return html`
      <select
        class="instance-select"
        aria-label=${t("form.instance", lang)}
        title=${t("form.instance", lang)}
        @change=${(event: Event) => this.switchInstance(event)}
      >
        ${instances.map(
          (instance) => html`
            <option value=${instance.id} ?selected=${instance.id === activeInstanceId}>
              ${instance.name}
            </option>
          `,
        )}
      </select>
    `;
  }

  /** 弹窗顶部：左侧实例（没有可用实例就留空），右侧设置（始终在）/打开实例 */
  private renderTopbar() {
    const { lang } = this.model;
    return html`
      <div class="popup-topbar">
        ${this.renderInstanceSelect()}
        <div class="popup-header-actions">
          <button
            type="button"
            class="detail-icon-btn"
            title=${t("common.options", lang)}
            @click=${() => this.openOptions()}
          >
            ${icons.options(18)}
          </button>
          ${
            this.instance
              ? html`<button
                  type="button"
                  class="detail-icon-btn"
                  title=${t("common.openLinkding", lang)}
                  @click=${() => this.openLinkding()}
                >
                  ${icons.externalLink(18)}
                </button>`
              : nothing
          }
        </div>
      </div>
    `;
  }

  private renderTrashed() {
    const { lang, existing, saving, error, capabilities } = this.model;
    const canRestore = Boolean(existing && capabilities?.trash);
    return html`
      <div class="popup-shell">
        <header class="popup-header">${this.renderTopbar()}</header>
        <div class="popup-empty">
          <div class="popup-empty-icon">${icons.delete(28)}</div>
          <h2 class="popup-empty-title">${t("form.trashTitle", lang)}</h2>
          <p class="popup-empty-body">${t("form.trashBody", lang)}</p>
          ${
            canRestore
              ? nothing
              : html`<p class="popup-empty-body">${t("form.trashRestoreUnsupported", lang)}</p>`
          }
          ${
            this.model.notice
              ? html`<p class="popup-empty-body form-input-hint">${this.model.notice}</p>`
              : nothing
          }
          ${error ? html`<p class="popup-empty-body form-input-hint">${error}</p>` : nothing}
          <div class="popup-empty-actions">
            ${
              canRestore
                ? html`
                    <button
                      type="button"
                      class="btn btn-primary ${saving ? "loading" : ""}"
                      ?disabled=${saving}
                      @click=${() => this.restoreBookmark()}
                    >
                      ${saving ? t("common.loading", lang) : t("form.trashRestore", lang)}
                    </button>
                  `
                : nothing
            }
            <button type="button" class="btn" @click=${() => closeWindow()}>
              ${t("common.close", lang)}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  private renderBody() {
    const { lang, draft, existing, savedAt, saving, error, urlLoading } = this.model;

    return html`
      <div
        class="popup-shell"
        @keydown=${(event: KeyboardEvent) => {
          // 组词期间的回车属于输入法，不能当快捷键
          if (event.isComposing || event.keyCode === 229) return;
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            void this.save();
          }
        }}
      >
        <header class="popup-header">
          ${this.renderTopbar()}

          <textarea
            id="input-title"
            class="title-input"
            rows="1"
            placeholder=${t("form.titlePlaceholder", lang)}
            .value=${draft.title}
            @input=${(event: Event) => {
              const element = event.target as HTMLTextAreaElement;
              this.updateDraft({ title: element.value });
              autosize(element);
            }}
          ></textarea>
        </header>

        <div class="popup-body scrollbar">
          <div class="detail-head">
            <div class="detail-url-row">
              ${this.renderFavicon()}
              <input
                id="input-url"
                class="detail-url-input"
                type="text"
                placeholder=${t("form.urlPlaceholder", lang)}
                .value=${draft.url}
                @input=${(event: Event) => this.handleUrlInput(event)}
              />
              ${urlLoading ? html`<span class="url-spinner"></span>` : nothing}
            </div>

            ${this.renderMetaLine()} ${this.renderWeblinks()}
          </div>

          <div class="detail-table">
            <div class="detail-row detail-row--center">
              <div class="detail-label">${t("form.status", lang)}</div>
              <div class="detail-cell">${this.renderStatusChips()}</div>
            </div>

            <div
              class="detail-row detail-row--tags"
              @click=${(event: MouseEvent) => this.handleTagsRowClick(event)}
            >
              <div class="detail-label">${t("form.tags", lang)}</div>
              <div class="detail-cell tag-cell">${this.renderTagsCell()}</div>
            </div>

            <div class="detail-row">
              <div class="detail-label">${t("form.description", lang)}</div>
              <div class="detail-cell">
                <textarea
                  class="detail-textarea"
                  rows="1"
                  placeholder=${t("form.descriptionPlaceholder", lang)}
                  .value=${draft.description}
                  @input=${(event: Event) => {
                    const element = event.target as HTMLTextAreaElement;
                    this.updateDraft({ description: element.value });
                    autosize(element);
                  }}
                ></textarea>
              </div>
            </div>

            <div class="detail-row">
              <div class="detail-label">${t("form.notes", lang)}</div>
              <div class="detail-cell">
                <textarea
                  id="input-notes"
                  class="detail-textarea"
                  rows="1"
                  placeholder=${t("form.notesPlaceholder", lang)}
                  .value=${draft.notes}
                  @input=${(event: Event) => {
                    const element = event.target as HTMLTextAreaElement;
                    this.updateDraft({ notes: element.value });
                    autosize(element);
                  }}
                ></textarea>
              </div>
            </div>

            ${this.renderPreview()}
          </div>
        </div>

        ${
          this.model.notice
            ? html`<div class="popup-notice text-secondary">${this.model.notice}</div>`
            : nothing
        }
        ${
          error
            ? html`<div class="popup-notice text-error">
                ${t("form.errorPrefix", lang)}${error}${
                  this.model.permissionMissing
                    ? html`<div class="form-input-hint">${t("error.permission", lang)}</div>`
                    : nothing
                }
              </div>`
            : nothing
        }

        <footer class="popup-footer">
          <div class="popup-footer-actions">
            ${
              existing
                ? html`
                    <button
                      type="button"
                      class="detail-icon-btn danger"
                      data-action="delete"
                      title=${t("common.delete", lang)}
                      @click=${() => this.setModel({ deleteConfirm: true, error: "" })}
                    >
                      ${icons.delete(20)}
                    </button>
                  `
                : nothing
            }
          </div>
          <div class="popup-footer-submit">
            ${
              savedAt && !error
                ? html`<span class="popup-saved"
                    >${icons.success(18)}${t("form.savedHint", lang)}</span
                  >`
                : nothing
            }
            <button
              type="button"
              class="btn btn-primary ${saving ? "loading" : ""}"
              ?disabled=${saving}
              @click=${() => this.save()}
            >
              ${saving ? t("common.saving", lang) : t("common.save", lang)}
            </button>
          </div>
        </footer>
      </div>

      ${this.model.deleteConfirm ? this.renderDeleteConfirm() : nothing}
    `;
  }

  render() {
    const { lang, loaded, needsSetup, support } = this.model;

    if (needsSetup) {
      return html`
        <div class="popup-shell">
          <div class="popup-header">${this.renderTopbar()}</div>
          <div class="popup-empty">
            <div class="popup-empty-icon">${icons.globe(28)}</div>
            <h2 class="popup-empty-title">${t("intro.title", lang)}</h2>
            <p class="popup-empty-body">${t("intro.body", lang)}</p>
            <div class="popup-empty-actions">
              <button type="button" class="btn btn-primary" @click=${() => this.openOptions()}>
                ${t("intro.cta", lang)}
              </button>
            </div>
          </div>
        </div>
      `;
    }

    if (!loaded) {
      return html`<div class="popup-shell">
        <div class="popup-header">${this.renderTopbar()}</div>
        <div class="popup-loading text-secondary">${t("common.loading", lang)}</div>
      </div>`;
    }

    if (this.model.allDisabled) {
      return this.renderAllDisabled();
    }

    if (!support.supported) {
      return html`<div class="popup-shell">
        <div class="popup-header">${this.renderTopbar()}</div>
        ${this.renderUnsupported(support)}
      </div>`;
    }

    if (this.model.error && !this.model.capabilities) {
      return html`<div class="popup-shell">
        <div class="popup-header">${this.renderTopbar()}</div>
        ${this.renderLoadingError()}
      </div>`;
    }

    if (this.model.trashed) {
      return this.renderTrashed();
    }

    return this.renderBody();
  }
}

customElements.define("ldcn-bookmark-form", BookmarkForm);

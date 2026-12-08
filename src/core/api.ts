import type {
  Bookmark,
  BookmarkAsset,
  Bundle,
  CheckResponse,
  ExtensionMeta,
  SearchSyntaxPayload,
  Tag,
} from "./types.js";
import type { Instance } from "./config.js";
import { narrowQuery } from "./query.js";

/**
 * 端点全部用相对路径（不带前导斜杠），由 baseUrl 拼接，兼容子路径部署。
 * 构造时传入的 endpoints 覆盖这里的默认值；调用方从 extension-meta 拿到声明后
 * 应重新构造 LinkdingApi，后续请求才会走服务端给的路径。
 */
export const DEFAULT_ENDPOINTS: Record<string, string> = {
  bookmarks: "api/bookmarks/",
  bookmark: "api/bookmarks/{id}/",
  assets: "api/bookmarks/{id}/assets/",
  check: "api/bookmarks/check/",
  auto_tags: "api/bookmarks/auto-tags/",
  tags: "api/tags/",
  bundles: "api/bundles/",
  profile: "api/user/profile/",
  trash: "api/bookmarks/{id}/trash/",
  restore: "api/bookmarks/{id}/restore/",
  archive: "api/bookmarks/{id}/archive/",
  unarchive: "api/bookmarks/{id}/unarchive/",
  meta: "api/extension-meta/",
  singlefile: "api/bookmarks/singlefile/",
  snapshot: "api/bookmarks/{id}/snapshot/",
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string,
  ) {
    super(`HTTP ${status}: ${detail}`);
    this.name = "ApiError";
  }
}

/** 请求默认超时：服务端抓取/搜索偶尔会慢，但不能无限等，否则上层 UI 永远停在 loading。 */
const DEFAULT_TIMEOUT_MS = 45_000;
/** 大文件上传需要更久，单独放宽。 */
const UPLOAD_TIMEOUT_MS = 120_000;
/** 回收站探测只是 OPTIONS/404 判断，失败必须快速返回。 */
const PROBE_TIMEOUT_MS = 8_000;

export interface SaveOptions {
  /** 服务端是否跳过抓取（客户端已经带了完整元数据时为 true） */
  disableScraping?: boolean;
  /** 是否跳过 HTML 快照 */
  disableHtmlSnapshot?: boolean;
  /** 让服务端按提交的标签原样落库，不再按自动标签规则补齐 */
  disableAutoTags?: boolean;
}

export class LinkdingApi {
  constructor(
    private readonly instance: Instance,
    private readonly endpoints: Record<string, string> = DEFAULT_ENDPOINTS,
    private readonly searchSyntax: SearchSyntaxPayload | null = null,
  ) {}

  path(name: string, params: Record<string, string | number> = {}): string {
    const template = this.endpoints[name] ?? DEFAULT_ENDPOINTS[name] ?? name;
    return template.replace(/\{(\w+)\}/g, (_, key) => String(params[key] ?? ""));
  }

  private url(name: string, query?: Record<string, string | number>, params = {}): string {
    const path = this.path(name, params);
    const qs = query
      ? Object.entries(query)
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
          .join("&")
      : "";
    return `${this.instance.baseUrl}/${path}${qs ? `?${qs}` : ""}`;
  }

  private async request<T>(
    url: string,
    init: RequestInit = {},
    expected: number[] = [200],
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<T> {
    let response: Response;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const external = init.signal;
    const onExternalAbort = () => controller.abort();
    if (external) {
      if (external.aborted) controller.abort();
      else external.addEventListener("abort", onExternalAbort, { once: true });
    }
    try {
      try {
        // FormData 必须让浏览器自己带 boundary，手写 Content-Type 会让服务端解析失败
        const isForm = typeof FormData !== "undefined" && init.body instanceof FormData;
        response = await fetch(url, {
          ...init,
          signal: controller.signal,
          headers: {
            Authorization: `Token ${this.instance.token}`,
            ...(init.body && !isForm ? { "Content-Type": "application/json" } : {}),
            ...(init.headers ?? {}),
          },
        });
      } catch (error) {
        // 超时和断网必须区分：前者换一台/稍后重试，后者查网络/服务地址
        if (controller.signal.aborted && !(external?.aborted ?? false)) {
          throw new ApiError(408, `timeout after ${timeoutMs}ms`);
        }
        throw new ApiError(0, String(error));
      }

      if (!expected.includes(response.status)) {
        let detail = response.statusText || "request failed";
        try {
          const body = await response.json();
          detail = body?.detail ?? JSON.stringify(body);
        } catch {
          /* 非 JSON 错误体，保留 statusText */
        }
        throw new ApiError(response.status, detail);
      }

      if (response.status === 204) return undefined as T;
      return (await response.json()) as T;
    } finally {
      // 超时覆盖到响应体读完，避免头已返回但 body 卡住时永远不结束
      clearTimeout(timer);
      external?.removeEventListener("abort", onExternalAbort);
    }
  }

  async meta(): Promise<ExtensionMeta | null> {
    try {
      return await this.request<ExtensionMeta>(this.url("meta"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  async profile(): Promise<Record<string, any>> {
    return this.request(this.url("profile"));
  }

  async tags(limit = 5000): Promise<Tag[]> {
    const data = await this.request<{ results: Tag[] }>(this.url("tags", { limit, offset: 0 }));
    return data.results ?? [];
  }

  /** 书签资源列表；只用来定位最新快照，不需要把全部资产拉回来分析 */
  async assets(bookmarkId: number, limit = 1000): Promise<BookmarkAsset[]> {
    const data = await this.request<{ results?: BookmarkAsset[] } | BookmarkAsset[]>(
      this.url("assets", { limit, offset: 0 }, { id: bookmarkId }),
      {},
      [200],
      8_000,
    );
    return Array.isArray(data) ? data : (data.results ?? []);
  }

  /** 快照查看页：服务端 details 弹窗里的 Latest snapshot 用的是同一路由 */
  assetViewUrl(assetId: number): string {
    return `${this.instance.baseUrl}/assets/${assetId}`;
  }

  /** 阅读页：linkding 详情里的 Reader mode 路由 */
  readerViewUrl(bookmarkId: number): string {
    return `${this.instance.baseUrl}/bookmarks/${bookmarkId}/read`;
  }

  /**
   * 获取页面元数据。扩展不用服务端的 from_client 链路
   * （作者/预览图只有站点适配器拿得到），所以这里只保留普通模式。
   */
  async check(url: string): Promise<CheckResponse> {
    return this.request(this.url("check", { url }));
  }

  async autoTags(url: string): Promise<{
    auto_tags: string[];
    bookmark_exists: boolean;
    bookmark_is_deleted?: boolean;
    bookmark_id?: number | null;
  }> {
    return this.request(this.url("auto_tags", { url }));
  }

  /** 上传 SingleFile 抓下来的 HTML（服务端会自己 gzip 落盘） */
  async uploadSnapshot(url: string, html: Blob, filename = "snapshot.html"): Promise<void> {
    const form = new FormData();
    form.append("url", url);
    form.append("file", html, filename);
    await this.request(
      this.url("singlefile"),
      { method: "POST", body: form },
      [200, 201],
      UPLOAD_TIMEOUT_MS,
    );
  }

  /** 客户端抓取失败时请求服务端补建；实例未开启自动快照会返回 409 */
  async createSnapshot(id: number): Promise<void> {
    await this.request(
      this.url("snapshot", undefined, { id }),
      { method: "POST" },
      [200, 202, 204],
    );
  }

  /** 保存相关的查询串：和服务端 create/update 两个入口共用同一套开关 */
  private saveQuery(options: SaveOptions): string {
    const query: string[] = [];
    if (options.disableScraping) query.push("disable_scraping");
    if (options.disableHtmlSnapshot) query.push("disable_html_snapshot");
    if (options.disableAutoTags) query.push("disable_auto_tags");
    return query.length ? `?${query.join("&")}` : "";
  }

  async save(bookmark: Record<string, unknown>, options: SaveOptions = {}): Promise<Bookmark> {
    const url = `${this.instance.baseUrl}/${this.path("bookmarks")}${this.saveQuery(options)}`;
    return this.request<Bookmark>(
      url,
      { method: "POST", body: JSON.stringify(bookmark) },
      [200, 201],
    );
  }

  /** 已收藏的条目走 PATCH：url 是唯一键，重复 POST 会被服务端拒绝 */
  async update(
    id: number,
    bookmark: Record<string, unknown>,
    options: SaveOptions = {},
  ): Promise<Bookmark> {
    const url = `${this.instance.baseUrl}/${this.path("bookmark", { id })}${this.saveQuery(options)}`;
    return this.request<Bookmark>(url, { method: "PATCH", body: JSON.stringify(bookmark) }, [200]);
  }

  async archive(id: number): Promise<void> {
    await this.request(this.url("archive", undefined, { id }), { method: "POST" }, [204]);
  }

  async unarchive(id: number): Promise<void> {
    await this.request(this.url("unarchive", undefined, { id }), { method: "POST" }, [204]);
  }

  async trash(id: number): Promise<void> {
    await this.request(this.url("trash", undefined, { id }), { method: "POST" }, [204]);
  }

  /**
   * 判断实例是否提供回收站路由。用不存在的 id 发一个安全 POST：
   * 路由存在时 Django/DRF 返回 JSON 404，路由不存在时通常是 HTML 404。
   * 401/403 只代表认证/权限问题，不能当成路由存在的证据。
   * 不会碰到真实书签。
   */
  async probeTrash(): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    try {
      const response = await fetch(`${this.instance.baseUrl}/${this.path("trash", { id: 0 })}`, {
        method: "POST",
        headers: { Authorization: `Token ${this.instance.token}` },
        signal: controller.signal,
      });
      // 只有「不存在的 id」返回的 JSON 404 能证明路由存在；
      // 401/403 是认证问题，不能拿来推断实例有没有回收站。
      return (
        response.status === 404 &&
        (response.headers.get("content-type") ?? "").includes("application/json")
      );
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async restore(id: number): Promise<void> {
    await this.request(this.url("restore", undefined, { id }), { method: "POST" }, [204]);
  }

  async remove(id: number): Promise<void> {
    await this.request(this.url("bookmark", undefined, { id }), { method: "DELETE" }, [204]);
  }

  async searchPage(
    q: string,
    limit = 5,
    offset = 0,
    sort?: string,
    bundleId?: number | null,
  ): Promise<{ results: Bookmark[]; count: number }> {
    // 普通词只匹配 title/url（和结果列表显示的内容一致），
    // 靠改写查询串实现，不改服务端；显式 desc:/note: 条件原样保留
    const presenceNames = this.searchSyntax?.presence.length
      ? new Set(this.searchSyntax.presence.map((item) => item.name))
      : undefined;
    const fieldNames = this.searchSyntax?.fields.length
      ? new Set(this.searchSyntax.fields.map((item) => item.name))
      : undefined;
    const query: Record<string, string | number> = {
      q: narrowQuery(q, presenceNames, fieldNames),
      limit,
      offset,
    };
    if (sort) query.sort = sort;
    // 选中分类后：bundle=<id> 交给服务端套用该分类的筛选（分组自动取子树并集），
    // q 仍然有效，于是在分类里继续搜也能用
    if (bundleId) query.bundle = bundleId;
    const data = await this.request<{ results?: Bookmark[]; count?: number }>(
      this.url("bookmarks", query),
    );
    return { results: data.results ?? [], count: data.count ?? 0 };
  }

  /** 分类列表（bundle）；服务端没有该接口时应由能力判断跳过。 */
  async bundles(limit = 500): Promise<Bundle[]> {
    const data = await this.request<{ results?: Bundle[] }>(
      this.url("bundles", { limit, offset: 0 }),
    );
    return data.results ?? [];
  }

  async search(q: string, limit = 5): Promise<Bookmark[]> {
    return (await this.searchPage(q, limit, 0)).results;
  }
}

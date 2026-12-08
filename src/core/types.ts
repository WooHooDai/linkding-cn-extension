/** 服务端 API 的形状。只声明扩展真正读取的字段，其余字段忽略即可。 */
export interface Tag {
  name: string;
  /** 标签被引用的书签数，内核按它排序候选 */
  bookmark_count?: number;
  /** 服务端可选的拼音字段（全拼 / 首字母），用于标签补全 */
  pinyin_full?: string | null;
  pinyin_first?: string | null;
}

export interface Bookmark {
  id: number;
  url: string;
  title: string;
  description: string;
  notes?: string;
  author?: string;
  tag_names?: string[];
  preview_image_remote_url?: string;
  /** linkding 服务端生成的只读预览图地址 */
  preview_image_url?: string | null;
  unread: boolean;
  shared: boolean;
  is_archived?: boolean;
  is_deleted?: boolean;
  date_added?: string;
  date_modified?: string;
}

/** 书签资源（asset）的最小字段集，用来找最新快照 */
export interface BookmarkAsset {
  id: number;
  asset_type: string;
  status: string;
  date_created?: string;
  display_name?: string;
  content_type?: string;
}

/** 分类（bundle）：既是筛选器，也是一棵树的节点 */
export interface Bundle {
  id: number;
  name: string;
  parent?: number | null;
  icon?: string;
}

/** 浮层里展示用的分类条目：按树先序拍平，带上层级和完整路径 */
export interface FlatBundle {
  id: number;
  name: string;
  depth: number;
  path: string;
  icon?: string;
}

export interface WebsiteMetadata {
  url?: string;
  title?: string | null;
  description?: string | null;
  author?: string | null;
  preview_image?: string | null;
}

export interface CheckResponse {
  /** 部分服务端直接回传已存在的书签；其余只返回 bookmark_exists 布尔值 */
  bookmark: Bookmark | null;
  bookmark_exists?: boolean;
  /** auto-tags 轻量端点专用：存在但已被移入回收站 */
  bookmark_is_deleted?: boolean;
  /** 轻量端点可选回传 id，用于网页端删除时精确失效角标 */
  bookmark_id?: number | null;
  metadata: WebsiteMetadata;
  auto_tags?: string[];
}

export interface TagRules {
  max_suggestions: number;
  max_suggestions_compact: number;
  max_suggestions_search: number;
  cjk_after_non_cjk: boolean;
}

/** /api/extension-meta/ 的响应；不提供该端点的实例走能力嗅探 */
export interface SearchSyntaxField {
  name: string;
  label: string;
  value_source?: string | null;
}

export interface SearchSyntaxKeyword {
  name: string;
  label: string;
}

export interface SearchSyntaxPresence {
  name: string;
  label: string;
  dimension?: string | null;
}

/** `/api/extension-meta/` 下发的搜索语法；与页面里的 ld-search-syntax 同源 */
export interface SearchSyntaxPayload {
  fields: SearchSyntaxField[];
  keywords: SearchSyntaxKeyword[];
  presence: SearchSyntaxPresence[];
}

export interface ExtensionMeta {
  schema_version: number;
  rules_version: number;
  tag_rules: TagRules;
  capabilities: Record<string, boolean>;
  endpoints: Record<string, string>;
  search_syntax?: SearchSyntaxPayload;
  features?: {
    enable_sharing?: boolean;
    enable_public_sharing?: boolean;
    /** 实例是否会自动生成 HTML 快照 */
    enable_automatic_html_snapshots?: boolean;
  };
}

/**
 * 能力矩阵：扩展只按这里决定要不要显示对应 UI，不比较版本号，
 * 也不假设某个字段一定存在。
 */
export interface Capabilities {
  /** 走 /api/extension-meta/ 协商，还是靠字段嗅探 */
  metaAvailable: boolean;
  pinyinTags: boolean;
  /** check 接口是否同时返回规则标签 */
  autoTagsInCheck: boolean;
  /** 是否有不触发抓取的轻量端点 auto-tags */
  autoTagsEndpoint: boolean;
  /** 保存时按提交的标签原样落库（disable_auto_tags） */
  disableAutoTags: boolean;
  author: boolean;
  previewImageRemoteUrl: boolean;
  trash: boolean;
  archive: boolean;
  bundles: boolean;
  shareEnabled: boolean;
  /** 实例是否会自动生成 HTML 快照 */
  snapshotsEnabled: boolean;
  rulesVersion: number;
  tagRules: TagRules;
  /** 服务端声明的端点集合；请求层按它构造 LinkdingApi，能力面板也据此展示 */
  endpoints: Record<string, string>;
  /** 服务端下发的搜索语法；未下发时为空，调用方用内置兜底 */
  searchSyntax?: SearchSyntaxPayload | null;
}

/** 页面里抓到的元数据（字段名与 Draft 对齐） */
export interface PageMetadata {
  title: string;
  description: string;
  author: string;
  image: string;
}

export interface TabInfo {
  id?: number;
  url: string;
  title: string;
}

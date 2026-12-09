import { ApiError } from "../core/api.js";
import { browser } from "../core/storage.js";
import { apiFor } from "../core/capabilities.js";
import {
  activeInstance,
  isInstanceConfigured,
  loadConfig,
  usableInstances,
  type Instance,
} from "../core/config.js";
import {
  captureWithSingleFile,
  clearPanelNotice,
  getLastSingleFileFailure,
  setPanelNotice,
} from "../core/platform.js";
import { resolveLang, t, type Lang } from "../i18n/index.js";

/**
 * 快照任务的数据：保存动作发生在弹窗里，但抓取/上传必须在后台完成。
 *
 * 原因：SingleFile 首次抓取会打开它自己的选项页等待用户点「允许」，
 * 这会抢走焦点并让 action 弹窗关闭；如果请求从弹窗发出，授权完成后
 * 弹窗里的 Promise 和上传逻辑已经一起没了。
 */
export interface SnapshotRequest {
  bookmarkId: number;
  url: string;
  tabId?: number;
  instanceId?: string;
  /** 手动按钮：只走 SingleFile，抓取/上传失败时不做服务端补建 */
  manual?: boolean;
}

async function resolveInstance(instanceId?: string): Promise<Instance | null> {
  const config = await loadConfig();
  if (instanceId) {
    const exact = usableInstances(config).find((item) => item.id === instanceId);
    if (exact) return exact;
  }
  const current = activeInstance(config);
  return current && isInstanceConfigured(current) ? current : null;
}

function singleFileFailureReason(lang: Lang): string {
  const failure = getLastSingleFileFailure();
  if (failure.includes("timeout")) return t("notice.snapshotReasonTimeout", lang);
  if (failure.includes("compressed-content")) {
    return t("notice.snapshotReasonCompressed", lang);
  }
  if (failure.includes("no-tab")) return t("notice.snapshotReasonNoTab", lang);
  if (failure.includes("empty-content") || failure.includes("unsupported-content")) {
    return t("notice.snapshotReasonEmpty", lang);
  }
  if (
    failure.includes("not-installed-or-unauthorized") ||
    failure.includes("no-response") ||
    failure.toLowerCase().includes("could not establish connection") ||
    failure.toLowerCase().includes("receiving end does not exist")
  ) {
    return t("notice.snapshotReasonNotInstalled", lang);
  }
  return t("notice.snapshotReasonUnknown", lang);
}

/** 阅读页入口需要的上下文：有没有快照、能不能在当前标签页抓 */
export interface ReaderRequest {
  bookmarkId: number;
  url: string;
  readerUrl: string;
  tabId?: number;
  instanceId?: string;
  hasSnapshot: boolean;
  canCapture: boolean;
}

/** 抓取 + 上传的结果：失败时带上可以直接展示给用户的原因 */
type CaptureOutcome = { ok: true } | { ok: false; reason: string };

/**
 * 只走浏览器里的 SingleFile：抓取当前标签页并上传到实例。
 *
 * 这是唯一「生成快照」的地方，服务端补建在别处单独发起 —— 阅读页只调用这里，
 * 所以从结构上就不可能请求服务端生成。
 */
async function captureAndUpload(request: SnapshotRequest, lang: Lang): Promise<CaptureOutcome> {
  const instance = await resolveInstance(request.instanceId);
  if (!instance) {
    console.warn("[ldcn] 快照任务找不到可用实例");
    return { ok: false, reason: t("notice.snapshotReasonNoInstance", lang) };
  }

  const api = await apiFor(instance);
  try {
    const capture = await captureWithSingleFile(request.tabId);
    if (!capture) {
      console.warn("[ldcn] SingleFile 快照抓取失败", getLastSingleFileFailure());
      return { ok: false, reason: singleFileFailureReason(lang) };
    }
    try {
      await api.uploadSnapshot(request.url, capture.content, capture.filename);
      // 上传成功即代表服务端已生成资源并更新 latest_snapshot；立即结束，
      // 不能再让服务端补建，否则会出现“成功但提示补建失败”的假失败和重复快照。
      // 清理旧提示失败不能反过来把已经成功的上传判成失败。
      await clearPanelNotice(request.url).catch(() => {});
      return { ok: true };
    } catch (error) {
      console.warn("[ldcn] SingleFile 快照上传失败", error);
      return { ok: false, reason: t("notice.snapshotReasonUploadFailed", lang) };
    }
  } catch (error) {
    console.warn("[ldcn] SingleFile 快照抓取异常", error);
    return { ok: false, reason: t("notice.snapshotReasonUnknown", lang) };
  }
}

/**
 * 打开阅读页：没有快照就先让浏览器里的 SingleFile 生成并上传，成功才跳过去。
 *
 * 阅读页依赖快照，而打开它会让服务端自己抓页面生成一份 —— 这正是要避开的静默兜底。
 * 所以这里失败就只提示原因，不请求服务端，也不打开一个必然空着的阅读页。
 */
export async function openReader(request: ReaderRequest): Promise<boolean> {
  const lang = resolveLang((await loadConfig()).language);

  if (!request.hasSnapshot) {
    if (!request.canCapture) {
      // 这条书签不是当前页面：硬抓只会抓到别的页面，交给服务端又是静默兜底
      await setPanelNotice(request.url, t("notice.readerNeedsPage", lang));
      return false;
    }
    const outcome = await captureAndUpload(
      {
        bookmarkId: request.bookmarkId,
        url: request.url,
        tabId: request.tabId,
        instanceId: request.instanceId,
      },
      lang,
    );
    if (!outcome.ok) {
      await setPanelNotice(
        request.url,
        t("notice.readerSnapshotFailed", lang, { reason: outcome.reason }),
      );
      return false;
    }
  }

  await browser().tabs.create({ url: request.readerUrl });
  return true;
}

/**
 * 快照链路的唯一抓取方式就是浏览器里的 SingleFile：
 *   1. 抓取并上传成功 → 立即结束，避免服务端再生成一份
 *   2. 失败 → 明确记录原因；自动快照再由服务端按实例的自动快照设置决定是否补建
 *
 * 手动按钮（`manual: true`）只走 SingleFile，失败直接返回 false，不请求服务端补建。
 */
export async function finishSnapshot(request: SnapshotRequest): Promise<boolean> {
  const lang = resolveLang((await loadConfig()).language);
  const outcome = await captureAndUpload(request, lang);
  if (outcome.ok) return true;

  const reason = outcome.reason;

  // 手动按钮语义明确：只调用浏览器里的 SingleFile；失败就报原因，不碰服务端。
  if (request.manual) {
    await setPanelNotice(request.url, t("notice.snapshotFailedReason", lang, { reason }));
    return false;
  }

  if (!Number.isFinite(request.bookmarkId)) {
    await setPanelNotice(request.url, t("notice.snapshotFailedReason", lang, { reason }));
    return false;
  }

  // 只有「收藏时的自动快照」会走到这里请求服务端补建；阅读页与手动按钮都走不到。
  const instance = await resolveInstance(request.instanceId);
  if (!instance) return false;
  const api = await apiFor(instance);
  try {
    await api.createSnapshot(request.bookmarkId);
    await setPanelNotice(request.url, t("notice.snapshotServerFallback", lang, { reason }));
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      await setPanelNotice(request.url, t("notice.snapshotFailedServerDisabled", lang, { reason }));
    } else {
      console.warn("[ldcn] 服务端补建快照失败", error);
      await setPanelNotice(request.url, t("notice.snapshotFailedServerFailed", lang, { reason }));
    }
    return false;
  }
}

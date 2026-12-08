import { classifyPage } from "../core/page.js";
import { openPanel } from "../core/platform.js";
import { browser } from "../core/storage.js";
import { resolveLang, t } from "../i18n/index.js";
import { injectOverlayWhenReady, silentSave, type SilentSaveResult } from "./action.js";
import { currentInstance } from "./instance.js";

const api = browser();

/**
 * 旧版 macOS 默认键是 MacCtrl+L/F/S；Firefox 会把它显示成字面字符串。
 * 新版本已改为与 Windows 相同的 Alt+Shift，这里只在升级时把未被用户改过的旧默认键迁过去。
 */
const LEGACY_MAC_SHORTCUTS: Record<string, string> = {
  _execute_action: "MacCtrl+L",
  "search-bookmarks": "MacCtrl+F",
  "silent-bookmark": "MacCtrl+S",
};
const MAC_SHORTCUTS: Record<string, string> = {
  _execute_action: "Alt+Shift+L",
  "search-bookmarks": "Alt+Shift+F",
  "silent-bookmark": "Alt+Shift+S",
};

export async function migrateLegacyMacShortcuts(): Promise<void> {
  try {
    const platform = await api.runtime.getPlatformInfo();
    if (platform?.os !== "mac" || typeof api.commands?.update !== "function") return;
    const commands = await api.commands.getAll();
    await Promise.all(
      Object.entries(LEGACY_MAC_SHORTCUTS).map(async ([name, legacy]) => {
        if (commands.find((item: { name?: string }) => item.name === name)?.shortcut !== legacy)
          return;
        try {
          await api.commands.update({ name, shortcut: MAC_SHORTCUTS[name] });
        } catch {
          /* 快捷键被其它扩展占用时保留原值，用户仍可在 about:addons 里手动改 */
        }
      }),
    );
  } catch {
    /* commands API 不可用或平台信息读取失败时静默跳过 */
  }
}

type SilentSaveFn = (
  url: string,
  tabId?: number,
) => Promise<"saved" | "existing" | "trashed" | "no-instance" | "failed">;
type OpenPanelFn = (notice?: string) => Promise<void>;

/**
 * 静默收藏命令的决策：可收藏的网页直接存；无法收藏的页面、没有实例、
 * 回收站条目或保存失败时改为打开面板，避免只闪一下角标让用户不知道原因。
 */
export async function runSilentBookmark(
  url: string,
  tabId: number | undefined,
  save: SilentSaveFn = silentSave,
  open: OpenPanelFn = openPanel,
): Promise<void> {
  if (typeof tabId !== "number" || !classifyPage(url).supported) {
    await open();
    return;
  }

  let result: SilentSaveResult;
  try {
    result = await save(url, tabId);
  } catch {
    await open(t("notice.silentFailed", resolveLang()));
    return;
  }
  if (result === "saved" || result === "existing") return;

  // 静默失败不能只闪一下角标：打开面板并把原因带进去，用户才知道该修什么。
  const lang = resolveLang();
  const notice =
    result === "no-instance"
      ? t("notice.silentNoInstance", lang)
      : result === "trashed"
        ? t("notice.silentTrashed", lang)
        : t("notice.silentFailed", lang);
  await open(notice);
}

export function startCommandWatcher(): void {
  api.commands?.onCommand.addListener((command: string) => {
    if (command === "silent-bookmark") {
      void (async () => {
        const [tab] = await api.tabs.query({ active: true, currentWindow: true });
        await runSilentBookmark(typeof tab?.url === "string" ? tab.url : "", tab?.id);
      })();
      return;
    }

    if (command === "search-bookmarks") {
      void (async () => {
        const { instance } = await currentInstance();
        if (!instance) {
          // 没配实例就别开空壳窗口了，直接去设置页
          void api.runtime.openOptionsPage?.();
          return;
        }

        const [tab] = await api.tabs.query({ active: true, currentWindow: true });
        if (typeof tab?.id !== "number") return;

        // 页面可能还在加载（新标签页）：等它就绪再注入，最多 15s
        const injected = await injectOverlayWhenReady(tab.id, 15000);
        // chrome:// / PDF 阅读器等注入不了的页面，退回实例自己的书签页
        if (!injected) {
          await api.tabs.create({ url: `${instance.baseUrl}/bookmarks` });
        }
      })();
    }
  });
}

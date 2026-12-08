import { loadConfig } from "../core/config.js";
import { browser } from "../core/storage.js";
import { resolveLang, t } from "../i18n/index.js";

const api = browser();

export const MENU_ADD = "ldcn-add";
const MENU_SIGNATURE_KEY = "ldcn.menu-signature";

/**
 * 右键菜单只有一个入口：打开收藏面板（和点工具栏图标一样）。
 *
 * 菜单是持久化的，改标题/改语言后必须重建；只在 onInstalled 里建不够可靠
 * （开发时 reload 不一定触发），所以 SW 每次启动都按签名校验，签名没变就跳过。
 */
export async function ensureMenus(): Promise<void> {
  const config = await loadConfig();
  const lang = resolveLang(config.language);
  const title = t("menu.add", lang);
  // 菜单只服务「当前页 / 某个链接」：选中文字和图片走页面上的搜索或右键另存，
  // 不在这里堆入口，避免菜单过长和语义混淆。
  const contexts: chrome.contextMenus.ContextType[] = ["page", "link"];
  const signature = `${title}|${contexts.join(",")}|${api.runtime.getManifest?.().version ?? ""}`;

  const stored = await api.storage.local.get(MENU_SIGNATURE_KEY);
  if (stored?.[MENU_SIGNATURE_KEY] === signature) return;

  api.contextMenus.removeAll(() => {
    let failed = false;
    const done = () => {
      if (api.runtime.lastError) failed = true;
    };

    api.contextMenus.create({ id: MENU_ADD, title, contexts }, done);

    // 只有都建成功才记住签名：否则下次启动会以为已经建好，菜单永久缺失
    setTimeout(() => {
      if (!failed) void api.storage.local.set({ [MENU_SIGNATURE_KEY]: signature });
    }, 0);
  });
}

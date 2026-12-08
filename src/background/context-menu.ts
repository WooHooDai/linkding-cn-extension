import { openPanel } from "../core/platform.js";
import { browser } from "../core/storage.js";
import { MENU_ADD } from "./menu.js";

const api = browser();

export function startContextMenuWatcher(): void {
  api.contextMenus.onClicked.addListener((info: any) => {
    if (info.menuItemId !== MENU_ADD) return;

    // 右键「添加此链接」把链接交给弹窗；右键页面则打开当前页面弹窗
    if (typeof info.linkUrl === "string") {
      void openPanel(info.linkUrl);
      return;
    }
    void openPanel();
  });
}

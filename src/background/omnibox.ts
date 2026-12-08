import { apiFor } from "../core/capabilities.js";
import { loadConfig } from "../core/config.js";
import { browser } from "../core/storage.js";
import { resolveLang, t } from "../i18n/index.js";
import { currentInstance } from "./instance.js";

const api = browser();

/* ---------- omnibox：`ld 关键词` 直接搜本实例 ---------- */

export function startOmniboxWatcher(): void {
  api.omnibox.onInputStarted.addListener(() => {
    void (async () => {
      const { instance } = await currentInstance();
      api.omnibox.setDefaultSuggestion({
        description: instance
          ? t("omnibox.hint", resolveLang((await loadConfig()).language))
          : t("omnibox.unconfigured", resolveLang((await loadConfig()).language)),
      });
    })();
  });

  api.omnibox.onInputChanged.addListener((text: string, suggest: (items: any[]) => void) => {
    const query = text.trim();
    if (!query) {
      suggest([]);
      return;
    }
    void (async () => {
      const { instance } = await currentInstance();
      if (!instance) {
        suggest([]);
        return;
      }
      const client = await apiFor(instance);
      const results = await client.search(query, 6).catch(() => []);
      suggest(
        results.map((bookmark: any) => ({
          content: bookmark.url,
          description: `${bookmark.title || bookmark.url}  —  ${(bookmark.tag_names ?? []).join(" ")}`,
        })),
      );
    })();
  });

  api.omnibox.onInputEntered.addListener((content: string, disposition: string) => {
    void (async () => {
      const { instance } = await currentInstance();
      if (!instance || !content) return;

      // 选中建议时 content 是书签 URL，直接打开；手输关键词才去搜索页
      const isUrl = /^https?:\/\//i.test(content);
      const url = isUrl
        ? content
        : `${instance.baseUrl}/bookmarks?q=${encodeURIComponent(content)}`;

      switch (disposition) {
        case "currentTab":
          await api.tabs.update({ url });
          break;
        case "newBackgroundTab":
          await api.tabs.create({ url, active: false });
          break;
        default:
          await api.tabs.create({ url });
      }
    })();
  });
}

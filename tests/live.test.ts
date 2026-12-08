import { describe, expect, it, vi } from "vitest";
import { LinkdingApi } from "../src/core/api.js";
import { probeCapabilities } from "../src/core/capabilities.js";
import type { Instance } from "../src/core/config.js";
import { suggestTags } from "../src/core/kernel.js";
import { loadTags } from "../src/core/tags.js";

/**
 * 对真实实例的烟雾测试，默认跳过，避免日常 `npm run test` 依赖网络。
 *
 *   LDCN_SMOKE=1 LDCN_BASE_URL=http://localhost:8000 LDCN_TOKEN=xxx \
 *     npx vitest run tests/live.test.ts
 */
const baseUrl = process.env.LDCN_BASE_URL ?? "";
const token = process.env.LDCN_TOKEN ?? "";
const enabled = process.env.LDCN_SMOKE === "1" && Boolean(baseUrl && token);

function installChromeStorage() {
  const store = new Map<string, unknown>();
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: store.get(key) }),
        set: async (value: Record<string, unknown>) => {
          for (const [key, item] of Object.entries(value)) store.set(key, item);
        },
        remove: async (key: string) => {
          store.delete(key);
        },
      },
    },
  });
}

describe.skipIf(!enabled)("真实实例烟雾测试", () => {
  const instance: Instance = { id: "live", name: "live", baseUrl, token, enabled: true };

  it("extension-meta 协商拿到完整能力与规则版本", async () => {
    installChromeStorage();
    const capabilities = await probeCapabilities(new LinkdingApi(instance), instance, {
      force: true,
    });

    expect(capabilities.metaAvailable).toBe(true);
    expect(capabilities.disableAutoTags).toBe(true);
    expect(capabilities.trash).toBe(true);
    expect(capabilities.author).toBe(true);
    expect(capabilities.rulesVersion).toBeGreaterThan(0);
    expect(capabilities.tagRules.max_suggestions_compact).toBeGreaterThan(0);
  });

  it("全量标签可拉取，且拼音能命中中文标签", async () => {
    installChromeStorage();
    const api = new LinkdingApi(instance);
    const capabilities = await probeCapabilities(api, instance, { force: true });
    const tags = await loadTags(api, instance, capabilities, { force: true });

    expect(tags.length).toBeGreaterThan(100);
    const hits = suggestTags(tags, "zhongguo", capabilities.tagRules);
    if (capabilities.pinyinTags) {
      expect(hits.length).toBeGreaterThan(0);
    }
  });

  it("check 走服务端抓取（含站点适配器）并返回自动标签", async () => {
    installChromeStorage();
    const api = new LinkdingApi(instance);
    const response = await api.check("https://www.python.org/");

    expect(response.metadata.title).toBeTruthy();
    expect(Array.isArray(response.auto_tags)).toBe(true);
  });
});

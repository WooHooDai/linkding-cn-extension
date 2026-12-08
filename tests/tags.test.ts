import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Instance } from "../src/core/config.js";
import type { Capabilities, Tag } from "../src/core/types.js";
import { DEFAULT_TAG_RULES } from "../src/core/kernel.js";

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
  return store;
}

function capabilities(rulesVersion: number): Capabilities {
  return {
    metaAvailable: true,
    pinyinTags: true,
    autoTagsInCheck: true,
    autoTagsEndpoint: true,
    disableAutoTags: true,
    author: true,
    previewImageRemoteUrl: true,
    trash: true,
    archive: true,
    bundles: false,
    shareEnabled: true,
    snapshotsEnabled: true,
    rulesVersion,
    tagRules: DEFAULT_TAG_RULES,
    endpoints: {},
  };
}

const instance: Instance = {
  id: "i1",
  name: "linkding-cn 1",
  baseUrl: "https://ld.example.com",
  token: "token",
  enabled: true,
};

beforeEach(() => {
  vi.resetModules();
  installChromeStorage();
});

describe("loadTags", () => {
  it("拉全量后按内核排序，并缓存（同指纹同规则版本只拉一次）", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          results: [
            { name: "少", bookmark_count: 1 },
            { name: "多", bookmark_count: 9 },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const { LinkdingApi } = await import("../src/core/api.js");
    const { loadTags } = await import("../src/core/tags.js");

    const api = new LinkdingApi(instance);
    const first = await loadTags(api, instance, capabilities(1));
    expect(first.map((tag: Tag) => tag.name)).toEqual(["多", "少"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const second = await loadTags(api, instance, capabilities(1));
    expect(second.map((tag: Tag) => tag.name)).toEqual(["多", "少"]);
    // 命中缓存，没有再发请求
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rules_version 变化让缓存失效，排序规则升级后插件立即跟上", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify({ results: [{ name: "中国", bookmark_count: 3 }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { LinkdingApi } = await import("../src/core/api.js");
    const { loadTags } = await import("../src/core/tags.js");

    const api = new LinkdingApi(instance);
    await loadTags(api, instance, capabilities(1));
    await loadTags(api, instance, capabilities(2));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

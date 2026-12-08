import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LinkdingApi } from "../src/core/api.js";
import { probeCapabilities } from "../src/core/capabilities.js";
import type { Instance } from "../src/core/config.js";

function installChrome() {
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

const instance: Instance = {
  id: "i1",
  name: "linkding-cn 1",
  baseUrl: "https://ld.example.com",
  token: "token",
  enabled: true,
};

const meta = {
  schema_version: 1,
  rules_version: 0,
  tag_rules: {},
  capabilities: { search_syntax: true },
  endpoints: {},
  search_syntax: {
    fields: [{ name: "future", label: "Future field" }],
    keywords: [],
    presence: [{ name: "future", label: "Future presence" }],
  },
};

beforeEach(() => {
  installChrome();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("extension-meta 搜索语法", () => {
  it("probe 后把 search_syntax 存进能力缓存", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(meta), { status: 200 })),
    );

    const capabilities = await probeCapabilities(new LinkdingApi(instance), instance);

    expect(capabilities.searchSyntax?.fields).toEqual([
      { name: "future", label: "Future field", value_source: null },
    ]);
    expect(capabilities.searchSyntax?.presence).toEqual([
      { name: "future", label: "Future presence", dimension: null },
    ]);
  });
});

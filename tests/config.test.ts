import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONFIG,
  activeInstance,
  createInstance,
  migrateConfig,
  nextInstanceName,
  normalizeBaseUrl,
  normalizeRetentionSeconds,
} from "../src/core/config.js";

describe("normalizeBaseUrl", () => {
  it("补协议、去尾部斜杠", () => {
    expect(normalizeBaseUrl("linkding.example.com")).toBe("https://linkding.example.com");
    expect(normalizeBaseUrl("https://linkding.example.com/")).toBe("https://linkding.example.com");
  });

  it("保留子路径部署的路径（LD_CONTEXT_PATH）", () => {
    expect(normalizeBaseUrl("https://example.com/linkding/")).toBe("https://example.com/linkding");
    expect(normalizeBaseUrl("http://192.168.1.10:9090/sub")).toBe("http://192.168.1.10:9090/sub");
  });

  it("丢弃查询串和锚点", () => {
    expect(normalizeBaseUrl("https://example.com/?q=1#top")).toBe("https://example.com");
  });

  it("空值抛错，交给调用方提示用户", () => {
    expect(() => normalizeBaseUrl("   ")).toThrow();
  });
});

describe("migrateConfig", () => {
  it("旧版单一实例迁移成一个带名字的实例", () => {
    const config = migrateConfig({ baseUrl: "https://a.b", token: "t" });
    expect(config.instances).toHaveLength(1);
    expect(config.instances[0].name).toBe("linkding-cn 1");
    expect(config.instances[0].baseUrl).toBe("https://a.b");
    expect(config.activeInstanceId).toBe(config.instances[0].id);
  });

  it("旧版的废弃字段不再保留，主题沿用到新开关", () => {
    const config = migrateConfig({
      baseUrl: "https://a.b",
      token: "t",
      defaultTags: "x",
      unreadDefault: "on",
      theme: "dark",
      autoClose: true,
    } as never);
    expect(config.autoClose).toBe(true);
    // 旧的「默认标签」迁移成「快捷标签」
    expect(config.quickTags).toBe("x");
    // 主题重新成为正式设置，旧值直接沿用
    expect(config.theme).toBe("dark");
    expect(config).not.toHaveProperty("unreadDefault");
  });

  it("主题默认跟随系统，认不出取值就回落", () => {
    expect(DEFAULT_CONFIG.theme).toBe("auto");
    expect(migrateConfig({}).theme).toBe("auto");
    expect(migrateConfig({ theme: "light" } as never).theme).toBe("light");
    expect(migrateConfig({ theme: "auto" } as never).theme).toBe("auto");
    expect(migrateConfig({ theme: "sepia" } as never).theme).toBe("auto");
  });

  it("已经是多实例配置时原样保留，失效的 active 回落到第一个", () => {
    const instances = [
      { id: "a", name: "A", baseUrl: "https://a.b", token: "t", enabled: true },
      { id: "b", name: "B", baseUrl: "https://c.d", token: "t", enabled: true },
    ];
    expect(migrateConfig({ instances, activeInstanceId: "b" }).activeInstanceId).toBe("b");
    expect(migrateConfig({ instances, activeInstanceId: "zz" }).activeInstanceId).toBe("a");
  });

  it("不再保留静默保存开关，旧配置里的字段被忽略", () => {
    expect(DEFAULT_CONFIG).not.toHaveProperty("silentSave");
    const config = migrateConfig({
      baseUrl: "https://a.b",
      token: "t",
      silentSave: true,
    } as never);
    expect(config).not.toHaveProperty("silentSave");
  });

  it("空配置不产生实例", () => {
    expect(migrateConfig({}).instances).toEqual([]);
    expect(DEFAULT_CONFIG.instances).toEqual([]);
  });

  it("搜索保留默认从不、限时默认 60 秒", () => {
    expect(DEFAULT_CONFIG.searchRetention).toBe("never");
    expect(DEFAULT_CONFIG.searchRetentionSeconds).toBe(60);
    expect(migrateConfig({}).searchRetention).toBe("never");
    expect(migrateConfig({}).searchRetentionSeconds).toBe(60);
  });

  it("迁移搜索保留设置并修正越界秒数", () => {
    const config = migrateConfig({
      searchRetention: "timed",
      searchRetentionSeconds: 999999,
    } as never);
    expect(config.searchRetention).toBe("timed");
    expect(config.searchRetentionSeconds).toBe(86400);
    expect(normalizeRetentionSeconds(0)).toBe(1);
    expect(normalizeRetentionSeconds("15")).toBe(15);
    expect(normalizeRetentionSeconds("nope")).toBe(60);
  });
});

describe("实例辅助", () => {
  it("默认名递增且避开已有编号", () => {
    const first = createInstance([]);
    expect(first.name).toBe("linkding-cn 1");
    const second = createInstance([first]);
    expect(second.name).toBe("linkding-cn 2");
    expect(nextInstanceName([{ ...first, name: "linkding-cn 2" }])).toBe("linkding-cn 3");
  });

  it("activeInstance 找不到就回落到第一个", () => {
    const instance = createInstance([], { baseUrl: "https://a.b", token: "t" });
    const config = { ...DEFAULT_CONFIG, instances: [instance], activeInstanceId: "nope" };
    expect(activeInstance(config)?.id).toBe(instance.id);
  });

  it("地址或令牌不全、或被禁用的实例不作为当前实例", () => {
    const empty = createInstance([], { name: "empty" });
    const ready = createInstance([], { baseUrl: "https://a.b", token: "t" });
    const disabled = { ...ready, id: "off", enabled: false };
    expect(activeInstance({ ...DEFAULT_CONFIG, instances: [empty] })).toBeNull();
    expect(activeInstance({ ...DEFAULT_CONFIG, instances: [empty, ready] })?.id).toBe(ready.id);
    expect(
      activeInstance({
        ...DEFAULT_CONFIG,
        instances: [disabled],
        activeInstanceId: disabled.id,
      }),
    ).toBeNull();
  });
});

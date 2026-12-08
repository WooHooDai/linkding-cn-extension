import { afterEach, describe, expect, it, vi } from "vitest";
import { LinkdingApi } from "../src/core/api.js";
import type { Instance } from "../src/core/config.js";

const instance: Instance = {
  id: "i1",
  name: "linkding-cn 1",
  baseUrl: "https://ld.example.com",
  token: "token",
  enabled: true,
};

function stubFetch(status = 200, body: unknown = {}) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
  return calls;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("LinkdingApi 请求头", () => {
  it("JSON 请求带 application/json，并带上 Token", async () => {
    const calls = stubFetch(201, { id: 1 });

    await new LinkdingApi(instance).save({ url: "https://a.b" });

    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Token token");
    expect(headers["Content-Type"]).toBe("application/json");
  });

  it("FormData 不手写 Content-Type，交给浏览器带 multipart boundary", async () => {
    const calls = stubFetch(201);

    await new LinkdingApi(instance).uploadSnapshot(
      "https://a.b",
      new Blob(["<html/>"], { type: "text/html" }),
    );

    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBeUndefined();
    expect(calls[0].init.body).toBeInstanceOf(FormData);
  });

  it("assets 解析分页结果，并提供快照查看页地址", async () => {
    const calls = stubFetch(200, {
      results: [{ id: 3, asset_type: "snapshot", status: "complete" }],
    });
    const api = new LinkdingApi(instance);

    const assets = await api.assets(7);

    expect(assets).toHaveLength(1);
    expect(new URL(calls[0].url).pathname).toBe("/api/bookmarks/7/assets/");
    expect(new URL(calls[0].url).searchParams.get("limit")).toBe("1000");
    expect(api.assetViewUrl(3)).toBe("https://ld.example.com/assets/3");
    expect(api.readerViewUrl(7)).toBe("https://ld.example.com/bookmarks/7/read");
  });

  it("服务端未开启自动快照时，createSnapshot 的 409 会抛出给调用方", async () => {
    stubFetch(409, { error: "Automatic HTML snapshots are disabled." });

    await expect(new LinkdingApi(instance).createSnapshot(1)).rejects.toMatchObject({
      status: 409,
    });
  });

  it("+ / - 存在性语法原样发给服务端，不被标题收窄改写", async () => {
    const calls = stubFetch(200, { results: [], count: 0 });

    await new LinkdingApi(instance).searchPage("+tag -favicon");

    expect(new URL(calls[0].url).searchParams.get("q")).toBe("+tag -favicon");
  });

  it("服务端新增的 presence 名字会进入请求改写规则", async () => {
    const calls = stubFetch(200, { results: [], count: 0 });
    const syntax = {
      fields: [],
      keywords: [],
      presence: [{ name: "future", label: "Future" }],
    };

    await new LinkdingApi(instance, undefined, syntax).searchPage("+future");

    expect(new URL(calls[0].url).searchParams.get("q")).toBe("+future");
  });

  it("服务端新增的字段名不会被标题收窄改写", async () => {
    const calls = stubFetch(200, { results: [], count: 0 });
    const syntax = {
      fields: [{ name: "future", label: "Future" }],
      keywords: [],
      presence: [],
    };

    await new LinkdingApi(instance, undefined, syntax).searchPage("future:foo");

    expect(new URL(calls[0].url).searchParams.get("q")).toBe("future:foo");
  });

  it("请求超时抛出 408，而不是无限等待", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          }),
      ),
    );

    const pending = new LinkdingApi(instance).save({ url: "https://a.b" });
    const assertion = expect(pending).rejects.toMatchObject({ status: 408 });
    await vi.advanceTimersByTimeAsync(45_000);
    await assertion;
  });

  it("非 2xx 抛出带状态码与服务端 detail 的 ApiError", async () => {
    stubFetch(400, { detail: "title: 不能为空" });

    await expect(new LinkdingApi(instance).save({ url: "" })).rejects.toMatchObject({
      status: 400,
      detail: "title: 不能为空",
    });
  });
});

describe("LinkdingApi.probeTrash", () => {
  it("不存在的 id 返回 JSON 404，说明回收站路由存在", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ detail: "No Bookmark" }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );
    await expect(new LinkdingApi(instance).probeTrash()).resolves.toBe(true);
  });

  it("401 是认证问题，不能说明回收站路由存在", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ detail: "Invalid token" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );
    await expect(new LinkdingApi(instance).probeTrash()).resolves.toBe(false);
  });

  it("HTML 404 说明实例没有回收站路由", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("Not Found", {
            status: 404,
            headers: { "Content-Type": "text/html" },
          }),
      ),
    );
    await expect(new LinkdingApi(instance).probeTrash()).resolves.toBe(false);
  });
});

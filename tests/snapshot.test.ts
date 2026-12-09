import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/core/api.js";

const mocks = vi.hoisted(() => ({
  loadConfig: vi.fn(),
  activeInstance: vi.fn(),
  usableInstances: vi.fn(),
  isInstanceConfigured: vi.fn(),
  apiFor: vi.fn(),
  captureWithSingleFile: vi.fn(),
  getLastSingleFileFailure: vi.fn(),
  setPanelNotice: vi.fn(),
  clearPanelNotice: vi.fn(),
  resolveLang: vi.fn(),
  t: vi.fn(),
  uploadSnapshot: vi.fn(),
  createSnapshot: vi.fn(),
  createTab: vi.fn(),
}));

vi.mock("../src/core/config.js", () => ({
  loadConfig: mocks.loadConfig,
  activeInstance: mocks.activeInstance,
  usableInstances: mocks.usableInstances,
  isInstanceConfigured: mocks.isInstanceConfigured,
}));

vi.mock("../src/core/capabilities.js", () => ({
  apiFor: mocks.apiFor,
}));

vi.mock("../src/core/platform.js", () => ({
  captureWithSingleFile: mocks.captureWithSingleFile,
  getLastSingleFileFailure: mocks.getLastSingleFileFailure,
  setPanelNotice: mocks.setPanelNotice,
  clearPanelNotice: mocks.clearPanelNotice,
}));

vi.mock("../src/i18n/index.js", () => ({
  resolveLang: mocks.resolveLang,
  t: mocks.t,
}));

vi.mock("../src/core/storage.js", () => ({
  browser: () => ({ tabs: { create: mocks.createTab } }),
}));

import { finishSnapshot, openReader } from "../src/background/snapshot.js";

const instance = {
  id: "i1",
  name: "linkding-cn 1",
  baseUrl: "https://ld.example",
  token: "token",
  enabled: true,
};
const capture = {
  content: new Blob(["<html>snapshot</html>"], { type: "text/html" }),
  filename: "snapshot.html",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.loadConfig.mockResolvedValue({ language: "zh", instances: [instance] });
  mocks.usableInstances.mockReturnValue([instance]);
  mocks.activeInstance.mockReturnValue(instance);
  mocks.isInstanceConfigured.mockReturnValue(true);
  mocks.apiFor.mockResolvedValue({
    uploadSnapshot: mocks.uploadSnapshot,
    createSnapshot: mocks.createSnapshot,
  });
  mocks.resolveLang.mockReturnValue("zh");
  mocks.t.mockImplementation((key: string) => key);
  mocks.getLastSingleFileFailure.mockReturnValue("not-installed-or-unauthorized");
  mocks.captureWithSingleFile.mockResolvedValue(capture);
  mocks.uploadSnapshot.mockResolvedValue(undefined);
  mocks.createSnapshot.mockResolvedValue(undefined);
  mocks.setPanelNotice.mockResolvedValue(undefined);
  mocks.clearPanelNotice.mockResolvedValue(undefined);
  mocks.createTab.mockResolvedValue({ id: 12 });
});

describe("finishSnapshot：手动按钮只用 SingleFile", () => {
  it("SingleFile 上传成功即返回，不触发服务端补建", async () => {
    const result = await finishSnapshot({
      bookmarkId: 7,
      url: "https://example.com/",
      tabId: 3,
      instanceId: "i1",
      manual: true,
    });

    expect(result).toBe(true);
    expect(mocks.uploadSnapshot).toHaveBeenCalledWith(
      "https://example.com/",
      capture.content,
      "snapshot.html",
    );
    expect(mocks.createSnapshot).not.toHaveBeenCalled();
    expect(mocks.clearPanelNotice).toHaveBeenCalledWith("https://example.com/");
  });

  it("清理旧提示失败时，不能把已成功的上传判成失败", async () => {
    mocks.clearPanelNotice.mockRejectedValue(new Error("storage failed"));

    const result = await finishSnapshot({
      bookmarkId: 7,
      url: "https://example.com/",
      tabId: 3,
      instanceId: "i1",
      manual: true,
    });

    expect(result).toBe(true);
    expect(mocks.createSnapshot).not.toHaveBeenCalled();
  });

  it("SingleFile 上传失败时明确提示原因，不补建", async () => {
    mocks.uploadSnapshot.mockRejectedValue(new Error("upload failed"));

    const result = await finishSnapshot({
      bookmarkId: 7,
      url: "https://example.com/",
      tabId: 3,
      manual: true,
    });

    expect(result).toBe(false);
    expect(mocks.createSnapshot).not.toHaveBeenCalled();
    expect(mocks.setPanelNotice).toHaveBeenCalledWith(
      "https://example.com/",
      "notice.snapshotFailedReason",
    );
  });

  it("SingleFile 抓取失败时也不补建", async () => {
    mocks.captureWithSingleFile.mockResolvedValue(null);

    const result = await finishSnapshot({
      bookmarkId: 7,
      url: "https://example.com/",
      tabId: 3,
      manual: true,
    });

    expect(result).toBe(false);
    expect(mocks.createSnapshot).not.toHaveBeenCalled();
  });
});

describe("openReader：阅读页依赖快照", () => {
  const readerUrl = "https://ld.example/bookmarks/7/read";

  it("已有快照时直接打开阅读页，不碰 SingleFile", async () => {
    const opened = await openReader({
      bookmarkId: 7,
      url: "https://example.com/",
      readerUrl,
      tabId: 3,
      instanceId: "i1",
      hasSnapshot: true,
      canCapture: true,
    });

    expect(opened).toBe(true);
    expect(mocks.createTab).toHaveBeenCalledWith({ url: readerUrl });
    expect(mocks.captureWithSingleFile).not.toHaveBeenCalled();
    expect(mocks.createSnapshot).not.toHaveBeenCalled();
  });

  it("没有快照时先用 SingleFile 生成并上传，成功后才打开阅读页", async () => {
    const opened = await openReader({
      bookmarkId: 7,
      url: "https://example.com/",
      readerUrl,
      tabId: 3,
      instanceId: "i1",
      hasSnapshot: false,
      canCapture: true,
    });

    expect(opened).toBe(true);
    expect(mocks.captureWithSingleFile).toHaveBeenCalledWith(3);
    expect(mocks.uploadSnapshot).toHaveBeenCalled();
    expect(mocks.createSnapshot).not.toHaveBeenCalled();
    expect(mocks.createTab).toHaveBeenCalledWith({ url: readerUrl });
  });

  it("没有快照且 SingleFile 抓取失败：提示原因，不补建、不打开阅读页", async () => {
    mocks.captureWithSingleFile.mockResolvedValue(null);

    const opened = await openReader({
      bookmarkId: 7,
      url: "https://example.com/",
      readerUrl,
      tabId: 3,
      instanceId: "i1",
      hasSnapshot: false,
      canCapture: true,
    });

    expect(opened).toBe(false);
    // 关键：不能静默改用服务端生成
    expect(mocks.createSnapshot).not.toHaveBeenCalled();
    expect(mocks.setPanelNotice).toHaveBeenCalledWith(
      "https://example.com/",
      "notice.readerSnapshotFailed",
    );
    expect(mocks.createTab).not.toHaveBeenCalled();
  });

  it("没有快照且上传失败：同样只提示，不补建", async () => {
    mocks.uploadSnapshot.mockRejectedValue(new Error("upload failed"));

    const opened = await openReader({
      bookmarkId: 7,
      url: "https://example.com/",
      readerUrl,
      tabId: 3,
      instanceId: "i1",
      hasSnapshot: false,
      canCapture: true,
    });

    expect(opened).toBe(false);
    expect(mocks.createSnapshot).not.toHaveBeenCalled();
    expect(mocks.createTab).not.toHaveBeenCalled();
  });

  it("没有可用实例时只提示，不请求服务端", async () => {
    mocks.activeInstance.mockReturnValue(null);
    mocks.usableInstances.mockReturnValue([]);
    mocks.isInstanceConfigured.mockReturnValue(false);

    const opened = await openReader({
      bookmarkId: 7,
      url: "https://example.com/",
      readerUrl,
      tabId: 3,
      hasSnapshot: false,
      canCapture: true,
    });

    expect(opened).toBe(false);
    expect(mocks.createSnapshot).not.toHaveBeenCalled();
    expect(mocks.setPanelNotice).toHaveBeenCalledWith(
      "https://example.com/",
      "notice.readerSnapshotFailed",
    );
    expect(mocks.createTab).not.toHaveBeenCalled();
  });

  it("书签不是当前页面：不硬抓，提示先打开那条书签", async () => {
    const opened = await openReader({
      bookmarkId: 7,
      url: "https://example.com/other",
      readerUrl,
      tabId: 3,
      instanceId: "i1",
      hasSnapshot: false,
      canCapture: false,
    });

    expect(opened).toBe(false);
    expect(mocks.captureWithSingleFile).not.toHaveBeenCalled();
    expect(mocks.createSnapshot).not.toHaveBeenCalled();
    expect(mocks.setPanelNotice).toHaveBeenCalledWith(
      "https://example.com/other",
      "notice.readerNeedsPage",
    );
    expect(mocks.createTab).not.toHaveBeenCalled();
  });
});

describe("finishSnapshot：自动快照", () => {
  it("SingleFile 上传成功后立即结束，不再调用服务端补建", async () => {
    const result = await finishSnapshot({
      bookmarkId: 8,
      url: "https://example.com/auto",
      tabId: 4,
    });

    expect(result).toBe(true);
    expect(mocks.createSnapshot).not.toHaveBeenCalled();
  });

  it("SingleFile 失败后只请求服务端补建，由服务端设置决定结果", async () => {
    mocks.captureWithSingleFile.mockResolvedValue(null);

    const result = await finishSnapshot({
      bookmarkId: 8,
      url: "https://example.com/auto",
      tabId: 4,
    });

    expect(result).toBe(true);
    expect(mocks.createSnapshot).toHaveBeenCalledWith(8);
    expect(mocks.setPanelNotice).toHaveBeenCalledWith(
      "https://example.com/auto",
      "notice.snapshotServerFallback",
    );
  });

  it("服务端未开启自动快照时，明确提示未补建", async () => {
    mocks.captureWithSingleFile.mockResolvedValue(null);
    mocks.createSnapshot.mockRejectedValue(new ApiError(409, "disabled"));

    const result = await finishSnapshot({
      bookmarkId: 8,
      url: "https://example.com/auto",
      tabId: 4,
    });

    expect(result).toBe(false);
    expect(mocks.setPanelNotice).toHaveBeenCalledWith(
      "https://example.com/auto",
      "notice.snapshotFailedServerDisabled",
    );
  });
});

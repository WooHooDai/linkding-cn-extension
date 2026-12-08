import { describe, expect, it, vi } from "vitest";
import { runSilentBookmark } from "../src/background/commands.js";

type Result = "saved" | "existing" | "trashed" | "no-instance" | "failed";

function deps(result: Result = "saved", throws = false) {
  const save = vi.fn(async (_url: string, _tabId?: number): Promise<Result> => {
    if (throws) throw new Error("network down");
    return result;
  });
  const open = vi.fn(async () => {});
  return { save, open };
}

describe("静默收藏命令", () => {
  it("可收藏网页直接静默保存，不弹面板", async () => {
    const { save, open } = deps();
    await runSilentBookmark("https://example.com/a", 7, save, open);
    expect(save).toHaveBeenCalledWith("https://example.com/a", 7);
    expect(open).not.toHaveBeenCalled();
  });

  it.each(["chrome://settings", "edge://extensions", "file:///tmp/a.html", "about:blank"])(
    "无法收藏的页面 %s 打开面板说明原因",
    async (url) => {
      const { save, open } = deps();
      await runSilentBookmark(url, 7, save, open);
      expect(save).not.toHaveBeenCalled();
      expect(open).toHaveBeenCalledTimes(1);
    },
  );

  it("拿不到标签页地址或 tabId 时也打开面板", async () => {
    const { save, open } = deps();
    await runSilentBookmark("", undefined, save, open);
    expect(save).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it.each(["trashed", "no-instance", "failed"] as Result[])(
    "保存结果 %s 时弹面板提醒",
    async (result) => {
      const { save, open } = deps(result);
      await runSilentBookmark("https://example.com/a", 7, save, open);
      expect(save).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["saved", "existing"] as Result[])("保存结果 %s 时保持静默", async (result) => {
    const { save, open } = deps(result);
    await runSilentBookmark("https://example.com/a", 7, save, open);
    expect(open).not.toHaveBeenCalled();
  });

  it("保存过程抛异常时也要弹面板，不能静默失败", async () => {
    const { save, open } = deps("saved", true);
    await runSilentBookmark("https://example.com/a", 7, save, open);
    expect(open).toHaveBeenCalledTimes(1);
  });
});

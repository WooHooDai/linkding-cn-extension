import { describe, expect, it } from "vitest";
import { errorMessage, t, type TranslationKey, translationKeys } from "../src/i18n/index.js";

describe("i18n", () => {
  it("按状态码给出可执行的错误提示，而不是裸状态码", () => {
    expect(errorMessage(401, "zh")).toBe(t("error.unauthorized", "zh"));
    expect(errorMessage(0, "zh")).toBe(t("error.network", "zh"));
    expect(errorMessage(404, "en")).toBe(t("error.notFound", "en"));
  });

  it("未知 key 回落到 key 本身，避免界面出现 undefined", () => {
    expect(t("nope.key" as TranslationKey, "zh")).toBe("nope.key");
  });

  it("中英文 key 完全对齐（缺一条就红）", () => {
    expect(translationKeys("en")).toEqual(translationKeys("zh"));
  });
});

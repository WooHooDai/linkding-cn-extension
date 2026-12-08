import { defineConfig } from "vite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));

/**
 * background 单独构建：输出单个 IIFE，避免 ESM 在 Firefox event page 里的兼容问题，
 * 也避免和 popup 共享 chunk。必须在主构建之后跑（主构建会清空 outDir）。
 */
export default defineConfig(({ mode }) => ({
  root: resolve(root, "src"),
  build: {
    outDir: resolve(root, "dist", mode === "firefox" ? "firefox" : "chrome"),
    emptyOutDir: false,
    sourcemap: true,
    target: "es2022",
    rollupOptions: {
      input: resolve(root, "src/background.ts"),
      output: {
        format: "iife",
        entryFileNames: "background.js",
        inlineDynamicImports: true,
      },
    },
  },
}));

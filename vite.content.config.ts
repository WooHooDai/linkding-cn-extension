import { defineConfig } from "vite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));

/**
 * 页面内浮层脚本单独构建成 IIFE：background 用 scripting.executeScript({files}) 注入，
 * 必须是一个不依赖 import 的独立文件（也不能带 hash，注入路径要固定）。
 */
export default defineConfig(({ mode }) => ({
  root: resolve(root, "src"),
  build: {
    outDir: resolve(root, "dist", mode === "firefox" ? "firefox" : "chrome"),
    emptyOutDir: false,
    sourcemap: true,
    target: "es2022",
    rollupOptions: {
      input: resolve(root, "src/content/search-overlay.ts"),
      output: {
        format: "iife",
        entryFileNames: "search-overlay.js",
        inlineDynamicImports: true,
      },
    },
  },
}));

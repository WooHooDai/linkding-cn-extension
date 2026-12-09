import { defineConfig } from "vite";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));

function platformOf(mode) {
  return mode === "firefox" ? "firefox" : "chrome";
}

/**
 * 主构建：popup / options / search 三个页面 + 生成对应平台的 manifest + 拷贝 public/。
 * background 单独用 vite.background.config.ts 打成 IIFE（见 package.json 脚本顺序），
 * 这样 Chrome 的 service worker 与 Firefox 的 event page 都能用经典脚本加载，
 * 不必赌各浏览器对 `type: "module"` 的支持差异。
 */
export default defineConfig(({ mode }) => {
  const platform = platformOf(mode);
  const outDir = resolve(root, "dist", platform);

  return {
    root: resolve(root, "src"),
    publicDir: resolve(root, "public"),
    build: {
      outDir,
      emptyOutDir: true,
      sourcemap: true,
      target: "es2022",
      rollupOptions: {
        input: {
          popup: resolve(root, "src/popup/index.html"),
          options: resolve(root, "src/options/index.html"),
          // 搜索专用页：注入不了浮层的页面在这里搜，路径必须固定成 search/index.html
          search: resolve(root, "src/search/index.html"),
        },
        output: {
          entryFileNames: "assets/[name]-[hash].js",
          chunkFileNames: "assets/[name]-[hash].js",
          assetFileNames: "assets/[name]-[hash][extname]",
        },
      },
    },
    plugins: [
      {
        name: "ldcn-manifest",
        closeBundle() {
          const base = JSON.parse(
            readFileSync(resolve(root, "src/manifest.base.json"), "utf8"),
          );
          // 版本只在 package.json 维护，manifest 由构建生成，避免两处漂移
          const { version } = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
          const background =
            platform === "firefox"
              ? { scripts: ["background.js"] }
              : { service_worker: "background.js" };
          const manifest = { ...base, version, background };
          // 各家的自有字段互不识别：不给 Chrome 塞 gecko，也不给 Firefox 塞
          // minimum_chrome_version，避免安装页出现「未知清单键」告警。
          if (platform === "chrome") {
            delete manifest.browser_specific_settings;
            // chrome.runtime.getURL("/_favicon/...") 需要 favicon 权限；
            // Firefox 没有这个虚拟路径，声明了反而会被当成未知权限
            manifest.permissions = [...new Set([...(base.permissions ?? []), "favicon"])];
          } else {
            delete manifest.minimum_chrome_version;
          }
          mkdirSync(outDir, { recursive: true });
          writeFileSync(
            resolve(outDir, "manifest.json"),
            JSON.stringify(manifest, null, 2) + "\n",
          );
        },
      },
    ],
  };
});

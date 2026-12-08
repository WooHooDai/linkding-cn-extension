import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(root, "..");
const version = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8")).version;

for (const platform of ["chrome", "firefox"]) {
  const distDir = resolve(repoRoot, "dist", platform);
  if (!existsSync(distDir)) {
    console.warn(`跳过 ${platform}：${distDir} 不存在`);
    continue;
  }
  // MIT 要求随分发附带版权与许可声明；LICENSE 和图标/主题一起进商店包
  copyFileSync(resolve(repoRoot, "LICENSE"), resolve(distDir, "LICENSE"));
  const target = resolve(repoRoot, "dist", `linkding-cn-extension-${platform}-${version}.zip`);
  if (existsSync(target)) rmSync(target);
  try {
    // sourcemap 留在 dist/ 里方便调试，但不进商店包
    execFileSync("zip", ["-r", "-q", target, ".", "-x", "*.map"], { cwd: distDir });
    console.log(`打包 ${target}`);
  } catch (error) {
    console.error(`打包 ${platform} 失败（是否缺少 zip 命令？）：${error.message}`);
    process.exitCode = 1;
  }
}

// dist/ 只保留当前版本的两个商店包，历史 zip 每次构建自动清掉：
// 版本号是唯一真相源，旧包既不能回滚已发布的商店版本，也只会让目录变脏。
const distRoot = resolve(repoRoot, "dist");
const keep = new Set(
  ["chrome", "firefox"].map((platform) => `linkding-cn-extension-${platform}-${version}.zip`),
);
for (const name of readdirSync(distRoot)) {
  if (name.endsWith(".zip") && !keep.has(name)) {
    rmSync(resolve(distRoot, name));
  }
}

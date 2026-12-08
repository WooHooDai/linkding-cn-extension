/**
 * 把主项目的标签内核同步进扩展仓库。
 *
 * 内核真源：linkding 仓库 bookmarks/frontend/utils/tag-kernel.mjs
 * 同步产物：vendor/tag-kernel.js（同名同内容，扩展侧用 .js 以便 TS/Vite 直接吃下）
 *           vendor/tag-kernel.fixtures.json
 *           vendor/contract.mjs（零依赖契约测试脚本）
 *           vendor/kernel-manifest.json（版本 + sha256，供 check-kernel.mjs 判断是否过期）
 *
 * 源目录可用环境变量 KERNEL_SRC 覆盖，默认取同级的 ../linkding 仓库。
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(root, "..");
const kernelSrc = resolve(
  process.env.KERNEL_SRC || resolve(repoRoot, "..", "linkding", "bookmarks", "frontend", "utils"),
);
const vendorDir = resolve(repoRoot, "vendor");

const FILES = [
  ["tag-kernel.mjs", "tag-kernel.js"],
  ["tag-kernel.fixtures.json", "tag-kernel.fixtures.json"],
  ["tag-kernel.contract.mjs", "contract.mjs"],
];

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

async function main() {
  if (!existsSync(kernelSrc)) {
    // 单独 clone 扩展仓库时没有主项目源码：只要 vendor/ 已提交就继续，
    // 否则 build 在 CI / 新机器上会直接失败。是否需要同步由 check-kernel 判定。
    if (existsSync(resolve(vendorDir, "kernel-manifest.json"))) {
      console.warn(
        `找不到内核真源目录：${kernelSrc}\n` +
          `沿用已提交的 vendor/（需要更新时用 KERNEL_SRC 指定主项目路径）。`,
      );
      return;
    }
    console.error(
      `找不到内核真源目录：${kernelSrc}\n` +
        `请先 clone linkding-cn 到同级目录，或用 KERNEL_SRC 指定路径。`,
    );
    process.exit(1);
  }

  await mkdir(vendorDir, { recursive: true });

  const hashes = {};
  for (const [source, target] of FILES) {
    const sourcePath = resolve(kernelSrc, source);
    const targetPath = resolve(vendorDir, target);
    const content = await readFile(sourcePath);
    await copyFile(sourcePath, targetPath);
    hashes[target] = sha256(content);
    console.log(`同步 ${source} -> vendor/${target}`);
  }

  const kernelSource = await readFile(resolve(kernelSrc, "tag-kernel.mjs"), "utf8");
  const version = /export const TAG_KERNEL_VERSION = "([^"]+)"/.exec(kernelSource)?.[1];

  const manifest = {
    kernelVersion: version ?? "unknown",
    // 存相对路径：commit 后换机器 / CI 也能解析，不会带上本机绝对路径
    source: relative(repoRoot, kernelSrc),
    hashes,
  };
  await writeFile(
    resolve(vendorDir, "kernel-manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  console.log(`内核 ${manifest.kernelVersion} 已同步（${Object.keys(hashes).length} 个文件）`);
}

await main();

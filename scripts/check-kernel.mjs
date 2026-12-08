/**
 * 校验 vendored 标签内核是否与真源一致，然后跑一遍契约测试。
 *
 * 这是“主项目改了排序规则，插件怎么得知”的落地机制：
 *   - 源码目录存在时，比对 sha256；不一致 = 内核已变更但插件没同步 -> 退出码 1
 *   - 源码目录不存在时（单独 CI 扩展仓库），只验 vendor 与 manifest 自洽
 *   - 无论哪种情况都跑契约样本，规则变了但 fixtures 没更新同样会红
 */
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(root, "..");
const vendorDir = resolve(repoRoot, "vendor");
const manifestPath = resolve(vendorDir, "kernel-manifest.json");

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

async function main() {
  if (!existsSync(manifestPath)) {
    console.error("缺少 vendor/kernel-manifest.json，请先运行 npm run sync:kernel");
    process.exit(1);
  }

  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const problems = [];

  // 1) vendor 自身与 manifest 是否自洽（防止有人手改 vendor 里的副本）
  for (const [file, expected] of Object.entries(manifest.hashes)) {
    const actual = sha256(await readFile(resolve(vendorDir, file)));
    if (actual !== expected) {
      problems.push(
        `vendor/${file} 与 manifest 记录不一致（可能被手改，重跑 npm run sync:kernel）`,
      );
    }
  }

  // 2) 与真源比对：真源存在才做，扩展仓库单独 CI 时跳过
  const sourceDir = resolve(repoRoot, manifest.source ?? "");
  const upstreamKernel = resolve(sourceDir, "tag-kernel.mjs");
  if (existsSync(upstreamKernel)) {
    const upstreamHash = sha256(await readFile(upstreamKernel));
    if (upstreamHash !== manifest.hashes["tag-kernel.js"]) {
      problems.push(
        `主项目的 tag-kernel.mjs 已变更（sha256 不一致），请重跑 npm run sync:kernel 并检查契约样本`,
      );
    }
  } else {
    console.log(`（跳过真源比对：${sourceDir} 不存在）`);
  }

  // 3) 契约测试：规则行为本身是否仍然符合样本
  try {
    const { stdout } = await run(process.execPath, [
      resolve(vendorDir, "contract.mjs"),
      resolve(vendorDir, "tag-kernel.js"),
      resolve(vendorDir, "tag-kernel.fixtures.json"),
    ]);
    console.log(stdout.trim());
  } catch (error) {
    problems.push(`契约测试失败：\n${error.stdout || error.message}`);
  }

  if (problems.length) {
    console.error("内核一致性检查失败：");
    for (const problem of problems) console.error(" - " + problem);
    process.exit(1);
  }

  console.log(`内核一致性检查通过（kernel ${manifest.kernelVersion}）`);
}

await main();

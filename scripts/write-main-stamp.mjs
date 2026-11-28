/**
 * 把共享构建标记写进产物（2026-11-28）。
 *
 * 内核用它在 app.info 里回报"我是哪次构建"，渲染层用同一个标记（vite define）比对。
 * 不再让内核去 `statSync(kernel.js).mtime`：那个 mtime 会被复制、解包、杀毒软件改写，
 * 和渲染层的构建时间天然对不齐，白白产生「后台是旧版本」的误报。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import { readBuildStamp } from "./build-stamp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "dist", "main", ".build.json");
const stamp = readBuildStamp();
/**
 * id 的取值规则必须和渲染层**完全一致**（vite.config 里 computeBuildId 同一套）：
 * 有 git 就用提交计数（单调可比），没有才用共享 stamp 的 t- 标记。
 * 两侧各算一套会再次出现"内核 t-、界面 git-"的错位，比对就永远对不上。
 */
function buildId() {
  try {
    const n = execSync("git rev-list --count HEAD", {
      cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
    if (/^\d+$/.test(n)) return `git-${n}`;
  } catch {
    /* 无 git：用共享标记 */
  }
  return stamp.id;
}
const shipped = { id: buildId(), at: stamp.at };
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(shipped, null, 2), "utf8");
console.log(`[write-main-stamp] ${shipped.id} → ${path.relative(ROOT, OUT)}`);

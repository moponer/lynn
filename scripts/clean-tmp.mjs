#!/usr/bin/env node
/**
 * 清理工作区临时残留（2026-11-23 P2）。
 * 只清"确定是临时产物"的东西：.tmp/ 下全部、仓库根的 .tmp-*.txt 测试输出。
 * 不碰任何 tracked 文件、不碰 src/scripts 下的正式代码（那些由 lint:temp 管）。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let removed = 0;

function clearDir(dir) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    try {
      if (e.isDirectory()) { clearDir(p); fs.rmdirSync(p); }
      else { fs.unlinkSync(p); }
      removed += 1;
    } catch (err) {
      console.warn("[clean] 跳过（可能被占用）：" + p + " — " + (err instanceof Error ? err.message : err));
    }
  }
}

clearDir(path.join(root, ".tmp"));

for (const name of fs.readdirSync(root)) {
  if (/^\.tmp-.+\.txt$/.test(name)) {
    try { fs.unlinkSync(path.join(root, name)); removed += 1; } catch { /* ignore */ }
  }
}

console.log(`[clean] 已清理 ${removed} 项临时残留（.tmp/ 与根 .tmp-*.txt）。`);

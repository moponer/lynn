#!/usr/bin/env node
/**
 * 临时文件卫生闸（2026-11-23 P2）。
 *
 * 事故背景：本次前端任务在工作区散落了一次性脚本与探针文件——
 *   - .tmp/ 下 60+ 个 run-*.mjs / e2e-*.mjs
 *   - 根目录 12 个 .tmp-suite-*.txt 测试输出
 *   - scripts/ 下 5 个废弃 .tmp-*.mjs codemod
 *   - 甚至 src/renderer/styles/__wtest.txt 一个 6 字节探针文件进了源码目录
 * .gitignore 只保证"不进 git"，不保证"不脏工作区"。这个闸把纪律钉住：
 *
 *   src/** 与 scripts/** 里**禁止**出现 .tmp-* / __* 这类临时文件（会被误当正式代码）。
 *   临时产物一律写 .tmp/（已 gitignore）或系统临时目录。
 *
 * 用法：node scripts/check-temp-files.mjs   （有违规打印并以 1 退出）
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCAN = ["src", "scripts"].map((d) => path.join(root, d));
// 临时文件名形态：.tmp-*.xxx / .tmp.xxx / __*.xxx（且不是合法的 __tests__ 之类）
const TEMP_NAME = /(^|\/)(\.tmp[-.]\S*|__\S+)$/;
const ALLOW = new Set(["__init__.py"]);

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      walk(p, out);
    } else {
      out.push(p);
    }
  }
  return out;
}

const violations = [];
for (const base of SCAN) {
  for (const f of walk(base)) {
    const rel = path.relative(root, f).split(path.sep).join("/");
    const name = path.basename(f);
    if (ALLOW.has(name)) continue;
    if (TEMP_NAME.test("/" + rel)) violations.push(rel);
  }
}

if (violations.length) {
  console.error("✖ 临时文件卫生闸：src/ 与 scripts/ 下不许放临时文件（会污染源码）：");
  for (const v of violations) console.error("  - " + v);
  console.error("\n处理：把临时产物移到 .tmp/（已 gitignore）或系统临时目录，或删掉。");
  process.exit(1);
}
console.log("✓ 临时文件卫生闸：src/ 与 scripts/ 干净，无 .tmp-* / __* 临时文件。");

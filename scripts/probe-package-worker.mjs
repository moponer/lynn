#!/usr/bin/env node
/**
 * 打包产物冒烟：确认「成员子进程」在**真实打包布局**下真的能起来。
 *
 * 为什么必须有这个检查（2026-11-26 事故）：
 *   成员循环跑在子进程里（P1-#10）。当时 asar 打开、而 dist/main 只打进了 app.asar，
 *   子进程（ELECTRON_RUN_AS_NODE 没有 asar 补丁）import 不到 → 每次派单静默降级回主进程。
 *   线上实测 7/7 全降级，「界面卡顿」照旧，日志里只有一行 fallback，没人会去看。
 *   这个脚本把「打包后 worker 能否 import 完并打印 ready」变成一条可跑的断言。
 *
 * 用法：
 *   node scripts/probe-package-worker.mjs                       # 自动找常见输出目录
 *   node scripts/probe-package-worker.mjs C:\path\to\win-unpacked
 *
 * 退出码：0 = worker 起来了；1 = 起不来（会打印缺哪个模块）。
 * 同时兼容两种布局：asar 关闭 → resources/app/；asar 打开 → resources/app.asar.unpacked/。
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const args = process.argv.slice(2);
const candidates = args.length
  ? args
  : ["release/win-unpacked", "release-installer/win-unpacked", "release-portable/win-unpacked"];

const root = candidates
  .map((r) => path.resolve(r))
  .find((r) => fs.existsSync(path.join(r, "resources")));
if (!root) {
  console.log(`没找到打包产物（试过：${candidates.join(" | ")}）。先跑 npm run dist:cn 或 electron-builder --dir。`);
  process.exit(0);
}

/** 应用根：asar 关闭时是 resources/app，打开时是 resources/app.asar.unpacked */
const appDir = [
  path.join(root, "resources", "app"),
  path.join(root, "resources", "app.asar.unpacked"),
].find((p) => fs.existsSync(path.join(p, "agent", "member-worker.mjs")));

console.log(`包目录：${root}`);
if (!appDir) {
  console.log("✗ 找不到 agent/member-worker.mjs（agent/** 没进包？）");
  process.exit(1);
}
console.log(`应用根：${appDir}`);

const worker = path.join(appDir, "agent", "member-worker.mjs");
for (const rel of ["dist/main/member-runner.js", "dist/shared/member-report.js"]) {
  const p = path.join(appDir, rel);
  const ok = fs.existsSync(p);
  console.log(`${ok ? "✓" : "✗"} ${rel}`);
  if (!ok) {
    console.log("  → 打包必须让 dist/ 子进程可读（asar 关闭，或 dist/main + dist/shared 进 asarUnpack）");
    process.exit(1);
  }
}

const exe = process.platform === "win32" ? path.join(root, "Lynn.exe") : path.join(root, "Lynn");
// 用 --selfcheck：import 完就退出，spawnSync 能立刻拿到 stdout（正常模式会等 stdin 直到超时）
const r = spawnSync(exe, [worker, "--selfcheck"], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  timeout: 30_000,
  encoding: "utf-8",
});
const out = r.stdout ?? "";
const err = r.stderr ?? "";
if (out.includes('"ready"')) {
  console.log("✓ 成员子进程能起来（打印了 ready）");
  process.exit(0);
}
console.log("✗ 成员子进程没起来");
const missing = /Cannot find (?:module|package) '([^']+)'/.exec(err);
if (missing) console.log(`  缺依赖：${missing[1]}`);
console.log((err || out).slice(0, 1200));
process.exit(1);

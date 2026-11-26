#!/usr/bin/env node
/**
 * 上下文继承探测（P2，2026-11-26）。
 *
 * 目的：拿**真实线程**的 Pi 会话 JSONL，喂 pi-agent-flow 的 core2 快照构建器，
 * 看三件事再决定要不要把快照注入成员简报：
 *  1. 保真度：关键上下文（用户目标/路径/工具结论）还在不在；
 *  2. 体积：快照字符数 / 估算 token，占模型窗口多少；
 *  3. 成本：构建耗时（每次派单都会跑）。
 *
 * 用法：
 *   node scripts/probe-flow-snapshot.mjs                 # 自动找 ~/.lynn 下最大的 Pi session
 *   node scripts/probe-flow-snapshot.mjs <file.jsonl>
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 参考包只在本地 `.scratch/piaf`（gitignored）。没有就打印提示并退出，
 * 不让这个探测脚本把 CI/新机器弄红。
 */
let snapshotMod;
try {
  snapshotMod = await import("../.scratch/piaf/package/dist/core2/snapshot.js");
} catch {
  console.log("参考包不在：需要本地 .scratch/piaf/package（pi-agent-flow 2.5.2 解压）。跳过探测。");
  process.exit(0);
}
const { buildSnapshotWithCompression, estimateTotalContextTokens, parseSharedContext } = snapshotMod;

const here = path.dirname(fileURLToPath(import.meta.url));

function findSession(arg) {
  if (arg) return path.resolve(arg);
  const root = path.join(os.homedir(), ".lynn", "threads");
  let best = null;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith(".jsonl")) {
        const size = fs.statSync(full).size;
        if (!best || size > best.size) best = { file: full, size };
      }
    }
  };
  try {
    walk(root);
  } catch {
    /* 没有数据根 */
  }
  return best?.file;
}

function parse(file) {
  const lines = fs.readFileSync(file, "utf-8").split("\n").filter((l) => l.trim());
  const entries = [];
  for (const line of lines) {
    try {
      entries.push(JSON.parse(line));
    } catch {
      /* 坏行跳过 */
    }
  }
  const header = entries.find((e) => e?.type === "session") ?? { type: "session" };
  const branch = entries.filter((e) => e?.type !== "session");
  return { entries, header, branch };
}

const file = findSession(process.argv[2]);
if (!file) {
  console.log("没有找到 Pi session JSONL（~/.lynn/threads/**/pi/*.jsonl）");
  process.exit(0);
}
const raw = fs.statSync(file).size;
const { entries, header, branch } = parse(file);
const messageCount = branch.filter((e) => e?.type === "message").length;
console.log(
  JSON.stringify(
    { file, rawBytes: raw, entries: entries.length, branchEntries: branch.length, messageCount, cwd: header?.cwd },
    null,
    2,
  ),
);

const markers = ["桌面客户端", "体检", "F:\\proxy", "probe_path", "clash-party"];
for (const level of ["none", "auto", "light"]) {
  const t0 = performance.now();
  let out;
  try {
    out = buildSnapshotWithCompression(
      { getHeader: () => header, getBranch: () => branch },
      { compressionLevel: level },
      128_000,
    );
  } catch (err) {
    console.log(JSON.stringify({ level, error: String(err?.message ?? err) }, null, 2));
    continue;
  }
  const ms = Math.round(performance.now() - t0);
  const snap = out.snapshot ?? "";
  const tokens = estimateTotalContextTokens(snap);
  console.log(
    JSON.stringify(
      {
        level,
        ok: Boolean(snap),
        snapshotChars: snap.length,
        estimatedTokens: tokens,
        buildMs: ms,
        seal: snap.includes("<context-seal>"),
        shared: parseSharedContext(snap),
        markers: Object.fromEntries(markers.map((m) => [m, snap.includes(m)])),
        stats: out.stats ?? null,
      },
      null,
      2,
    ),
  );
  if (level === "auto") {
    console.log("--- snapshot head ---");
    console.log(snap.slice(0, 600));
    console.log("--- snapshot tail ---");
    console.log(snap.slice(-400));
  }
}

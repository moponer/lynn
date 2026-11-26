#!/usr/bin/env node
/**
 * P0 度量报告（2026-11-26）：读本机 agent.log / usage.jsonl / tasks，汇总成一页。
 *
 * 用法：
 *   node scripts/metrics-report.mjs          # 人读
 *   node scripts/metrics-report.mjs --json   # 机读
 *
 * 说明：check_progress / 重锚 / 派单的 metric_* 事件是 2026-11-26 之后才埋的；
 * 旧日志里没有这些行，报告显示 0 属正常（token/turn_limit/tasks 仍可从旧日志算）。
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { summarizeMetrics } from "../dist/main/metrics.js";

const root = path.join(os.homedir(), ".lynn");
const logsDir = path.join(root, "logs");

function readJsonl(file) {
  try {
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, "utf-8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function readTasks() {
  const dir = path.join(root, "tasks");
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith("_")) continue;
    const f = path.join(dir, e.name, "task.json");
    try {
      out.push(JSON.parse(fs.readFileSync(f, "utf-8")));
    } catch {
      /* 坏单跳过 */
    }
  }
  return out;
}

const summary = summarizeMetrics({
  logs: readJsonl(path.join(logsDir, "agent.log")),
  usage: readJsonl(path.join(logsDir, "usage.jsonl")),
  tasks: readTasks(),
});

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(summary, null, 2));
  process.exit(0);
}

const pct = (x) => `${(x * 100).toFixed(1)}%`;
const tokens = (n) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${(n / 1_000).toFixed(1)}K` : String(n));
const status = (ok) => (ok ? "达标" : "未达标");

console.log(`Lynn 度量报告 · ${root}`);
console.log("");
console.log(`任务：${summary.tasks.total}（${Object.entries(summary.tasks.byStatus).map(([k, v]) => `${k} ${v}`).join(" / ") || "无"}）`);
console.log(
  `check_progress：总 ${summary.checkProgress.total} 次；单任务 >3 次：${
    summary.checkProgress.over3.length ? summary.checkProgress.over3.join("、") : "0"
  }（目标 ≤3）${status(summary.checkProgress.over3.length === 0)}`,
);
console.log(`压缩重锚：pending ${summary.reanchor.pending} / applied ${summary.reanchor.applied}`);
console.log(
  `派单：总 ${summary.dispatch.total} / 新单 ${summary.dispatch.newTasks} / 重做 ${summary.dispatch.rework} / 重复 ${summary.dispatch.duplicate}`,
);
console.log(
  `成员退出：${summary.members.exits}（reported ${summary.members.reported} / turn_limit ${summary.members.turnLimit} / error ${summary.members.error} / aborted ${summary.members.aborted} / timeout ${summary.members.timeout}）`,
);
console.log(`turn_limit 率：${pct(summary.members.turnLimitRate)}`);
console.log(
  `Token：root ${tokens(summary.tokens.root)} / member ${tokens(summary.tokens.member)} = ${summary.tokens.ratio.toFixed(2)}:1` +
    `（目标 ≤0.8:1）${status(summary.tokens.ratioTargetMet)}`,
);
console.log(`cacheRead：${tokens(summary.tokens.cacheRead)} / 总 ${tokens(summary.tokens.total)}`);

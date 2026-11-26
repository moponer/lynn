#!/usr/bin/env node
/**
 * 影子模式报告（2026-11-26）：把 agent.log 里的 policy_shadow 事件汇总成一页。
 *
 * 背景：编排闸默认 shadow——只记录「本该拦但没拦」，不改变行为。
 * 影子跑 1–2 天后用这个脚本回答：闸想拦多少次、哪些规则最活跃、有没有误伤候选。
 *
 * 用法：
 *   node scripts/shadow-report.mjs
 *   node scripts/shadow-report.mjs --json
 *   node scripts/shadow-report.mjs <agent.log 路径>
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { summarizeShadow } from "../dist/main/shadow-report.js";

const args = process.argv.slice(2);
const jsonMode = args.includes("--json");
const explicit = args.find((a) => !a.startsWith("--"));
const logPath = explicit ? path.resolve(explicit) : path.join(os.homedir(), ".lynn", "logs", "agent.log");

if (!fs.existsSync(logPath)) {
  console.log(`没有日志：${logPath}`);
  process.exit(0);
}

const events = fs
  .readFileSync(logPath, "utf-8")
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

const summary = { logPath, ...summarizeShadow(events) };

if (jsonMode) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`编排闸影子报告 · ${logPath}`);
  console.log(`影子判定 ${summary.shadowEvents} 次 → 想拦 ${summary.wouldDeny} · 放行 ${summary.wouldAllow}`);
  console.log(
    `（当前模式仍是 shadow，以上都没有真的拦。enforce 事件 ${summary.enforcedEvents} · 闸自身错误 ${summary.policyErrors}）`,
  );
  console.log("");
  if (summary.shadowEvents === 0) {
    console.log("还没有影子数据：正常用风铃派几次单、打回几次，再来跑这个脚本。");
  } else {
    console.log("按规则分桶：");
    for (const [code, n] of Object.entries(summary.byDecision).sort((a, b) => b[1] - a[1])) {
      console.log(`  ${code.padEnd(24)} ${n}`);
    }
    console.log("按意图分桶：");
    for (const [kind, n] of Object.entries(summary.byKind).sort((a, b) => b[1] - a[1])) {
      console.log(`  ${kind.padEnd(24)} ${n}`);
    }
    if (summary.samples.length) {
      console.log("");
      console.log("样例（前 15 条）：");
      for (const s of summary.samples.slice().reverse()) {
        console.log(`  ${s.at.slice(11, 19)} ${s.kind} ${s.taskId} → ${s.decision}`);
      }
    }
  }
  console.log("");
  console.log("切 enforce 前检查：");
  summary.checklist.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
}

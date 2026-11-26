#!/usr/bin/env node
/**
 * 编排意图闸回放（Stage 2，2026-11-26）。
 *
 * 目的：**在真正接管之前**，用历史日志跑一遍 decideIntent，回答两个问题：
 *   1. 它会拦下多少？（拦截量）
 *   2. 会不会误伤？（本该放行的被拦 = 误伤）
 *
 * 为什么必须回放：闸最怕的就是误伤。影子模式能看线上，但线上样本要时间积累；
 * 回放能在合并前就把"这条规则太狠"暴露出来。
 *
 * 用法：
 *   node scripts/replay-policy.mjs                  # 读 ~/.lynn/logs/agent.log
 *   node scripts/replay-policy.mjs <agent.log 路径>
 *   node scripts/replay-policy.mjs --json           # 机读
 *
 * 事件来源：日志里的 metric_dispatch（taskId/rework/scale）与 member_exit（状态），
 * 以及 task_run_transition_failed（打回失败 = R1 本该拦下的强证据）。
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { decideIntent, POLICY_VERSION } from "../dist/main/orchestrator-policy.js";

const argPath = process.argv.slice(2).find((a) => !a.startsWith("--"));
const jsonMode = process.argv.includes("--json");
const logPath = argPath
  ? path.resolve(argPath)
  : path.join(os.homedir(), ".lynn", "logs", "agent.log");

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

/**
 * 把日志重建成"当时的状态 + 意图"序列。
 *
 * 关键：任务是否"在办"必须用**真实 task.json 的时间区间**（createdAt→updatedAt）判断，
 * 不能只靠日志里最近 30 分钟的 dispatch 猜——那样会把"当时确实存在的重派目标"
 * 误判成 no_target，得出虚高的拦截率。这是本脚本第一版踩过的坑，如实记在这里。
 */
const COOLDOWN_MS = 10 * 60_000;

/** 读真实工单：给出每个 taskId 的生命区间与终态，用于判定"某时刻是否在办" */
function loadTasks(root) {
  const dir = path.join(root, "tasks");
  const out = [];
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith("_")) continue;
      try {
        const j = JSON.parse(fs.readFileSync(path.join(dir, e.name, "task.json"), "utf-8"));
        const from = Date.parse(j.createdAt);
        const to = Date.parse(j.updatedAt);
        if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
        out.push({
          taskId: j.id,
          title: j.title ?? j.id,
          member: j.member ?? "",
          status: j.status,
          from,
          to,
          attempt: j.run?.attempt ?? 1,
        });
      } catch {
        /* 坏单跳过 */
      }
    }
  } catch {
    /* 没有 tasks 目录 */
  }
  return out;
}

/** root 从日志路径反推（.../.lynn/logs/agent.log → .../.lynn） */
const dataRoot = path.dirname(path.dirname(logPath));
const realTasks = loadTasks(dataRoot);

/**
 * 某时刻哪些单算"在办"。
 *
 * 判定要绕开一个坑（本脚本第二版踩的）：task.json 只有**最终** updatedAt，
 * 而重派/改状态本身会刷新它——于是"派单时刻 > 最终 updatedAt"会把一张当时明明还在的单
 * 误判成"不存在"，虚报 rework_no_target。正确口径：
 *   - 创建之前 → 不存在；
 *   - 创建之后：若最终状态仍未终态，说明它一直活着（终态时间不存在）；
 *   - 若最终已终态，则终态时刻之前算在办。
 */
const TERMINAL_STATUS = new Set(["done", "canceled", "cancelled", "archived"]);
function isOpenAt(task, t) {
  if (t < task.from) return false;
  if (TERMINAL_STATUS.has(task.status)) return t <= task.to;
  return true; // 仍未终态：创建之后一直算在办
}

function liveTasksAt(t) {
  return realTasks
    .filter((task) => isOpenAt(task, t))
    .map((task) => ({
      taskId: task.taskId,
      title: task.title,
      member: task.member,
      status: "in_progress",
      runPhase: "reported", // 回放无法还原 run 阶段，取"可打回"的中性值，避免虚报 R1
      attempt: task.attempt,
      updatedAt: new Date(t).toISOString(),
      memberRunning: false,
    }));
}

let total = 0;
const byCode = {};
const samples = [];

function record(kind, intent, state, note) {
  total += 1;
  const v = decideIntent(intent, state);
  const code = v.action === "allow" ? "allow" : v.code;
  byCode[code] = (byCode[code] ?? 0) + 1;
  if (v.action !== "allow" && samples.length < 12) {
    samples.push({ kind, taskId: intent.taskId ?? "", code, reason: v.reason?.slice(0, 120), note });
  }
  return v;
}

for (const e of events) {
  const now = Date.parse(e.at) || 0;
  if (e.kind === "metric_dispatch") {
    const taskId = String(e.taskId ?? "");
    const isRework = e.rework === true;
    /**
     * 状态里必须**包含重派目标自己**（R2 要查它是否在办），
     * 又不能让"目标自己"触发 R3 的 goal-busy（R3 只对 kind=dispatch 生效，那里没有 taskId）。
     * 所以：原样传全部在办单，不做事先过滤。
     */
    const state = { liveTasks: liveTasksAt(now), now };
    const intent = isRework ? { kind: "rework", taskId } : { kind: "dispatch" };
    record(isRework ? "rework" : "dispatch", intent, state, `scale=${e.scale ?? "?"} member=${e.member ?? ""}`);
  } else if (e.kind === "task_run_transition_failed" && e.event === "reject") {
    // 日志里的打回失败现场：成员确实还在跑（这是 R1 该拦的强证据，不是近似）
    const taskId = String(e.taskId ?? "");
    record(
      "reject",
      { kind: "reject", taskId },
      {
        liveTasks: [
          {
            taskId,
            title: taskId,
            member: "",
            status: "in_review",
            runPhase: "running",
            attempt: 1,
            updatedAt: new Date(now).toISOString(),
            memberRunning: true,
          },
        ],
        now,
      },
      "日志里的打回失败现场（成员在跑）",
    );
  }
}

const wouldDeny = total - (byCode.allow ?? 0);
const summary = {
  policyVersion: POLICY_VERSION,
  logPath,
  note: "近似回放：用 metric_dispatch / 打回失败 / member_exit 重建状态；不是逐字节重放",
  totalIntents: total,
  allow: byCode.allow ?? 0,
  wouldDeny,
  denyRate: total ? Number((wouldDeny / total).toFixed(3)) : 0,
  byCode,
  samples,
};

if (jsonMode) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`编排闸回放（v${POLICY_VERSION}）· ${logPath}`);
  console.log(`意图 ${total} 条 → 放行 ${summary.allow} · 会拦 ${wouldDeny}（${(summary.denyRate * 100).toFixed(1)}%）`);
  console.log("");
  const order = Object.entries(byCode).sort((a, b) => b[1] - a[1]);
  for (const [code, n] of order) console.log(`  ${code.padEnd(24)} ${n}`);
  if (samples.length) {
    console.log("");
    console.log("样例（会拦下的前 12 条）：");
    for (const s of samples) console.log(`  [${s.code}] ${s.kind} ${s.taskId} — ${s.reason ?? ""}`);
  }
  console.log("");
  console.log("提示：误伤判断看 allow 里有没有本该拦的、拦下里有没有本该放的；确认后把 prefs.orchestratorGate 切 enforce。");
  console.log("");
  console.log("口径说明（必读）：");
  console.log("  · rework_no_changes 偏高是**历史数据缺列**——changes 字段是本次新加的，");
  console.log("    历史上的重派本来就没填；上线后它会出现在 schema 里，成员会被要求填。");
  console.log("    所以这条更像「历史重派确实全是盲重试」的旁证，而非未来必然拦截率。");
  console.log("  · dispatch_goal_busy 是硬证据：这些新单派出去时，本群确有另一张在办单。");
  console.log("  · 回放无法还原 run 阶段/成员是否存活，R1 只在日志留下『打回失败』现场时才计入。");
}

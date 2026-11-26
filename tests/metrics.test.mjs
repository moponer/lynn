import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeMetrics } from "../dist/main/metrics.js";

/**
 * P0 度量聚合（2026-11-26）：纯函数，喂合成日志断言口径。
 * 目标：单任务 check_progress ≤3、root:work ≤0.8:1、turn_limit 率、重锚配对、派单重复。
 */

const log = (kind, over = {}) => ({ at: "2026-11-26T00:00:00.000Z", kind, ...over });
const usage = (kind, i, o, cacheRead = 0) => ({ at: "2026-11-26T00:00:00.000Z", kind, in: i, out: o, cacheRead });

test("check_progress：按任务计数，>3 次列出来", () => {
  const s = summarizeMetrics({
    logs: [
      log("metric_check_progress", { taskId: "t-1" }),
      log("metric_check_progress", { taskId: "t-1" }),
      log("metric_check_progress", { taskId: "t-1" }),
      log("metric_check_progress", { taskId: "t-2" }),
      log("metric_check_progress", { taskId: "t-2" }),
      log("metric_check_progress", { taskId: "t-2" }),
      log("metric_check_progress", { taskId: "t-2" }),
    ],
  });
  assert.equal(s.checkProgress.total, 7);
  assert.equal(s.checkProgress.perTask["t-1"], 3);
  assert.deepEqual(s.checkProgress.over3, ["t-2"]);
});

test("重锚/派单/成员/token/任务口径", () => {
  const s = summarizeMetrics({
    logs: [
      log("metric_reanchor_pending", { threadId: "th-1" }),
      log("metric_reanchor_applied", { threadId: "th-1" }),
      log("metric_dispatch", { taskId: "t-1", rework: false }),
      log("metric_dispatch", { taskId: "t-1", rework: true }),
      log("metric_dispatch", { taskId: "t-1", rework: false }),
      log("member_exit", { status: "reported" }),
      log("member_exit", { status: "turn_limit" }),
      log("member_exit", { status: "timeout" }),
      log("member_exit", { status: "error" }),
    ],
    usage: [usage("turn", 100, 50, 80), usage("member", 40, 10, 30)],
    tasks: [{ status: "done" }, { status: "in_progress" }, { status: "blocked" }],
  });
  assert.deepEqual(s.reanchor, { pending: 1, applied: 1 });
  assert.equal(s.dispatch.total, 3);
  assert.equal(s.dispatch.newTasks, 1);
  assert.equal(s.dispatch.rework, 1);
  assert.equal(s.dispatch.duplicate, 1, "同一任务非重做派两次 = 1 次重复");
  assert.equal(s.members.exits, 4);
  assert.equal(s.members.turnLimit, 1);
  assert.equal(s.members.timeout, 1);
  assert.equal(s.members.turnLimitRate, 0.25);
  assert.equal(s.tokens.root, 150);
  assert.equal(s.tokens.member, 50);
  assert.equal(s.tokens.ratio, 3);
  assert.equal(s.tokens.ratioTargetMet, false);
  assert.equal(s.tokens.cacheRead, 110);
  assert.deepEqual(s.tasks.byStatus, { done: 1, in_progress: 1, blocked: 1 });
});

test("空输入不炸；root:work 达标边界 0.8", () => {
  const empty = summarizeMetrics({});
  assert.equal(empty.tasks.total, 0);
  assert.equal(empty.tokens.ratio, 0);
  assert.equal(empty.members.turnLimitRate, 0);
  const ok = summarizeMetrics({ usage: [usage("turn", 40, 0), usage("member", 50, 0)] });
  assert.equal(ok.tokens.ratio, 0.8);
  assert.equal(ok.tokens.ratioTargetMet, true);
});

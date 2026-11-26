import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeShadow } from "../dist/main/shadow-report.js";

/** 影子报告聚合（纯函数）：验证分桶、wouldDeny 计数与检查清单 */

const ev = (kind, over = {}) => ({ at: "2026-11-26T12:00:00.000Z", kind, ...over });

test("按规则/意图分桶，wouldDeny 单独计数", () => {
  const s = summarizeShadow([
    ev("policy_shadow", { intentKind: "dispatch", taskId: "t1", decision: "dispatch_goal_busy", wouldDeny: true }),
    ev("policy_shadow", { intentKind: "dispatch", taskId: "t2", decision: "dispatch_goal_busy", wouldDeny: true }),
    ev("policy_shadow", { intentKind: "rework", taskId: "t3", decision: "rework_no_changes", wouldDeny: true }),
    ev("policy_shadow", { intentKind: "reject", taskId: "t4", decision: "ok", wouldDeny: false }),
    ev("policy_enforced", { intentKind: "dispatch", taskId: "t5", decision: "ok" }),
    ev("policy_error", { error: "x" }),
  ]);
  assert.equal(s.shadowEvents, 4);
  assert.equal(s.wouldDeny, 3);
  assert.equal(s.wouldAllow, 1);
  assert.equal(s.enforcedEvents, 1);
  assert.equal(s.policyErrors, 1);
  assert.equal(s.byDecision.dispatch_goal_busy, 2);
  assert.equal(s.byDecision.rework_no_changes, 1);
  assert.equal(s.byDecision.ok, 1);
  assert.equal(s.byKind.dispatch, 2);
  assert.equal(s.byKind.rework, 1);
  assert.equal(s.byKind.reject, 1);
  assert.equal(s.samples.length, 4);
});

test("空输入不炸，给检查清单", () => {
  const s = summarizeShadow([ev("turn_start", { internal: true })]);
  assert.equal(s.shadowEvents, 0);
  assert.equal(s.wouldDeny, 0);
  assert.equal(s.checklist.length, 4);
});

test("意图类型缺失时归到 ?，不丢样本", () => {
  const s = summarizeShadow([ev("policy_shadow", { decision: "reject_member_running", wouldDeny: true })]);
  assert.equal(s.byKind["?"], 1);
  assert.equal(s.samples[0].kind, "?");
});

test("样本上限 15 条", () => {
  const rows = Array.from({ length: 30 }, (_, i) =>
    ev("policy_shadow", { intentKind: "dispatch", taskId: `t${i}`, decision: "ok", wouldDeny: false }),
  );
  const s = summarizeShadow(rows);
  assert.equal(s.shadowEvents, 30);
  assert.equal(s.samples.length, 15);
});

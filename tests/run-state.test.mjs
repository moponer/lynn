// 统一 run 状态机（2026-11-24）：一次性执行的状态收成一个持久化投影。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { transitionRun, deriveRunView, initialRunState } from "../dist/main/run-state.js";
import { TaskStore } from "../dist/main/task-store.js";

test("run：派单 → 回报 → 验收 → 归档；attempt 只在派单时涨", () => {
  let s = transitionRun(undefined, { type: "dispatch" });
  assert.equal(s.phase, "running");
  assert.equal(s.attempt, 1);
  s = transitionRun(s, { type: "report", reportState: "done", lastReport: "做完了", deliverables: ["out.md"] });
  assert.equal(s.phase, "reported");
  assert.equal(s.attempt, 1);
  assert.equal(s.lastReport, "做完了");
  assert.deepEqual(s.deliverables, ["out.md"]);
  s = transitionRun(s, { type: "verify" });
  assert.equal(s.phase, "verifying");
  s = transitionRun(s, { type: "accept" });
  assert.equal(s.phase, "done");
  assert.equal(s.attempt, 1);
  assert.throws(() => transitionRun(s, { type: "dispatch" }), /已结束/);
});

test("run：受阻/打回后可续跑，attempt 递增；事实保留", () => {
  let s = transitionRun(undefined, { type: "dispatch" });
  s = transitionRun(s, {
    type: "report",
    reportState: "blocked",
    lastReport: "卡在权限",
    facts: [{ kind: "read", path: "a.yaml", detail: "第 1-10 行", at: 1 }],
  });
  assert.equal(s.phase, "blocked");
  s = transitionRun(s, { type: "resume" });
  assert.equal(s.phase, "running");
  assert.equal(s.attempt, 2);
  assert.equal(s.facts?.length, 1, "续跑不能丢事实账本");
  assert.equal(s.lastReport, "卡在权限");

  let v = transitionRun(s, { type: "report", reportState: "done" });
  v = transitionRun(v, { type: "verify" });
  v = transitionRun(v, { type: "reject", reason: "缺 A2" });
  assert.equal(v.phase, "rework");
  assert.equal(v.reason, "缺 A2");
  v = transitionRun(v, { type: "dispatch" });
  assert.equal(v.phase, "running");
  assert.equal(v.attempt, 3);
});

test("run：非法迁移直接报错（不静默写成两种说法）", () => {
  const s = initialRunState();
  assert.throws(() => transitionRun(s, { type: "accept" }), /不能直接验收/);
  const reported = transitionRun(transitionRun(s, { type: "dispatch" }), { type: "report", reportState: "done" });
  assert.equal(reported.phase, "reported");
  const done = transitionRun(reported, { type: "accept" });
  assert.equal(done.phase, "done");
  assert.throws(() => transitionRun(done, { type: "verify" }), /不能进入验收/);
  assert.throws(() => transitionRun(done, { type: "accept" }), /不能直接验收/);
});

test("deriveRunView：老单按工单七态兜底", () => {
  assert.equal(deriveRunView({ status: "in_progress" }).phase, "running");
  assert.equal(deriveRunView({ status: "in_review" }).phase, "verifying");
  assert.equal(deriveRunView({ status: "blocked" }).phase, "blocked");
  assert.equal(deriveRunView({ status: "done" }).phase, "done");
  assert.equal(deriveRunView({ status: "canceled" }).phase, "canceled");
});

test("TaskStore：run 落盘后重启仍读得到（可恢复会话的持久层）", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-runstate-"));
  const store = new TaskStore(root);
  store.create({ id: "t-run", title: "续跑", teamId: "t1", member: "甲" });
  store.setRunState("t-run", {
    phase: "blocked",
    attempt: 2,
    reportState: "blocked",
    lastReport: "读完了前 200 行",
    facts: [{ kind: "read", path: "big.yaml", detail: "第 1-200 行", at: 1 }],
    deliverables: ["out.md"],
    updatedAt: new Date().toISOString(),
  });
  const again = new TaskStore(root).get("t-run");
  assert.equal(again?.run?.phase, "blocked");
  assert.equal(again?.run?.attempt, 2);
  assert.equal(again?.run?.facts?.[0].path, "big.yaml");
  assert.equal(again?.run?.lastReport, "读完了前 200 行");
});

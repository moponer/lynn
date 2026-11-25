// 编排失败处置修复（2026-11-25）：缺陷1 失败归因 model_error + 缺陷2 打回状态校验。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-orch-fix-"));
function seedModel(root) {
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({
    model: { provider: "test", baseUrl: "http://127.0.0.1:9/v1", model: "test-model", apiKey: { encrypted: false, data: "test-key" }, updatedAt: new Date().toISOString() },
  }), "utf-8");
}
const member = (name, role) => ({
  name, role, goal: "做完", boundaries: ["只动工作区"], tools: ["read_file", "write_file"],
  model: "test-model", limits: { maxTurns: 6, budgetTokens: 100000, wallClockMin: 10 },
  outputContract: { deliverable: "report.md", evidence: ["报告"], acceptance: ["可对账"] }, escalateWhen: "卡住", body: "",
});
function setup() {
  const root = tmp();
  seedModel(root);
  const teams = new TeamStore(root);
  teams.createTeam("t1", "测试队");
  teams.writeMember("t1", member("林工", "开发"));
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false });
  return { root, kernel };
}
const BRIEF = "【目标】整理月报\n【完成标准】产出文件数字对账\n【材料与位置】工作区\n【限制】只动工作区";
const parseTaskId = (out) => { const m = String(out).match(/任务 ID：([A-Za-z0-9_-]+)/); assert.ok(m, String(out).slice(0,160)); return m[1]; };
function makeTask(kernel) {
  const tid = parseTaskId(kernel.runTool("assign_task", { teamId: "t1", taskId: "label", member: "林工", brief: BRIEF, deadline: "30 分钟", acceptance: ["数字可对账"] }));
  const plan = kernel.handle("session.snapshot").board.decisions.find((d) => d.kind === "plan" && d.jobId === tid);
  if (plan) kernel.handle("decision.resolve", { id: plan.id, action: "start" });
  return tid;
}

test("缺陷2：打回已 done 的单 → 明确回执而非抛错", () => {
  const { kernel } = setup();
  const tid = makeTask(kernel);
  kernel.taskStore.transition(tid, "in_review", {});
  kernel.taskStore.approve(tid, "user", "测试拍板");
  kernel.taskStore.transition(tid, "done", {});
  const out = String(kernel.runTool("accept_or_reject", { teamId: "t1", taskId: tid, member: "林工", verdict: "reject", what: "x", expect: "y", deadline: "z" }));
  assert.match(out, /不能打回/, "应拒打回: " + out);
  assert.match(out, /已验收归档|done/, "应说明已 done: " + out);
});

test("缺陷2：打回已 blocked 的单 → 明确回执 + 成因指引", () => {
  const { kernel } = setup();
  const tid = makeTask(kernel);
  kernel.taskStore.transition(tid, "blocked", { blockedReason: "model_error", note: "端点故障" });
  const out = String(kernel.runTool("accept_or_reject", { teamId: "t1", taskId: tid, member: "林工", verdict: "reject", what: "x", expect: "y", deadline: "z" }));
  assert.match(out, /不能打回/, "应拒打回: " + out);
  assert.match(out, /model_error|端点/, "应给成因指引: " + out);
});

test("缺陷2：in_review 的单正常打回（rejectRounds +1）", () => {
  const { kernel } = setup();
  const tid = makeTask(kernel);
  kernel.taskStore.transition(tid, "in_review", {});
  kernel.runTool("accept_or_reject", { teamId: "t1", taskId: tid, member: "林工", verdict: "reject", what: "数字不对", expect: "对账一致", deadline: "10 分钟" });
  assert.equal(kernel.taskStore.get(tid).rejectRounds, 1, "打回轮次 +1");
});

test("缺陷1：model_error 是合法 blockedReason（端点故障归因）", () => {
  const { kernel } = setup();
  const tid = makeTask(kernel);
  kernel.taskStore.transition(tid, "blocked", { blockedReason: "model_error", note: "HTTP 429 额度用尽" });
  const rec = kernel.taskStore.get(tid);
  assert.equal(rec.blockedReason, "model_error");
  assert.equal(rec.status, "blocked");
});

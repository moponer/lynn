// 统一 run 状态机 · 内核接线（2026-11-24）：派单/回报/验收真写进 task.run；
// 重派轮次以 run.attempt 为准，不再被验收员派单灌水。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";
import { TaskStore } from "../dist/main/task-store.js";

const tmp = (p = "lynn-runk-") => fs.mkdtempSync(path.join(os.tmpdir(), p));
const tc = (id, name, args) => ({ id, name, arguments: JSON.stringify(args) });
async function until(fn, ms = 15000, label = "条件") {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`等待超时：${label}`);
}
function seed(root) {
  fs.writeFileSync(
    path.join(root, "settings.json"),
    JSON.stringify({
      model: { provider: "test", baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
    }),
    "utf-8",
  );
  const teams = new TeamStore(root);
  teams.createTeam("t1", "执行小组");
  teams.writeMember("t1", {
    name: "执行员", role: "开发", goal: "交产物", boundaries: ["只动工作区"],
    tools: ["write_file"], model: "m",
    limits: { maxTurns: 6, budgetTokens: 100000, wallClockMin: 10 },
    outputContract: { deliverable: "out.md", evidence: ["产物"], acceptance: ["文件存在"] },
    escalateWhen: "卡住", body: "",
  });
}
function scriptedChat(script) {
  let i = 0;
  return async (input) => {
    const step = script[Math.min(i++, script.length - 1)];
    input.messages.push({ role: "assistant", content: step.content ?? null, tool_calls: step.toolCalls ?? [] });
    for (const c of step.toolCalls ?? []) input.messages.push({ role: "tool", tool_call_id: c.id, name: c.name, content: "（占位）" });
    return { content: step.content ?? "", toolCalls: step.toolCalls ?? [], promptTokens: 10, completionTokens: 5 };
  };
}
const planId = (kernel, taskId) => kernel.handle("session.snapshot").board.decisions.find((d) => d.kind === "plan" && d.jobId === taskId)?.id;

test("Kernel：派单写 running/attempt=1；回报进 verifying；验收后 done", async () => {
  const root = tmp();
  seed(root);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false });
  try {
    await kernel.init();
    kernel.memberChatFn = scriptedChat([
      { toolCalls: [tc("1", "write_file", { path: "out.md", content: "# 结论\n完成" })] },
      { toolCalls: [tc("2", "submit_report", { text: "【完成】写好了", say: "任务清楚了，我准备开工交回结果", evidence: ["out.md"], deliverables: ["out.md"] })] },
    ]);
    const tasks = new TaskStore(root);
    const out = String(kernel.runTool("assign_task", {
      teamId: "t1", member: "执行员", brief: "【目标】先核对再写 out.md\n【完成标准】文件存在\n【材料与位置】工作区\n【限制】只动工作区",
      deadline: "30 分钟", scale: "medium", acceptance: ["文件存在"],
    }));
    const id = out.match(/任务 ID：([A-Za-z0-9_-]+)/)?.[1];
    assert.ok(id, `派单要回报任务 ID：${out.slice(0, 160)}`);
    const pid = planId(kernel, id);
    assert.ok(pid, "应有契约");
    assert.equal(kernel.handle("decision.resolve", { id: pid, action: "start" }).ok, true);
    await until(() => tasks.get(id)?.run?.phase === "running" || tasks.get(id)?.run?.phase === "verifying", 5000, "run 起跑");
    assert.equal(tasks.get(id)?.run?.attempt, 1, "第一次派单 attempt=1");
    await until(() => tasks.get(id)?.status === "in_review", 15000, "回报进待审查");
    await until(() => tasks.get(id)?.run?.phase === "verifying", 5000, "run 进入验收");
    assert.match(tasks.get(id)?.run?.lastReport ?? "", /写好了/, "run 要留下最近回报");
    kernel.runTool("read_artifact", { taskId: id });
    kernel.runTool("accept_or_reject", { teamId: "t1", taskId: id, member: "执行员", verdict: "accept" });
    await until(() => tasks.get(id)?.status === "done" && tasks.get(id)?.run?.phase === "done", 5000, "验收归档");
    assert.equal(tasks.get(id)?.run?.attempt, 1, "验收不应让 attempt 涨");
  } finally {
    await kernel.dispose();
  }
});

test("Kernel：重派上限按 run.attempt 判，不被验收员派单灌水", async () => {
  const root = tmp();
  seed(root);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false });
  try {
    await kernel.init();
    const tasks = new TaskStore(root);
    tasks.create({ id: "task-r", title: "续跑", teamId: "t1", member: "执行员" });
    tasks.transition("task-r", "todo");
    tasks.transition("task-r", "in_progress", { member: "执行员" });
    tasks.transition("task-r", "blocked", { member: "执行员", blockedReason: "no_report" });
    // 执行已尝试 4 次（其中没有被验收员灌水的可能）；再重派必须被上限挡住
    tasks.setRunState("task-r", {
      phase: "blocked",
      attempt: 4,
      reportState: "plain",
      updatedAt: new Date().toISOString(),
    });
    const r = String(kernel.runTool("assign_task", {
      teamId: "t1", taskId: "task-r", reworkTaskId: "task-r", member: "执行员",
      brief: "【目标】补完 out.md\n【完成标准】文件存在\n【材料与位置】工作区\n【限制】只动工作区",
      deadline: "30 分钟",
    }));
    assert.match(r, /已经重做 4 轮|别原地反复重做/, `应被重派上限挡住，实际：${r.slice(0, 200)}`);
  } finally {
    await kernel.dispose();
  }
});

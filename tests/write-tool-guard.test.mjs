// 实现单写工具守卫（2026-11-25）：要落文件的实现单派给无写工具成员 → 退回指引。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-wguard-"));
function setup(tools) {
  const root = tmp();
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({
    model: { provider: "test", baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
  }), "utf-8");
  const teams = new TeamStore(root);
  teams.createTeam("t1", "队");
  teams.writeMember("t1", {
    name: "调查员", role: "只读调查", roleId: "researcher", goal: "勘察", boundaries: ["只读"],
    tools, model: "m", limits: { maxTurns: 10, budgetTokens: 100000, wallClockMin: 10 },
    outputContract: { deliverable: "report.md", evidence: ["报告"], acceptance: ["完成"] }, escalateWhen: "卡住", body: "",
  });
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false });
  return { root, kernel };
}
const briefImpl = "【目标】在 F:\\proj 做出工程骨架，落文件写代码\n【完成标准】文件落盘\n【材料与位置】F:\\proj\n【限制】只动工作区";

test("实现单（要落文件）派给无写工具成员 → 开工时退回指引", async () => {
  const { kernel } = setup(["read_file", "list_dir", "grep", "run_command"]);
  await kernel.init();
  const out = String(kernel.runTool("assign_task", {
    teamId: "t1", taskId: "WO-IMPL", member: "调查员", brief: briefImpl, deadline: "30 分钟", mode: "execute",
  }));
  const m = out.match(/任务 ID：([A-Za-z0-9_-]+)/);
  assert.ok(m, out.slice(0, 160));
  const tid = m[1];
  const plan = kernel.handle("session.snapshot").board.decisions.find((d) => d.kind === "plan" && d.jobId === tid);
  assert.ok(plan, "应有契约");
  kernel.handle("decision.resolve", { id: plan.id, action: "start" });
  await new Promise((r) => setTimeout(r, 300));
  const feed = kernel.handle("session.snapshot").feed.map((c) => (c.title ?? "") + (c.text ?? "") + (c.body ?? "")).join("\n");
  assert.match(feed, /没有写工具|write_file/, "应提示缺写工具: " + feed);
  assert.match(feed, /run_command 写文件|implementer|只读调查员/, "应给指引");
  await kernel.dispose();
});

test("实现单派给有写工具成员 → 正常派单", async () => {
  const { kernel } = setup(["read_file", "write_file", "edit_file", "run_command"]);
  await kernel.init();
  const out = String(kernel.runTool("assign_task", {
    teamId: "t1", taskId: "WO-IMPL2", member: "调查员", brief: briefImpl, deadline: "30 分钟", mode: "execute",
  }));
  assert.match(out, /任务 ID/, "有写工具应正常派单: " + out);
  await kernel.dispose();
});

test("探索单（explore）无写工具 → 不拦（勘察不需写）", async () => {
  const { kernel } = setup(["read_file", "list_dir", "grep", "run_command"]);
  await kernel.init();
  const out = String(kernel.runTool("assign_task", {
    teamId: "t1", taskId: "WO-EXP", member: "调查员",
    brief: "【目标】勘察 F:\\proj 结构，落文件写一份事实底稿\n【完成标准】结论有依据\n【材料与位置】F:\\proj\n【限制】只读",
    deadline: "30 分钟", mode: "explore",
  }));
  assert.match(out, /任务 ID/, "explore 单不应被写工具守卫拦: " + out);
  await kernel.dispose();
});

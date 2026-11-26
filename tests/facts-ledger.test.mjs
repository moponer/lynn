// 事实账本与重派交接（2026-11-24）：重派给"已确认的事实"，不是"读取 x.yaml"的动作标签。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runMemberTask } from "../dist/main/member-runner.js";
import { Kernel } from "../dist/main/kernel.js";
import { TaskStore } from "../dist/main/task-store.js";
import { TeamStore } from "../dist/main/team-store.js";

const tmp = (p = "lynn-facts-") => fs.mkdtempSync(path.join(os.tmpdir(), p));

function profile(overrides = {}) {
  return {
    name: "林工",
    role: "勘察员",
    goal: "读材料出结论",
    boundaries: ["只动工作区"],
    tools: ["read_file", "write_file"],
    model: "deepseek-chat",
    limits: { maxTurns: 5, budgetTokens: 300000, wallClockMin: 20 },
    outputContract: { deliverable: "out.md", evidence: ["文件"], acceptance: ["可用"] },
    escalateWhen: "卡住",
    body: "",
    ...overrides,
  };
}
const tc = (id, name, args) => ({ id, name, arguments: JSON.stringify(args) });
function scriptedChat(script) {
  let i = 0;
  return async (input) => {
    const step = script[Math.min(i++, script.length - 1)];
    input.messages.push({ role: "assistant", content: step.content ?? null, tool_calls: step.toolCalls ?? [] });
    for (const c of step.toolCalls ?? []) input.messages.push({ role: "tool", tool_call_id: c.id, name: c.name, content: "占位" });
    return { content: step.content ?? "", toolCalls: step.toolCalls ?? [], promptTokens: 10, completionTokens: 5 };
  };
}

test("runMemberTask：facts 记录读过的区间与写过的文件", async () => {
  const wd = tmp();
  const lines = Array.from({ length: 500 }, (_, i) => `line ${i + 1}`).join("\n");
  fs.writeFileSync(path.join(wd, "big.txt"), lines, "utf-8");
  const chat = scriptedChat([
    { toolCalls: [tc("1", "read_file", { path: "big.txt", offset: 1, limit: 100 })] },
    { toolCalls: [tc("2", "read_file", { path: "big.txt", offset: 101, limit: 100 })] },
    { toolCalls: [tc("3", "write_file", { path: "out.md", content: "# 结论\n已读 1-200 行。" })] },
    { toolCalls: [tc("4", "submit_report", { text: "【完成】写好了", deliverables: ["out.md"] , say: "任务清楚了，我准备开工交回结果" })] },
  ]);
  const r = await runMemberTask({
    profile: profile(),
    brief: "读大文件出结论",
    deadline: "今天",
    tools: ["read_file", "write_file"],
    workdir: wd,
    model: { baseUrl: "http://x", apiKey: "k", model: "m" },
    chatFn: chat,
  });
  assert.equal(r.status, "reported");
  assert.ok(Array.isArray(r.facts) && r.facts.length >= 3, "应记录读/写事实");
  const reads = r.facts.filter((f) => f.kind === "read");
  assert.ok(reads.some((f) => f.path === "big.txt" && /第 1-100 行/.test(f.detail)), "第一段区间要记下来");
  assert.ok(reads.some((f) => /第 101-200 行/.test(f.detail)), "第二段区间要记下来");
  assert.ok(r.facts.some((f) => f.kind === "write" && f.path === "out.md"), "写出的产物要记下来");
});

test("Kernel：重派交接优先用事实账本（路径+区间），不是动作标签", async () => {
  const root = tmp();
  fs.writeFileSync(
    path.join(root, "settings.json"),
    JSON.stringify({
      model: { provider: "test", baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
    }),
    "utf-8",
  );
  const teams = new TeamStore(root);
  teams.createTeam("t1", "审计小组");
  teams.writeMember("t1", {
    name: "审计员", role: "代码审计", goal: "找隐患", boundaries: ["只动工作区"],
    tools: ["read_file", "write_file"], model: "m",
    limits: { maxTurns: 6, budgetTokens: 100000, wallClockMin: 10 },
    outputContract: { deliverable: "report.md", evidence: ["报告"], acceptance: ["有结论"] },
    escalateWhen: "卡住", body: "",
  });
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false });
  try {
    await kernel.init();
    const tasks = new TaskStore(root);
    tasks.create({ id: "task-f1", title: "读配置", teamId: "t1", member: "审计员" });
    tasks.transition("task-f1", "todo");
    tasks.transition("task-f1", "in_progress", { member: "审计员" });
    tasks.transition("task-f1", "blocked", { member: "审计员", blockedReason: "no_report" });
    // 上一轮的事实：读过两段、写过一个产物
    kernel.memberFacts.set("task-f1", [
      { kind: "read", path: "data/profile.yaml", detail: "第 172-421 行 / 共 12624 行", at: Date.now() },
      { kind: "read", path: "data/profile.yaml", detail: "第 422-671 行 / 共 12624 行", at: Date.now() },
      { kind: "write", path: "CONFIG-FACTS.md", detail: "已写入 CONFIG-FACTS.md（2117 字节）", at: Date.now() },
    ]);
    kernel.memberTrail.set("task-f1", ["读取 data/profile.yaml", "读取 data/profile.yaml"]);
    const r = kernel.runTool("assign_task", {
      teamId: "t1",
      taskId: "task-f1",
      reworkTaskId: "task-f1",
      member: "审计员",
      brief: "【目标】补齐组名清单\n【完成标准】CONFIG-FACTS.md 全量\n【材料与位置】工作区\n【限制】只读源文件",
      deadline: "30 分钟",
    });
    assert.notEqual(r.ok, false, `重派应成功：${JSON.stringify(r)}`);
    const plan = [...kernel.pendingPlans.values()].find((p) => p.taskId === "task-f1");
    assert.ok(plan, "重做应生成契约");
    assert.match(plan.brief, /上一轮已确认的事实/, "有事实账本时优先用它交接");
    assert.match(plan.brief, /第 172-421 行/, "交接要带具体区间");
    assert.match(plan.brief, /CONFIG-FACTS\.md/, "交接要带已有产物");
    assert.doesNotMatch(plan.brief, /读取 data\/profile\.yaml/, "不该再塞动作标签");
test("续跑注入：memberTaskIntro 渲染上一轮已确认事实（别重复勘察）", async () => {
  const { memberTaskIntro } = await import("../dist/main/member-runner.js");
  const input = {
    profile: profile(), brief: "【目标】勘察", deadline: "30 分钟", tools: ["read_file"],
    facts: [
      { kind: "read", path: "src/a.ts", detail: "第 1-200 行", at: 1 },
      { kind: "write", path: "out.md", detail: "1200 字节", at: 2 },
    ],
  };
  const intro = memberTaskIntro(input);
  assert.match(intro, /上一轮已确认的事实/, "应有事实段");
  assert.match(intro, /已读 src\/a.ts/, "应列已读区间");
  assert.match(intro, /已写 out.md/, "应列已写文件");
  assert.match(intro, /别重复勘察|不必再整篇读/, "应提示别重读");
  const noFacts = memberTaskIntro({ ...input, facts: [] });
  assert.doesNotMatch(noFacts, /上一轮已确认的事实/, "无事实不渲染该段");
});
  } finally {
    await kernel.dispose();
  }
});

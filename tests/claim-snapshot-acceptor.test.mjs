// 2026-12-08 实机长任务复盘暴露的三处问题回归：
//  A) 自动认领必须按「派单快照」只补本轮新增（旧 exe 不认领）
//  B) 确认者的验收结论不能覆盖任务真正的交付物
//  C) 确认者（只读评审）不被自动授予写/执行工具
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";
import { TaskStore } from "../dist/main/task-store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-rec-"));
const tc = (id, name, args) => ({ id, name, arguments: JSON.stringify(args) });

function seedModel(root) {
  fs.writeFileSync(
    path.join(root, "settings.json"),
    JSON.stringify({
      model: { provider: "test", baseUrl: "http://127.0.0.1:9/v1", model: "test-model", apiKey: { encrypted: false, data: "test-key" }, updatedAt: new Date().toISOString() },
    }),
    "utf-8",
  );
}
function scriptedChat(script) {
  let i = 0;
  return async (input) => {
    const step = script[Math.min(i++, script.length - 1)];
    input.messages.push({ role: "assistant", content: step.content ?? null, tool_calls: step.toolCalls ?? [] });
    for (const call of step.toolCalls ?? []) input.messages.push({ role: "tool", tool_call_id: call.id, name: call.name, content: "（占位）" });
    return { content: step.content ?? "", toolCalls: step.toolCalls ?? [], promptTokens: 10, completionTokens: 5 };
  };
}
async function until(fn, ms = 10000, label = "条件") {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`等待超时：${label}`);
}

// ---------- A) 派单快照 ----------
test("①b 自动认领快照：派单前就存在的旧 exe 不认领，只补本轮新文件", async () => {
  const root = tmp();
  seedModel(root);
  const kernel = new Kernel(root);
  try {
    await kernel.init();
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-snap-work-"));
    fs.mkdirSync(path.join(workdir, "deliverables", "portable"), { recursive: true });
    const oldExe = path.join(workdir, "deliverables", "portable", "desktop-client.exe");
    fs.writeFileSync(oldExe, Buffer.from("MZ-old-build"));
    const oldSize = fs.statSync(oldExe).size;
    const newMd = path.join(workdir, "deliverables", "new-report.md");
    fs.writeFileSync(newMd, "# 本轮新写的说明");
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(newMd, future, future);

    kernel.taskStore.create({ id: "task-snap", title: "快照测试", teamId: "t1" });
    // 派单快照里已有旧 exe
    kernel.taskStore.writeOutputSnapshot("task-snap", [{ path: "deliverables/portable/desktop-client.exe", size: oldSize }]);

    const claimed = kernel.autoClaimArtifacts("task-snap", workdir, []);
    assert.ok(claimed.some((p) => /new-report\.md$/i.test(p)), `本轮新文件应认领，实际：${claimed.join("、")}`);
    assert.ok(!claimed.some((p) => /desktop-client\.exe$/i.test(p)), "派单前的旧 exe 不该被认领");
  } finally {
    await kernel.dispose();
  }
});

// ---------- B/C) 确认者不覆盖交付物 + 无写权限 ----------
test("②b/②c 确认者不覆盖交付物，且只读评审拿不到写/执行工具", async () => {
  const root = tmp();
  seedModel(root);
  const teams = new TeamStore(root);
  teams.createTeam("t1", "验收组");
  teams.writeMember("t1", {
    name: "执行员", role: "干活", goal: "交付", boundaries: ["只动工作区"], tools: ["read_file", "write_file"],
    model: "test-model", limits: { maxTurns: 6, budgetTokens: 100000, wallClockMin: 10 },
    outputContract: { deliverable: "product.md", evidence: ["产物"], acceptance: ["有产物"] }, escalateWhen: "卡", body: "",
  });
  teams.writeMember("t1", {
    name: "验收员", role: "验收", goal: "核对", boundaries: ["只读"], tools: ["read_file", "list_dir"],
    model: "test-model", limits: { maxTurns: 6, budgetTokens: 100000, wallClockMin: 10 },
    outputContract: { deliverable: "结论", evidence: ["x"], acceptance: ["通过"] }, escalateWhen: "卡", body: "", acceptor: true,
  });
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false, advisorEnabled: false, heartbeat: false });
  const tasks = new TaskStore(root);
  try {
    await kernel.init();
    kernel.memberChatFn = scriptedChat([
      // 执行成员产出真正的交付物
      { toolCalls: [tc("1", "write_file", { path: "product.md", content: "# 真产物\n完成" })] },
      { toolCalls: [tc("2", "submit_report", { text: "完成", evidence: ["product.md"], deliverables: ["product.md"], say: "做完了" })] },
      // 确认者尝试写自己的验收结论（应当被拒：无写工具）
      { toolCalls: [tc("3", "write_file", { path: "验收结论.md", content: "# 验收结论\n通过" })] },
      { toolCalls: [tc("4", "read_file", { path: "product.md" })] },
      {
        toolCalls: [
          tc("5", "submit_report", {
            text: "【验收结论】通过：product.md 正文齐全", say: "验收完了",
            checks: [
              { checkId: "A1", pass: true, evidence: "product.md 存在且读过正文" },
              { checkId: "A2", pass: true, evidence: "结论清楚" },
              { checkId: "A3", pass: true, evidence: "无占位符" },
            ],
          }),
        ],
      },
    ]);
    const out = String(kernel.runTool("assign_task", {
      teamId: "t1", taskId: "task-acc", member: "执行员",
      brief: "【目标】写一份报告\n【完成标准】输出 product.md 且结论清楚\n【材料与位置】工作区\n【限制】只读不改源",
      deadline: "30 分钟", scale: "medium",
      acceptance: ["product.md 存在", "结论清楚", "无占位符"],
    }));
    const m = out.match(/任务 ID：([A-Za-z0-9_-]+)/);
    assert.ok(m, `派单回报 ID：${out.slice(0, 160)}`);
    const id = m[1];
    const plan = kernel.handle("session.snapshot").board.decisions.find((d) => d.kind === "plan" && d.jobId === id);
    assert.ok(plan);
    assert.equal(kernel.handle("decision.resolve", { id: plan.id, action: "start" }).ok, true);

    await until(() => (tasks.get(id)?.run?.verification?.length ?? 0) > 0, 12000, "确认者交核对表");
    const rec = tasks.get(id);
    const paths = (rec.deliverables ?? []).map((d) => d.path);
    assert.ok(paths.some((p) => /product\.md$/i.test(p)), `任务交付物应是执行成员的 product.md，实际：${paths.join("、")}`);
    assert.ok(!paths.some((p) => /验收结论\.md$/i.test(p)), `确认者的验收结论不该覆盖交付物，实际：${paths.join("、")}`);
    // C：确认者无写工具 → 尝试写的文件不存在
    const ws = path.join(root, "tasks", id, "workspace");
    assert.equal(fs.existsSync(path.join(ws, "验收结论.md")), false, "只读确认者不该能写文件");
  } finally {
    await kernel.dispose();
  }
});

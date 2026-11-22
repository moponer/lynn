// 验收护栏（2026-11-20 P2）：
//  - 同一卡点连续两次 → 禁止再返工（不是继续打回）；
//  - 卡点指纹会把编号/路径/数字归一，避免"同一堵墙换说法"逃过；
//  - GUI 工具没绑定窗口时拒绝，不能摸任意桌面。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel, blockerFingerprint } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";
import { Toolkit } from "../dist/main/toolkit.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-acc-"));

function seedModel(root) {
  fs.writeFileSync(
    path.join(root, "settings.json"),
    JSON.stringify({
      model: {
        provider: "test",
        baseUrl: "http://127.0.0.1:9/v1",
        model: "test-model",
        apiKey: { encrypted: false, data: "test-key" },
        updatedAt: new Date().toISOString(),
      },
    }),
    "utf-8",
  );
}

function seedTeam(root) {
  const teams = new TeamStore(root);
  teams.createTeam("t1", "验收小组");
  teams.writeMember("t1", {
    name: "测试员",
    role: "功能测试",
    goal: "把功能跑通并给出证据",
    boundaries: ["只动工作区"],
    tools: ["read_file", "run_command"],
    model: "test-model",
    limits: { maxTurns: 8, budgetTokens: 100000, wallClockMin: 10 },
    outputContract: { deliverable: "report.md", evidence: [], acceptance: ["有结论"] },
    escalateWhen: "卡住",
    body: "",
  });
}

const BRIEF = [
  "【目标】验证删除流程",
  "【完成标准】测试文件从磁盘消失",
  "【材料与位置】任务工作区",
  "【限制】只动工作区",
].join("\n");

test("卡点指纹：编号/路径/数字归一后，同一堵墙得到同一枚指纹", () => {
  const a = blockerFingerprint("CDP 127.0.0.1:9222 连不上，pid=20528，文件 F:\\cleanking\\build\\bin\\CleanKing.exe", "report");
  const b = blockerFingerprint("CDP 127.0.0.1:9333 连不上，pid=99999，文件 F:\\tmp\\other\\CleanKing.exe", "report");
  assert.equal(a, b);
  assert.notEqual(a, blockerFingerprint("页面空白", "report"));
  assert.notEqual(a, blockerFingerprint("CDP 127.0.0.1:9222 连不上", "reject"));
});

test("同一卡点连续两次：assign_task 拒绝再次返工", async () => {
  const root = tmp();
  seedModel(root);
  seedTeam(root);
  const kernel = new Kernel(root);
  try {
    kernel.handle("config.prefs", { autoStart: false, heartbeat: false, supervisor: false });
    await kernel.init();
    const assigned = String(await kernel.runTool("assign_task", {
      teamId: "t1",
      taskId: "task-1",
      member: "测试员",
      brief: BRIEF,
      deadline: "30 分钟",
    }));
    assert.match(assigned, /任务契约|计划|开工/);
    // 工单 ID 系统生成：从返回文案解析真 ID
    const m = assigned.match(/任务 ID：(task-[A-Za-z0-9-]+)/);
    assert.ok(m, `派单要回报系统生成的任务 ID：${assigned.slice(0, 160)}`);
    const id1 = m[1];

    // 同一卡点记两次（隔 10 分钟；5 分钟内同 sig 会去重，那是同一轮的两笔）
    kernel.taskStore.noteBlocker(id1, "report:cdp", new Date(Date.now() - 10 * 60_000).toISOString());
    kernel.taskStore.noteBlocker(id1, "report:cdp");
    assert.equal(kernel.taskStore.blockerStreak(id1), 2);

    const again = await kernel.runTool("assign_task", {
      teamId: "t1",
      taskId: id1,
      member: "测试员",
      brief: BRIEF,
      deadline: "30 分钟",
      reworkTaskId: id1,
    });
    assert.match(again, /同一卡点已连续/);
    assert.match(again, /停手/);
  } finally {
    await kernel.dispose();
  }
});

test("GUI 工具：没绑定窗口就拒绝，不能摸桌面", async () => {
  if (process.platform !== "win32") return;
  const dataRoot = tmp();
  const work = path.join(dataRoot, "tasks", "t-gui", "workspace");
  fs.mkdirSync(work, { recursive: true });
  const toolkit = new Toolkit(work, { gui: { taskId: "t-gui", dataRoot } });
  const list = JSON.parse(await toolkit.execute("gui_windows", {}));
  assert.equal(list.ok, true);
  assert.ok(Array.isArray(list.windows));
  await assert.rejects(() => toolkit.execute("gui_screenshot", {}), /还没有绑定目标窗口/);
});

// 2026-12-07 清单第二批：
//  ⑤ 派单查重（补测试/说明）
//  ⑦ in_review 超时兜底：核对表完整且无 blocker → 自动验收归档
//  ④ 写读比：成员工具读/写次数，读多写少提示
//  ③ 自动拆单：超出单张工单体量 → 自动拆 2–3 张子单挂同一父单
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";
import { TaskStore } from "../dist/main/task-store.js";
import { findDuplicateAssignment } from "../dist/main/assignment-guard.js";
import { readWriteNudge, readWriteRatio } from "../dist/main/read-write-balance.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-batch2-"));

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
  teams.createTeam("t1", "执行小组");
  teams.writeMember("t1", {
    name: "执行员",
    role: "干活",
    goal: "按完成标准交付",
    boundaries: ["只动工作区"],
    tools: ["read_file", "write_file"],
    model: "test-model",
    limits: { maxTurns: 6, budgetTokens: 100000, wallClockMin: 10 },
    outputContract: { deliverable: "report.md", evidence: ["报告"], acceptance: ["有结论"] },
    escalateWhen: "卡住",
    body: "",
  });
}

const BRIEF =
  "【目标】做一批交付\n【完成标准】见验收点\n【材料与位置】工作区\n【限制】只动工作区";

// ---------- ⑤ 派单查重 ----------

test("⑤ 派单查重：不同团队不误拦（同一把尺子按团队隔离）", () => {
  const existing = [
    { taskId: "x", title: "阶段5-A 统计 .tsx 文件数", member: "执行员", teamId: "t2", status: "in_progress" },
  ];
  assert.equal(
    findDuplicateAssignment(existing, { title: "阶段5-A 统计 .tsx 文件数", member: "执行员", teamId: "t1" }),
    null,
  );
  // 同团队仍应命中
  assert.equal(
    findDuplicateAssignment(existing, { title: "阶段5-A 统计 .tsx 文件数", member: "执行员", teamId: "t2" })?.taskId,
    "x",
  );
});

// ---------- ④ 写读比 ----------

test("④ 写读比：读多写少提示；均衡/读太少/不能写/已提示都不提示", () => {
  const base = { turns: 2, canWrite: true, alreadyNudged: false };
  assert.equal(readWriteNudge({ ...base, readOps: 12, writeOps: 0 }).nudge, true);
  assert.equal(readWriteNudge({ ...base, readOps: 12, writeOps: 2 }).nudge, true); // 读是写 6 倍
  assert.equal(readWriteNudge({ ...base, readOps: 12, writeOps: 4 }).nudge, false); // 3 倍，算均衡
  assert.equal(readWriteNudge({ ...base, readOps: 5, writeOps: 0 }).nudge, false); // 读太少
  assert.equal(readWriteNudge({ ...base, turns: 1, readOps: 12, writeOps: 0 }).nudge, false);
  assert.equal(readWriteNudge({ ...base, readOps: 12, writeOps: 0, canWrite: false }).nudge, false);
  assert.equal(readWriteNudge({ ...base, readOps: 12, writeOps: 0, alreadyNudged: true }).nudge, false);
  const msg = readWriteNudge({ ...base, readOps: 12, writeOps: 0 }).message ?? "";
  assert.match(msg, /读 12 次/);
  assert.match(msg, /先写进目标文件/);
  assert.equal(readWriteRatio(0, 0), 0);
  assert.equal(readWriteRatio(5, 0), Infinity);
  assert.equal(readWriteRatio(10, 2), 5);
});

// ---------- ⑦ in_review 超时兜底 ----------

test("⑦ in_review 超时兜底：核对表完整且无 blocker 才自动验收归档", async () => {
  const root = tmp();
  seedModel(root);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false, advisorEnabled: false, heartbeat: false });
  const tasks = new TaskStore(root);
  try {
    await kernel.init();
    // 三张待审单
    kernel.registerReport("t1", "task-r1", "worker", "完成", ["x.md"]); // 完整核对表 → 自动归档
    kernel.registerReport("t1", "task-r2", "worker", "完成", ["x.md"]); // 核对表没过 → 不自动
    kernel.registerReport("t1", "task-r3", "worker", "完成", ["x.md"]); // 顾问判过会返工 → 不自动
    kernel.taskStore.setRunState("task-r1", {
      type: "verification",
      verification: [{ checkId: "A1", pass: true, evidence: "x.md 存在并已读正文" }],
    });
    kernel.taskStore.setRunState("task-r2", {
      type: "verification",
      verification: [{ checkId: "A1", pass: false, evidence: "" }],
    });
    kernel.taskStore.setRunState("task-r3", {
      type: "verification",
      verification: [{ checkId: "A1", pass: true, evidence: "x.md 存在" }],
    });
    kernel.advisorBlockedTasks.add("task-r3");

    kernel.reapStaleInReview(0); // 0ms：任何 in_review 都算超时

    assert.equal(tasks.get("task-r1")?.status, "done", "完整核对表应自动验收归档");
    assert.equal(tasks.get("task-r2")?.status, "in_review", "核对表没过不该自动归档");
    assert.equal(tasks.get("task-r3")?.status, "in_review", "顾问判过会返工不该自动归档");
  } finally {
    await kernel.dispose();
  }
});

// ---------- ③ 自动拆单 ----------

test("③ 自动拆单：超出体量自动生成 2–3 张子单挂同一父单", async () => {
  process.env.LYNN_TEST_AUTOSPLIT = "1";
  const root = tmp();
  seedModel(root);
  seedTeam(root);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false, advisorEnabled: false, heartbeat: false });
  const tasks = new TaskStore(root);
  try {
    await kernel.init();
    const nine = Array.from({ length: 9 }, (_, i) => `验收点 ${i + 1}`);
    const out = String(
      kernel.runTool("assign_task", {
        teamId: "t1",
        taskId: "task-big",
        member: "执行员",
        brief: BRIEF,
        deadline: "30 分钟",
        acceptance: nine,
      }),
    );
    assert.match(out, /自动拆成 3 张子单/, `应自动拆单，实际：${out.slice(0, 200)}`);
    const parent = tasks.get("task-big");
    assert.ok(parent, "父单应存在");
    assert.equal(parent.parentId, null, "父单没有上级");
    const children = tasks.list().filter((t) => t.parentId === "task-big");
    assert.equal(children.length, 3, "应生成 3 张子单");
    for (const c of children) {
      assert.equal(c.status, "todo", "子单挂在待开工");
      assert.equal(c.acceptance?.length, 3, "9 个验收点应均分到 3 张子单");
      assert.match(c.title, /子单/);
    }
  } finally {
    await kernel.dispose();
    delete process.env.LYNN_TEST_AUTOSPLIT;
  }
});

test("③ 自动拆单：小单不拆，仍按单张派", async () => {
  process.env.LYNN_TEST_AUTOSPLIT = "1";
  const root = tmp();
  seedModel(root);
  seedTeam(root);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false, advisorEnabled: false, heartbeat: false });
  try {
    await kernel.init();
    const out = String(
      kernel.runTool("assign_task", {
        teamId: "t1",
        taskId: "task-small",
        member: "执行员",
        brief: BRIEF,
        deadline: "30 分钟",
        acceptance: ["验收点 1", "验收点 2"],
      }),
    );
    assert.ok(!/自动拆成/.test(out), "小单不该被拆");
  } finally {
    await kernel.dispose();
    delete process.env.LYNN_TEST_AUTOSPLIT;
  }
});

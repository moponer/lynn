// 编排意图闸接线（Stage 1，2026-11-26）：影子模式不改变行为、只留证据；enforce 才真拦。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TaskStore } from "../dist/main/task-store.js";
import { TeamStore } from "../dist/main/team-store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-gate-"));
function setup(prefs = {}) {
  const root = tmp();
  fs.writeFileSync(
    path.join(root, "settings.json"),
    JSON.stringify({
      model: { provider: "t", baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
      prefs: { autoStart: false, heartbeat: false, supervisor: false, orchestratorGate: "shadow", ...prefs },
    }),
    "utf-8",
  );
  // 团队必须存在，否则 assign_task 在闸之前就因建队失败返回
  const teams = new TeamStore(root);
  teams.createTeam("team-x", "测试队");
  teams.writeMember("team-x", {
    name: "某人", role: "开发", goal: "完成任务", boundaries: ["只动工作区"],
    tools: ["read_file", "write_file"], model: "m",
    limits: { maxTurns: 8, budgetTokens: 120000, wallClockMin: 10 },
    outputContract: { deliverable: "out.md", evidence: [], acceptance: ["a"] },
    escalateWhen: "卡住", body: "",
  });
  teams.writeMember("team-x", {
    name: "另一人", role: "开发", goal: "完成任务", boundaries: ["只动工作区"],
    tools: ["read_file", "write_file"], model: "m",
    limits: { maxTurns: 8, budgetTokens: 120000, wallClockMin: 10 },
    outputContract: { deliverable: "out.md", evidence: [], acceptance: ["a"] },
    escalateWhen: "卡住", body: "",
  });
  const kernel = new Kernel(root);
  return { root, kernel, tasks: new TaskStore(root) };
}
const BRIEF = "【目标】读材料写产物\n【完成标准】产出 out.md\n【材料与位置】工作区\n【限制】只动工作区";

function logText(root) {
  const f = path.join(root, "logs", "agent.log");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf-8") : "";
}

test("影子模式：本群已有在办单时再派新单 → 照常派（不拦），但记 policy_shadow", async () => {
  const { root, kernel, tasks } = setup();
  await kernel.init();
  try {
    // 先造一张在办单
    tasks.create({ id: "t-live", title: "读材料写产物", teamId: "team-x", threadId: kernel.ensureThreadId(), acceptance: ["a"] });
    tasks.transition("t-live", "todo", { threadId: kernel.ensureThreadId() });
    tasks.transition("t-live", "in_progress", { member: "某人", threadId: kernel.ensureThreadId() });

    const out = String(kernel.runTool("assign_task", { teamId: "team-x", member: "另一人", brief: BRIEF, deadline: "10 分钟" }));
    // 影子模式：新单仍被创建（返回了任务 ID），说明没有被拦
    assert.match(out, /任务 ID：|任务契约已呈给用户/, out.slice(0, 200));
    const log = logText(root);
    assert.match(log, /policy_shadow/, "影子模式必须留证据");
    assert.match(log, /dispatch_goal_busy/, "应记录『本该拦下』的原因");
  } finally {
    await kernel.dispose();
  }
});

test("enforce 模式：本群已有在办单时再派新单 → 拦下并给替代", async () => {
  const { root, kernel, tasks } = setup({ orchestratorGate: "enforce" });
  await kernel.init();
  try {
    tasks.create({ id: "t-live", title: "读材料写产物", teamId: "team-x", threadId: kernel.ensureThreadId(), acceptance: ["a"] });
    tasks.transition("t-live", "todo", { threadId: kernel.ensureThreadId() });
    tasks.transition("t-live", "in_progress", { member: "某人", threadId: kernel.ensureThreadId() });

    const out = String(kernel.runTool("assign_task", { teamId: "team-x", member: "另一人", brief: BRIEF, deadline: "10 分钟" }));
    assert.match(out, /编排闸/, out.slice(0, 300));
    assert.match(out, /dispatch_goal_busy/, "应给出规则号");
    assert.match(logText(root), /policy_enforced/);
  } finally {
    await kernel.dispose();
  }
});

test("enforce 模式：重派不带 changes → 拦下", async () => {
  const { root, kernel, tasks } = setup({ orchestratorGate: "enforce" });
  await kernel.init();
  try {
    tasks.create({ id: "t-rw", title: "一张单", teamId: "team-x", threadId: kernel.ensureThreadId(), acceptance: ["a"] });
    tasks.transition("t-rw", "todo", { threadId: kernel.ensureThreadId() });
    tasks.transition("t-rw", "in_progress", { member: "某人", threadId: kernel.ensureThreadId() });

    const out = String(kernel.runTool("assign_task", {
      teamId: "team-x", member: "某人", brief: BRIEF, deadline: "10 分钟", reworkTaskId: "t-rw",
    }));
    assert.match(out, /rework_no_changes/, out.slice(0, 300));
  } finally {
    await kernel.dispose();
  }
});


/**
 * 2026-11-26 修正（影子模式抓到的误伤）：enforce 下"本群有活单"不再一刀切，
 * 只有新单与在办单**确实是同一件事**才拦。实机那次把两张不同审计单判成重复。
 */
test("enforce 模式：不同目标的并行派单 → 放行（不再是有活单就拦）", async () => {
  const { root, kernel, tasks } = setup({ orchestratorGate: "enforce" });
  await kernel.init();
  try {
    tasks.create({ id: "t-live2", title: "桌面端现状审计", teamId: "team-x", threadId: kernel.ensureThreadId(), acceptance: ["a"] });
    tasks.transition("t-live2", "todo", { threadId: kernel.ensureThreadId() });
    tasks.transition("t-live2", "in_progress", { member: "某人", threadId: kernel.ensureThreadId() });

    const out = String(kernel.runTool("assign_task", { teamId: "team-x", member: "另一人", brief: BRIEF, deadline: "10 分钟" }));
    assert.doesNotMatch(out, /编排闸/, "两件不同的事不该被闸拦：" + out.slice(0, 200));
  } finally {
    await kernel.dispose();
  }
});

test("off 模式：完全不记录 policy_*", async () => {
  const { root, kernel, tasks } = setup({ orchestratorGate: "off" });
  await kernel.init();
  try {
    tasks.create({ id: "t-live", title: "读材料写产物", teamId: "team-x", threadId: kernel.ensureThreadId(), acceptance: ["a"] });
    tasks.transition("t-live", "todo", { threadId: kernel.ensureThreadId() });
    tasks.transition("t-live", "in_progress", { member: "某人", threadId: kernel.ensureThreadId() });
    kernel.runTool("assign_task", { teamId: "team-x", member: "另一人", brief: BRIEF, deadline: "10 分钟" });
    const log = logText(root);
    assert.doesNotMatch(log, /policy_shadow/);
    assert.doesNotMatch(log, /policy_enforced/);
  } finally {
    await kernel.dispose();
  }
});

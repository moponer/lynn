// 巡检定群（2026-11-20 回归）。
//
// 用户报的现象：一个群的任务已经结束，群里还在冒「巡检」。
// 根因是心跳/巡检的事实集是全局的：别的群还有待审/停滞单，正在看的这个群
// （所有单都 done/canceled）也会被叫醒，并在本群落卡、起巡检轮。
// 这里直接构造「A 群有活、B 群已收工」的状态，断言 B 群零巡检、A 群才有。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-patrol-"));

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
    tools: ["read_file", "write_file", "run_command"],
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

async function setup() {
  const root = tmp();
  seedModel(root);
  seedTeam(root);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false, heartbeat: true, supervisor: false, heartbeatMinutes: 1 });
  await kernel.init();
  return { kernel, root };
}

function patrolCards(kernel) {
  return kernel.feed.filter((c) => c.title === "巡检" || c.badge === "心跳" || (c.text ?? "").includes("自动巡检"));
}

test("B 群已收工、A 群还有单：心跳与巡检都不该在 B 群出现", async () => {
  const { kernel } = await setup();
  try {
    const a = kernel.handle("session.snapshot").thread.id;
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
    // 让这张单离开「等用户确认契约」：契约单不算停滞，巡检本来就该沉默。
    // 这里模拟契约已确认、单子进了待办，但成员还没开工。
    kernel.pendingPlans.clear();
    kernel.taskStore.transition(id1, "todo");

    // 新开 B 群（已收工：没有任何工单）
    const b = kernel.handle("session.new", {}).threadId;
    assert.ok(b && b !== a);
    assert.deepEqual(patrolCards(kernel), [], "新群不该带任何巡检卡");

    const submitted = [];
    kernel.submitTurn = (text) => submitted.push(String(text));

    // 直接把心跳 tick 打在 B 群：A 群有 backlog，但 B 群没活 → 一次都不该叫醒
    kernel.heartbeatTick("event");
    assert.deepEqual(submitted, [], "已收工的 B 群不能被 A 群的单叫醒");
    assert.deepEqual(patrolCards(kernel), [], "B 群不能落巡检卡");

    // 切回 A 群：这时才该有本群巡检
    kernel.handle("thread.switch", { id: a });
    assert.ok(
      submitted.some((t) => t.includes("心跳巡检") || t.includes("[自动巡检]")),
      "切回有活的 A 群后，应该补一次本群巡检",
    );
  } finally {
    await kernel.dispose();
  }
});

test("A 群成员静默不会在 B 群起「自动巡检」；切回 A 才跟进", async () => {
  const { kernel } = await setup();
  try {
    const a = kernel.handle("session.snapshot").thread.id;
    const assigned = String(await kernel.runTool("assign_task", {
      teamId: "t1",
      taskId: "task-1",
      member: "测试员",
      brief: BRIEF,
      deadline: "30 分钟",
    }));
    // 工单 ID 系统生成：从返回文案解析真 ID
    const m = assigned.match(/任务 ID：(task-[A-Za-z0-9-]+)/);
    assert.ok(m, `派单要回报系统生成的任务 ID：${assigned.slice(0, 160)}`);
    const id1 = m[1];
    const b = kernel.handle("session.new", {}).threadId;
    assert.ok(b && b !== a);

    const submitted = [];
    kernel.submitTurn = (text) => submitted.push(String(text));
    // 模拟 A 群的成员在跑且长时间没动作
    kernel.memberRuns.set(id1, new Promise(() => {}));
    kernel.memberStepAt.set(id1, Date.now() - 10 * 60_000);
    kernel.lastSupervisorAt = 0;

    kernel.supervisorTick();
    assert.deepEqual(submitted, [], "A 群成员静默不能在 B 群起巡检");
    assert.ok(
      !kernel.feed.some((c) => (c.text ?? "").includes("开始跟进")),
      "B 群不该出现「开始跟进」卡",
    );

    kernel.handle("thread.switch", { id: a });
    // 切群本身会补一次心跳巡检，这里只看 supervisorTick 的结果
    submitted.length = 0;
    kernel.lastSupervisorAt = 0;
    kernel.supervisorTick();
    assert.ok(
      submitted.some((t) => t.includes("[自动巡检]")),
      "切回 A 群后才该对静默成员起巡检",
    );
    kernel.memberRuns.clear();
  } finally {
    await kernel.dispose();
  }
});

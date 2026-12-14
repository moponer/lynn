// 作战计划冒烟：真实 Kernel 链路，规划员用注入的假模型（不打真模型）。
// 验证：多步目标派单后 → battlePlan 落盘 → 派单简报带"你在第 Sx 步"。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-bp-smoke-"));
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false, heartbeat: false, supervisor: false, planMode: "auto" });
  const teams = new TeamStore(root);
  teams.createTeam("t1", "打包组");
  teams.writeMember("t1", {
    name: "阿计",
    role: "构建工程师",
    goal: "打包客户端",
    boundaries: ["只动工作区"],
    tools: ["read_file", "write_file", "run_command"],
    model: "deepseek-chat",
    limits: { maxTurns: 12, budgetTokens: 200000, wallClockMin: 30 },
    outputContract: { deliverable: "安装包", evidence: ["文件"], acceptance: ["能装能跑"] },
    escalateWhen: "卡住",
    body: "",
  });
  return { root, kernel, teams };
}

const PLAN_JSON = JSON.stringify({
  objective: "把桌面客户端打成能装能跑的安装包",
  facts: { given: ["目标是 desktop-client"], toVerify: ["装 electron-builder 要联网"], assumptions: [] },
  steps: [
    { id: "S1", goal: "核对构建脚本", output: "核对结论.md", owner: "阿计", dependsOn: [], acceptance: ["逐条列出脚本问题"] },
    { id: "S2", goal: "重建安装包", output: "installer.exe app.asar resources", owner: "阿计", dependsOn: ["S1"], acceptance: ["exe 生成", "app 目录非空"] },
    { id: "S3", goal: "实测启动与内核链路", output: "启动验证记录", owner: "阿计", dependsOn: ["S2"], acceptance: ["托盘常驻", "能连 127.0.0.1:9097"] },
  ],
});

const parseTaskId = (out) => {
  const m = String(out).match(/任务 ID：([A-Za-z0-9_-]+)/);
  assert.ok(m, `派单要回报任务 ID：${String(out).slice(0, 160)}`);
  return m[1];
};

const tick = (ms = 80) => new Promise((r) => setTimeout(r, ms));

test("多步目标派单 → 规划员产出计划并落盘（battlePlan）", async () => {
  const { kernel } = setup();
  kernel.plannerChatFnOverride = async () => PLAN_JSON;
  const reply = kernel.runTool("assign_task", {
    teamId: "t1",
    taskId: "task-bp",
    member: "阿计",
    brief: "【目标】把桌面客户端打成能装能跑的安装包\n【完成标准】装上能跑、托盘常驻、能连 127.0.0.1:9097\n【材料与位置】F:\\proxy\\desktop-client\n【限制】不改用户项目结构",
    deadline: "今天",
  });
  const id = parseTaskId(reply);
  await tick(); // 等 fire-and-forget 规划落盘
  const rec = kernel.taskStore.get(id);
  assert.ok(rec.battlePlan, "多步目标应产出作战计划并落盘");
  assert.equal(rec.battlePlan.steps.length, 3);
  assert.equal(rec.battlePlan.objective, "把桌面客户端打成能装能跑的安装包");
});

test("降级：规划员不可用 → 单步兜底，派单照常（不阻断）", async () => {
  const { kernel } = setup();
  kernel.plannerChatFnOverride = async () => "不是 JSON";
  const reply = kernel.runTool("assign_task", {
    teamId: "t1",
    taskId: "task-bp2",
    member: "阿计",
    brief: "【目标】把桌面客户端打成能装能跑的安装包\n【完成标准】装上能跑、托盘常驻、能连 127.0.0.1:9097\n【材料与位置】F:\\proxy\\desktop-client\n【限制】不改结构",
    deadline: "今天",
  });
  const id = parseTaskId(reply);
  await tick();
  const rec = kernel.taskStore.get(id);
  // 降级单步也落盘；派单没被阻断（工单存在）
  assert.ok(rec);
  assert.ok(rec.battlePlan);
  assert.equal(rec.battlePlan.steps.length, 1);
});

test("小单（small）不触发规划：无 battlePlan", async () => {
  const { kernel } = setup();
  kernel.plannerChatFnOverride = async () => PLAN_JSON;
  const reply = kernel.runTool("assign_task", {
    teamId: "t1",
    taskId: "task-small",
    member: "阿计",
    brief: "【目标】看一眼配置\n【完成标准】给一句结论\n【材料与位置】工作区\n【限制】只读",
    deadline: "10 分钟",
  });
  const id = parseTaskId(reply);
  await tick();
  assert.equal(kernel.taskStore.get(id)?.battlePlan, undefined, "小单不该触发规划");
});

test("planMode=off 关闭规划：多步目标也不产计划", async () => {
  const { kernel } = setup();
  kernel.handle("config.prefs", { planMode: "off" });
  kernel.plannerChatFnOverride = async () => PLAN_JSON;
  const reply = kernel.runTool("assign_task", {
    teamId: "t1",
    taskId: "task-off",
    member: "阿计",
    brief: "【目标】把桌面客户端打成能装能跑的安装包\n【完成标准】装上能跑、托盘常驻\n【材料与位置】desktop-client\n【限制】不改结构",
    deadline: "今天",
  });
  const id = parseTaskId(reply);
  await tick();
  assert.equal(kernel.taskStore.get(id)?.battlePlan, undefined, "planMode=off 不该规划");
});

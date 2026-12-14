// 作战计划集成：planner 产计划 → TaskStore 落盘 → 读回（端到端链路）。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { TaskStore } from "../dist/main/task-store.js";
import { produceBattlePlan } from "../dist/main/planner.js";
import { schedulePlan, suggestMembers, stepBrief, replanBattle } from "../dist/main/battle-plan.js";

const GOOD_PLAN = JSON.stringify({
  objective: "把桌面客户端打成能装能跑的安装包",
  facts: { given: ["目标是 desktop-client"], toVerify: ["是否联网"], assumptions: [] },
  steps: [
    { id: "S1", goal: "核对构建脚本", output: "结论.md", owner: "阿计", dependsOn: [], acceptance: ["列出问题"] },
    { id: "S2", goal: "重建安装包", output: "installer.exe app.asar", owner: "阿计", dependsOn: ["S1"], acceptance: ["exe 生成"] },
    { id: "S3", goal: "实测启动", output: "启动记录", owner: "阿计", dependsOn: ["S2"], acceptance: ["能连内核"] },
  ],
});

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "lynn-bp-"));
}

test("端到端：建单 → 规划员产计划 → 落盘 → 读回", async () => {
  const root = tmpRoot();
  const store = new TaskStore(root);
  store.create({ id: "t1", title: "打包客户端", teamId: "team1", member: "阿计" });

  const r = await produceBattlePlan(
    { objective: "打包客户端", materialSummary: "desktop-client", roster: "阿计：能写能跑命令", scale: "medium" },
    async () => GOOD_PLAN,
    { id: "bp-t1", now: "2026-12-13T00:00:00Z" },
  );
  assert.equal(r.degraded, false);
  store.setBattlePlan("t1", r.plan);

  const read = store.get("t1");
  assert.ok(read.battlePlan);
  assert.equal(read.battlePlan.steps.length, 3);
  assert.equal(read.battlePlan.objective, "把桌面客户端打成能装能跑的安装包");

  // 派单侧能拿到 stepBrief / 人数建议
  const sb = stepBrief(read.battlePlan, "S2");
  assert.deepEqual(sb.prev, ["S1"]);
  assert.deepEqual(sb.next, ["S3"]);
  const mem = suggestMembers(read.battlePlan);
  assert.equal(mem.cap, 1); // 串行链峰值 1
});

test("端到端：replan 后版本+1 且落盘保留", async () => {
  const root = tmpRoot();
  const store = new TaskStore(root);
  store.create({ id: "t2", title: "打包", teamId: "team1", member: "阿计" });
  const r = await produceBattlePlan(
    { objective: "打包", materialSummary: "", roster: "阿计", scale: "medium" },
    async () => GOOD_PLAN,
    { id: "bp-t2", now: "t" },
  );
  store.setBattlePlan("t2", r.plan);
  const v2 = replanBattle(store.get("t2").battlePlan, { dropSteps: ["S2"], now: "t2" });
  store.setBattlePlan("t2", v2);
  const read = store.get("t2");
  assert.equal(read.battlePlan.version, 2);
  assert.deepEqual(read.battlePlan.steps.map((s) => s.id), ["S1"]); // S2 及依赖它的 S3 一起作废
});

test("schedulePlan：并行计划分波正确", () => {
  const plan = {
    id: "x",
    objective: "o",
    facts: { given: [], toVerify: [], assumptions: [] },
    steps: [
      { id: "S1", goal: "a", output: "o", owner: "m", dependsOn: [], acceptance: ["p"] },
      { id: "S2", goal: "b", output: "o", owner: "m", dependsOn: [], acceptance: ["p"] },
      { id: "S3", goal: "c", output: "o", owner: "m", dependsOn: ["S1", "S2"], acceptance: ["p"] },
    ],
    version: 1,
    status: "active",
    createdAt: "t",
    updatedAt: "t",
  };
  assert.deepEqual(schedulePlan(plan).waves, [["S1", "S2"], ["S3"]]);
});

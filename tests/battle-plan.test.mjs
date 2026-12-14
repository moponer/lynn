// 作战计划（battle-plan.ts）单测：纯函数，脱离内核跑。
//
// 覆盖：validate（完整性/唯一/依赖/环）、schedule（拓扑波/并行/环）、
//       stepBrief（相邻/依赖就绪）、replan（事实合并/作废闭包/新增）、suggestMembers（人数封顶）。

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  validateBattlePlan,
  schedulePlan,
  stepBrief,
  replanBattle,
  planProgress,
  suggestMembers,
  needsPlan,
} from "../dist/main/battle-plan.js";

/** 造一个最小合法计划 */
function makePlan(over = {}) {
  return {
    id: "bp-1",
    objective: "把桌面客户端打成能装能跑的安装包",
    facts: { given: ["目标是 F:\\proxy\\desktop-client"], toVerify: ["装 electron-builder 是否联网"], assumptions: [] },
    steps: [
      { id: "S1", goal: "核对构建脚本", output: "核对结论.md", owner: "阿计", dependsOn: [], acceptance: ["逐条列出脚本问题"] },
      { id: "S2", goal: "重建安装包", output: "dist/*.exe + resources/app", owner: "阿计", dependsOn: ["S1"], acceptance: ["exe 生成", "app 目录非空"] },
      { id: "S3", goal: "实测启动与内核链路", output: "启动验证记录", owner: "阿计", dependsOn: ["S2"], acceptance: ["托盘常驻", "能连 127.0.0.1:9097"] },
    ],
    version: 1,
    status: "active",
    createdAt: "2026-12-13T00:00:00Z",
    updatedAt: "2026-12-13T00:00:00Z",
    ...over,
  };
}

// ---------- validate ----------

test("validateBattlePlan：合法计划 → null", () => {
  assert.equal(validateBattlePlan(makePlan()), null);
});

test("validateBattlePlan：空目标/空步骤/缺 owner/缺判据 都拒", () => {
  assert.match(validateBattlePlan(makePlan({ objective: "" })), /缺 objective/);
  assert.match(validateBattlePlan(makePlan({ steps: [] })), /至少要有一步/);
  const noOwner = makePlan();
  noOwner.steps[0].owner = "";
  assert.match(validateBattlePlan(noOwner), /缺 owner/);
  const noAcc = makePlan();
  noAcc.steps[0].acceptance = [];
  assert.match(validateBattlePlan(noAcc), /缺 acceptance/);
});

test("validateBattlePlan：id 非法/重复/依赖不存在/自依赖 都拒", () => {
  const bad = makePlan();
  bad.steps[0].id = "step-1";
  assert.match(validateBattlePlan(bad), /id 非法/);

  const dup = makePlan();
  dup.steps[1].id = "S1";
  assert.match(validateBattlePlan(dup), /重复/);

  const missDep = makePlan();
  missDep.steps[1].dependsOn = ["S9"];
  assert.match(validateBattlePlan(missDep), /依赖了不存在/);

  const self = makePlan();
  self.steps[1].dependsOn = ["S2"];
  assert.match(validateBattlePlan(self), /依赖了自己/);
});

test("validateBattlePlan：循环依赖被拒", () => {
  const cyc = makePlan();
  cyc.steps[0].dependsOn = ["S3"]; // S1<-S3<-S2<-S1 成环
  assert.match(validateBattlePlan(cyc), /循环依赖/);
});

// ---------- schedule ----------

test("schedulePlan：串行链 → 每波一步", () => {
  const { waves } = schedulePlan(makePlan());
  assert.deepEqual(waves, [["S1"], ["S2"], ["S3"]]);
});

test("schedulePlan：并行波 → 第一波多步", () => {
  const plan = makePlan({
    steps: [
      { id: "S1", goal: "a", output: "o", owner: "x", dependsOn: [], acceptance: ["p"] },
      { id: "S2", goal: "b", output: "o", owner: "y", dependsOn: [], acceptance: ["p"] },
      { id: "S3", goal: "c", output: "o", owner: "z", dependsOn: ["S1", "S2"], acceptance: ["p"] },
    ],
  });
  const { waves } = schedulePlan(plan);
  assert.deepEqual(waves, [["S1", "S2"], ["S3"]]);
});

test("schedulePlan：有环返回 cycle", () => {
  const cyc = makePlan();
  cyc.steps[0].dependsOn = ["S3"];
  const r = schedulePlan(cyc);
  assert.ok(r.cycle && r.cycle.length > 0);
});

// ---------- stepBrief ----------

test("stepBrief：给中间步的相邻与依赖就绪", () => {
  const b = stepBrief(makePlan(), "S2");
  assert.equal(b.step.id, "S2");
  assert.deepEqual(b.prev, ["S1"]);
  assert.deepEqual(b.next, ["S3"]);
  assert.equal(b.depsReady, true);
});

test("stepBrief：不存在的步 → null", () => {
  assert.equal(stepBrief(makePlan(), "S9"), null);
});

// ---------- replan ----------

test("replanBattle：合并事实 + 版本+1", () => {
  const p = replanBattle(makePlan(), { factUpdates: { given: ["电子构建用 electron-builder"] } });
  assert.equal(p.version, 2);
  assert.ok(p.facts.given.includes("电子构建用 electron-builder"));
  assert.equal(p.status, "active");
});

test("replanBattle：作废步连带依赖它的步一起作废（闭包）", () => {
  const p = replanBattle(makePlan(), { dropSteps: ["S2"] });
  // S2 被 drop，依赖 S2 的 S3 也应连带作废
  assert.deepEqual(p.steps.map((s) => s.id), ["S1"]);
});

test("replanBattle：新增步依赖被作废步时剪掉悬空依赖", () => {
  const p = replanBattle(makePlan(), {
    dropSteps: ["S2"],
    addSteps: [{ id: "S4", goal: "换法重打", output: "exe", owner: "阿计", dependsOn: ["S2"], acceptance: ["生成"] }],
  });
  const s4 = p.steps.find((s) => s.id === "S4");
  assert.ok(s4);
  assert.deepEqual(s4.dependsOn, []); // S2 已作废，悬空依赖被剪掉
});

// ---------- progress / members ----------

test("planProgress：串行 3 步 → 3 波，峰值 1", () => {
  const r = planProgress(makePlan());
  assert.equal(r.total, 3);
  assert.equal(r.waves, 3);
  assert.equal(r.parallelPeak, 1);
});

test("suggestMembers：并行第一波封顶起手 2", () => {
  const plan = makePlan({
    steps: [
      { id: "S1", goal: "a", output: "o", owner: "x", dependsOn: [], acceptance: ["p"] },
      { id: "S2", goal: "b", output: "o", owner: "y", dependsOn: [], acceptance: ["p"] },
      { id: "S3", goal: "c", output: "o", owner: "z", dependsOn: [], acceptance: ["p"] },
    ],
  });
  const m = suggestMembers(plan);
  assert.equal(m.kickoff, 2); // 封顶 2
  assert.equal(m.cap, 3);
  assert.deepEqual(m.ownerConflicts, []); // 不同 owner，无冲突
});

test("suggestMembers：并行波里同 owner 多个步 → ownerConflicts 报出", () => {
  const plan = makePlan({
    steps: [
      { id: "S1", goal: "a", output: "o", owner: "调研员", dependsOn: [], acceptance: ["p"] },
      { id: "S2", goal: "b", output: "o", owner: "调研员", dependsOn: [], acceptance: ["p"] },
      { id: "S3", goal: "c", output: "o", owner: "调研员", dependsOn: [], acceptance: ["p"] },
    ],
  });
  const m = suggestMembers(plan);
  assert.equal(m.cap, 3);
  assert.equal(m.ownerConflicts.length, 1);
  assert.equal(m.ownerConflicts[0].owner, "调研员");
  assert.deepEqual(m.ownerConflicts[0].stepIds, ["S1", "S2", "S3"]);
});

// ---------- needsPlan（多步判定，独立于 scale） ----------

test("needsPlan：验收项≥3 → 要规划", () => {
  assert.equal(needsPlan("随便什么", ["a", "b", "c"]), true);
});

test("needsPlan：打包/安装包 + brief 里 3 条完成标准（散文）→ 要规划", () => {
  const brief = "【目标】把桌面客户端打成能装能跑的安装包\n【完成标准】装上能跑、托盘常驻、能连127.0.0.1:9097\n【材料与位置】desktop-client\n【限制】不改结构";
  assert.equal(needsPlan(brief, undefined), true);
});

test("needsPlan：单点小活 → 不规划", () => {
  assert.equal(needsPlan("【目标】看一眼配置给一句结论\n【完成标准】有结论", undefined), false);
});

test("needsPlan：多步信号（先…再…）→ 要规划", () => {
  assert.equal(needsPlan("先核对脚本再重建安装包", ["有 exe"]), true);
});

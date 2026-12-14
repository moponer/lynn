// 规划员（planner.ts）单测：纯逻辑，chat 注入 mock，不碰内核/模型。
//
// 覆盖：JSON 抽取（含围栏）、规整、校验失败重试、降级单步、成功一次过。

import { test } from "node:test";
import assert from "node:assert/strict";

import { extractPlanJson, normalizePlan, produceBattlePlan, fallbackSingleStepPlan } from "../dist/main/planner.js";

const GOOD = JSON.stringify({
  objective: "把客户端打成安装包并实测",
  facts: { given: ["目标是 desktop-client"], toVerify: ["是否联网"], assumptions: [] },
  steps: [
    { id: "S1", goal: "核对构建脚本", output: "结论.md", owner: "阿计", dependsOn: [], acceptance: ["列出问题"] },
    { id: "S2", goal: "重建安装包", output: "dist/*.exe", owner: "阿计", dependsOn: ["S1"], acceptance: ["exe 生成"] },
  ],
});

const req = { objective: "把客户端打成安装包", materialSummary: "desktop-client 目录", roster: "阿计：能写能跑命令", scale: "medium" };

// ---------- extract ----------

test("extractPlanJson：纯 JSON / 围栏 / 前后废话 都能抽", () => {
  assert.ok(extractPlanJson(GOOD));
  assert.ok(extractPlanJson("```json\n" + GOOD + "\n```"));
  assert.ok(extractPlanJson("好的，这是计划：\n" + GOOD + "\n希望有帮助"));
});

test("extractPlanJson：非 JSON → null", () => {
  assert.equal(extractPlanJson("我不会做"), null);
  assert.equal(extractPlanJson(""), null);
});

// ---------- normalize ----------

test("normalizePlan：补 id/version/时间，字段齐全", () => {
  const obj = extractPlanJson(GOOD);
  const p = normalizePlan(obj, "bp-x", "2026-12-13T00:00:00Z");
  assert.equal(p.id, "bp-x");
  assert.equal(p.version, 1);
  assert.equal(p.steps.length, 2);
  assert.equal(p.steps[0].owner, "阿计");
});

test("normalizePlan：缺 owner 填「待招」", () => {
  const obj = extractPlanJson(JSON.stringify({ objective: "x", steps: [{ id: "S1", goal: "a", output: "o", acceptance: ["p"] }] }));
  const p = normalizePlan(obj, "bp", "t");
  assert.equal(p.steps[0].owner, "待招");
});

// ---------- produceBattlePlan ----------

test("produceBattlePlan：一次合法 → degraded=false", async () => {
  const chat = async () => GOOD;
  const r = await produceBattlePlan(req, chat, { id: "bp1", now: "t" });
  assert.equal(r.degraded, false);
  assert.equal(r.attempts, 1);
  assert.equal(r.plan.steps.length, 2);
});

test("produceBattlePlan：首次不合法、第二次合法 → 重试成功", async () => {
  let n = 0;
  const chat = async () => (n++ === 0 ? "胡说八道" : GOOD);
  const r = await produceBattlePlan(req, chat, { id: "bp2", now: "t" });
  assert.equal(r.degraded, false);
  assert.equal(r.attempts, 2);
  assert.ok(r.errors.length >= 1);
});

test("produceBattlePlan：一直不合法 → 降级单步（不阻断）", async () => {
  const chat = async () => "始终不是 JSON";
  const r = await produceBattlePlan(req, chat, { id: "bp3", now: "t", maxAttempts: 3 });
  assert.equal(r.degraded, true);
  assert.equal(r.attempts, 3);
  assert.equal(r.plan.steps.length, 1); // 单步兜底
  assert.equal(r.plan.steps[0].id, "S1");
});

test("produceBattlePlan：chat 抛错也降级，不抛穿", async () => {
  const chat = async () => {
    throw new Error("模型 429");
  };
  const r = await produceBattlePlan(req, chat, { id: "bp4", now: "t" });
  assert.equal(r.degraded, true);
  assert.ok(r.errors.some((e) => /429/.test(e)));
});

test("produceBattlePlan：校验不过（循环依赖）算失败 → 降级或重试", async () => {
  const cyc = JSON.stringify({
    objective: "x",
    steps: [
      { id: "S1", goal: "a", output: "o", owner: "m", dependsOn: ["S2"], acceptance: ["p"] },
      { id: "S2", goal: "b", output: "o", owner: "m", dependsOn: ["S1"], acceptance: ["p"] },
    ],
  });
  const r = await produceBattlePlan(req, async () => cyc, { id: "bp5", now: "t", maxAttempts: 2 });
  assert.equal(r.degraded, true);
  assert.ok(r.errors.some((e) => /循环/.test(e)));
});

// ---------- fallback ----------

test("fallbackSingleStepPlan：单步、owner=待招", () => {
  const p = fallbackSingleStepPlan(req, "bp6", "t");
  assert.equal(p.steps.length, 1);
  assert.equal(p.steps[0].owner, "待招");
  assert.equal(p.objective, req.objective);
});

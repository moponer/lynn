// 目标拆解（goal-clarify.ts）单测：评估型模糊目标识别。
import { test } from "node:test";
import assert from "node:assert/strict";
import { isEvalGoal, GOAL_DECOMPOSE_HINT } from "../dist/main/goal-clarify.js";

test("isEvalGoal：评估/判断型目标命中", () => {
  for (const s of [
    "项目进行到哪一步了，是否可以出安装包使用了",
    "这个能不能上线",
    "还差什么才能交付",
    "现在什么情况",
    "好了没",
    "进度如何",
    "能不能用",
    "可不可以出包",
  ]) {
    assert.equal(isEvalGoal(s), true, `应命中：${s}`);
  }
});

test("isEvalGoal：普通任务/闲聊不误伤", () => {
  for (const s of [
    "帮我写一份周报",
    "把订单表整理成月报",
    "查一下北京天气",
    "生成一个 README",
    "分析这段代码的问题",
  ]) {
    assert.equal(isEvalGoal(s), false, `不该命中：${s}`);
  }
});

test("GOAL_DECOMPOSE_HINT：含三步拆解与'不要把执行当问题'纪律", () => {
  assert.match(GOAL_DECOMPOSE_HINT, /核对现状/);
  assert.match(GOAL_DECOMPOSE_HINT, /判定/);
  assert.match(GOAL_DECOMPOSE_HINT, /差什么|缺项/);
  assert.match(GOAL_DECOMPOSE_HINT, /不要把「要不要我真做/);
});

// 自主性口径（2026-12-07 用户）：
//   1) 一切以目标完成为标准：首次配额给足，轮次/token 不是天花板；
//   2) 绝不问用户「要不要继续」；异常先换人/换策略；
//   3) 成员轮次用尽但已有进展时自动延长（autoExtend），连续续不动才转人工判断。
import { test } from "node:test";
import assert from "node:assert/strict";
import { scaleLimits } from "../dist/main/task-scale.js";
import { composeSystemPrompt } from "../dist/main/persona.js";

test("首次配额给足：small 30 轮 / 600K，medium 60 轮 / 1.5M，large 120 轮 / 4M", () => {
  const small = scaleLimits("small");
  const medium = scaleLimits("medium");
  const large = scaleLimits("large");
  assert.ok(small.maxTurns >= 30 && small.budgetTokens >= 600_000, JSON.stringify(small));
  assert.ok(medium.maxTurns >= 60 && medium.budgetTokens >= 1_500_000, JSON.stringify(medium));
  assert.ok(large.maxTurns >= 120 && large.budgetTokens >= 4_000_000, JSON.stringify(large));
  // 墙钟也放宽（轮次够了但时间先到，等于没给）
  assert.ok(small.wallClockMin >= 90 && large.wallClockMin >= 360, "wallClock 也要给足");
});

test("常驻提示词：以目标完成为标准，且明确禁止问「要不要继续」", () => {
  const p = composeSystemPrompt("");
  assert.match(p, /一切以目标完成为标准/, "要写清判定标准");
  assert.match(p, /绝不问用户「要不要继续」/, "要明确禁止请示继续");
  assert.match(p, /轮次\/预算用尽不是停下的理由/, "轮次不是停下的理由");
  // 旧的"回一句继续等"这种教她消极的话不能再出现
  assert.ok(!/只是慢就回一句/.test(p), "不该再教她回「继续等」");
});

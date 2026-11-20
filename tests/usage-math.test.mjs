/**
 * 用量口径测试（2026-11-19）。
 *
 * 起因：用户截图质疑"这统计对吗"。实测三个矛盾：
 *  · 「输入·计费 160.1K」实际是未命中部分，总输入 871.1K（少报 5.4 倍）
 *  · 「缓存写入 0」其实是渠道不回报，不是确定为零
 *  · 「上下文 4% · 44.7K」两者来自不同来源（44.7K/128K = 35%）
 *
 * 这些测试守住修好之后的口径，防止回退。
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  cacheHitRate,
  cacheWriteUnknown,
  contextUsage,
  totalPromptInput,
} from "../dist/shared/contract.js";

/** 用户截图里那组真实数字 */
const REAL = {
  turnIn: 0,
  turnOut: 0,
  sessionIn: 160_100,
  sessionOut: 35_400,
  cacheRead: 711_000,
  cacheWrite: 0,
  cost: 0,
  contextTokens: 44_700,
  contextWindow: 128_000,
  contextPercent: 35,
};

test("输入合计 = 新输入 + 缓存命中 + 缓存写入（不是只算未命中）", () => {
  assert.equal(totalPromptInput(REAL), 160_100 + 711_000 + 0);
  assert.ok(totalPromptInput(REAL) > REAL.sessionIn * 5, "总输入必须显著大于 sessionIn，否则又退化成只报未命中");
});

test("缓存写入 0 但命中 > 0 → 判定为未知，界面该显示 —", () => {
  assert.equal(cacheWriteUnknown(REAL), true);
  // 真正写了缓存（>0）时不算未知
  assert.equal(cacheWriteUnknown({ ...REAL, cacheWrite: 1234 }), false);
  // 完全没用缓存（无读无写）时也不算未知，0 就是 0
  assert.equal(cacheWriteUnknown({ ...REAL, cacheRead: 0, cacheWrite: 0 }), false);
});

test("命中率公式：命中 /(未命中+命中+写入)，与输入合计口径一致", () => {
  const rate = cacheHitRate(REAL);
  assert.ok(rate !== undefined);
  assert.ok(Math.abs(rate - (711_000 / 871_100) * 100) < 0.01);
  assert.equal(Math.round(rate), 82);
});

test("上下文：有上游 percent 时以它为准，token 用它反推（同源）", () => {
  const ctx = contextUsage(REAL);
  assert.equal(ctx.estimated, false);
  assert.equal(ctx.percent, 35);
  assert.equal(ctx.tokens, Math.round((35 / 100) * 128_000), "token 必须由 percent 反推，不能用自己的累加值");
  // 反推回来的百分比与 token 自洽
  assert.ok(Math.abs((ctx.tokens / REAL.contextWindow) * 100 - ctx.percent) < 0.01);
});

test("上下文：没有上游 percent 时退回自累加值，并标记 estimated", () => {
  const ctx = contextUsage({ ...REAL, contextPercent: null });
  assert.equal(ctx.estimated, true);
  assert.ok(Math.abs((ctx.percent ?? 0) - (44_700 / 128_000) * 100) < 0.01);
});

test("上下文全无数据时返回 null，不显示假 0", () => {
  const ctx = contextUsage({ ...REAL, contextPercent: null, contextTokens: 0 });
  assert.equal(ctx.percent, null);
  assert.equal(ctx.tokens, null);
});

test("回归防线：绝不允许 percent 与 tokens 互相矛盾（实机那次的 4%·44.7K）", () => {
  const ctx = contextUsage(REAL);
  const impliedPct = ((ctx.tokens ?? 0) / REAL.contextWindow) * 100;
  assert.ok(Math.abs(impliedPct - (ctx.percent ?? 0)) < 0.5, `percent ${ctx.percent} 与 tokens ${ctx.tokens} 不自洽`);
});

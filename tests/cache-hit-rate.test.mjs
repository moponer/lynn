// 缓存命中率可判读性（2026-11-22）：端点没报缓存字段时显示「—」而不是 0%。
// 起因：实机截图"命中率全是 0%"，但上下文才 2%——端点 11-22 起不再上报缓存字段，
// 旧逻辑 cacheHitRate 只判 prompt>0，报出 0%，用户误以为"缓存完全没用上/很浪费"。
import { test } from "node:test";
import assert from "node:assert/strict";
import { cacheHitRate } from "../dist/shared/contract.js";

const base = {
  turnIn: 0, turnOut: 0, sessionIn: 0, sessionOut: 0, cacheRead: 0, cacheWrite: 0,
  cost: 0, contextTokens: 0, contextWindow: 128000,
};

test("端点上报且有命中 → 正常命中率（命中 /（未命中+命中+写入））", () => {
  assert.equal(Math.round(cacheHitRate({ ...base, sessionIn: 100, cacheRead: 300, cacheFieldsReported: true })), 75);
});

test("端点明确未上报（cacheFieldsReported=false）→ undefined，界面显示「—」而非 0%", () => {
  assert.equal(cacheHitRate({ ...base, sessionIn: 500, cacheRead: 0, cacheFieldsReported: false }), undefined);
});

test("老数据无标志 + 真没命中 → 0（保持旧行为，不误判）", () => {
  assert.equal(cacheHitRate({ ...base, sessionIn: 500, cacheRead: 0 }), 0);
});

test("输入全 0 → undefined（不显示假 0）", () => {
  assert.equal(cacheHitRate({ ...base }), undefined);
});

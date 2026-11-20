/**
 * 用量口径的内核侧守卫（2026-11-19）。
 *
 * 直连路径（不经 Pi）原来把 contextTokens 当"历次吞吐累加"：
 *   contextTokens: this.usage.contextTokens + promptTokens + completionTokens
 * 多轮之后这个值必然远超窗口，实机就出现「上下文 4% · 44.7K」的自相矛盾。
 *
 * 上下文占用是"此刻"的读数，必须覆盖写。这条测试盯住源码，防止被改回累加。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.resolve(HERE, "../src/main/kernel.ts"), "utf-8");

test("直连路径的 contextTokens 必须是覆盖写（本轮 prompt 总量），不许累加历史吞吐", () => {
  // 反面写法：contextTokens: this.usage.contextTokens + ...
  const accumulate = /contextTokens:\s*this\.usage\.contextTokens\s*\+/.test(SRC);
  assert.equal(accumulate, false, "contextTokens 又被写成累加了：上下文占用必须是此刻值，不是会话累计吞吐");
  // 正面写法必须在：contextTokens: result.promptTokens + write
  assert.match(SRC, /contextTokens:\s*result\.promptTokens\s*\+\s*write/, "直连路径应把本轮 prompt 总量作为上下文占用");
});

test("直连路径必须下发 contextWindow，否则前端算不出百分比", () => {
  assert.match(
    SRC,
    /contextWindow:\s*this\.usage\.contextWindow\s*>\s*0\s*\?\s*this\.usage\.contextWindow\s*:\s*128_000/,
    "直连路径缺 contextWindow：前端会一直显示「—」",
  );
});

test("契约层的推导函数与内核口径一致（输入合计含缓存）", async () => {
  const { totalPromptInput, cacheWriteUnknown } = await import("../dist/shared/contract.js");
  const v = { sessionIn: 160_100, cacheRead: 711_000, cacheWrite: 0 };
  assert.equal(totalPromptInput(v), 871_100);
  assert.equal(cacheWriteUnknown(v), true);
});

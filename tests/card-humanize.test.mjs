import { test } from "node:test";
import assert from "node:assert/strict";
import { toHumanLine, isCleanHumanLine } from "../dist/main/card-humanize.js";

/**
 * 卡片人话化（原型 B 强制分流）：正文清洗出人话，原文进 detail。
 * 纯函数单测：不猜、不丢信息、去掉机器痕迹。
 */

test("toHumanLine：状态标记 + 路径 + 轮次被清掉，留结论", () => {
  const raw =
    "【完成有保留】desktop-client 是 Electron 空壳：只接了 4 个 IPC 通道。事实已落盘 F:\\proxy\\facts\\现状底稿.md。" +
    "第 8/8 轮，已用 20K tokens，工具 read_file/list_dir。";
  const line = toHumanLine(raw);
  assert.match(line, /Electron 空壳/);
  assert.ok(!line.includes("【完成有保留】"), "状态标记要去掉");
  assert.ok(!line.includes("F:\\proxy"), "路径要去掉");
  assert.ok(!line.includes("8/8"), "轮次要去掉");
  assert.ok(!line.includes("tokens"), "token 要去掉");
  assert.ok(line.length <= 80);
});

test("toHumanLine：只有一句且很短 → 原样保留（不把话改没）", () => {
  assert.equal(toHumanLine("看完了，是空壳。"), "看完了，是空壳。");
});

test("toHumanLine：清洗后过短 → 退回原句，不丢信息", () => {
  const raw = "【完成】x。"; // 清洗后只剩 "x"，<6 字
  const line = toHumanLine(raw);
  assert.ok(line.length >= 2, "过短时退回原句");
  assert.ok(!line.includes("【完成】"), "即便退回也不带状态标记");
});

test("isCleanHumanLine：人话=true，带机器痕迹=false", () => {
  assert.equal(isCleanHumanLine("看完了。"), true);
  assert.equal(isCleanHumanLine("【完成】看完了"), false);
  assert.equal(isCleanHumanLine("见 F:\\proxy\\a.md"), false);
  assert.equal(isCleanHumanLine("x".repeat(200)), false, "太长不算人话");
});

test("toHumanLine：空输入与超长截断", () => {
  assert.equal(toHumanLine(""), "");
  assert.equal(toHumanLine(undefined), "");
  const long = "这是一句话没有句号".repeat(30);
  assert.ok(toHumanLine(long).length <= 81, "80 字 + 一个省略号");
});

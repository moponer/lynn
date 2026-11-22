// 上下文预算与分片（2026-11-22 审）：超长任务不能撑爆上下文，也不能把大文本整篇塞简报。
//  - validateBrief：>600 字单行正文 → 退回并教分片（不派单）
//  - compactToolHistory：折叠确定性（前缀缓存不失效）/ 不破坏 tool_calls 配对 / 保留最近 N / 短不折
//  - clipToolOutput：超 12000 截断保留头尾，小结果原样
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateBrief, clipToolOutput } from "../dist/main/member-runner.js";
import { compactToolHistory, compactThreshold, compactKeepRecent, FOLD_MARK } from "../dist/main/history-compact.js";

const HEAD = "【目标】把源材料整理成报告\n【完成标准】报告存在且数字一致\n【材料与位置】工作区 orders.csv\n【限制】只做 9 月";

test("分片：简报里贴了单行 >600 字正文 → 退回并教拆 part 文件", () => {
  const hugeLine = "这是一段成稿正文".repeat(120); // 单行 >600，且不像路径
  const r = validateBrief(HEAD + "\n" + hugeLine);
  assert.ok(r, "应退回");
  assert.match(r, /分片|part/i, "应教分片");
  assert.match(r, /没有派单/, "退回不派单");
});

test("分片：长路径行/代码行不误判（正当长行放行）", () => {
  const longPath = "C:\\Users\\Administrator\\some\\very\\deep\\" + "folder\\".repeat(80) + "file.md";
  const r = validateBrief(HEAD + "\n" + longPath);
  assert.equal(r, null, "路径长行不该被当大文本退回");
});

test("折叠：保留最近 N 条，只折较早的长结果；短结果不折", () => {
  const msgs = [];
  for (let i = 0; i < 10; i += 1) {
    msgs.push({ role: "assistant", content: null, tool_calls: [{ id: "c" + i }] });
    msgs.push({ role: "tool", tool_call_id: "c" + i, content: "块" + i + "\n" + "y".repeat(2000) });
  }
  const out = compactToolHistory(msgs, { keepRecent: 3 });
  const tools = out.messages.filter((m) => m.role === "tool");
  assert.equal(tools.filter((t) => String(t.content).startsWith(FOLD_MARK)).length, 7, "折掉较早 7 条");
  for (const t of tools.slice(-3)) assert.ok(!String(t.content).startsWith(FOLD_MARK), "最近 3 条不折");
});

test("折叠：确定性（同输入两次结果一致 → 前缀缓存不失效）", () => {
  const msgs = [];
  for (let i = 0; i < 8; i += 1) {
    msgs.push({ role: "assistant", content: null, tool_calls: [{ id: "c" + i }] });
    msgs.push({ role: "tool", tool_call_id: "c" + i, content: "块" + i + "\n" + "z".repeat(2500) });
  }
  const a = compactToolHistory(msgs, { keepRecent: 2 });
  const b = compactToolHistory(msgs, { keepRecent: 2 });
  assert.deepEqual(a.messages.map((m) => m.content), b.messages.map((m) => m.content), "必须确定性");
});

test("折叠：不破坏 tool_calls ↔ tool 配对（id 保留、content 非空）", () => {
  const msgs = [
    { role: "assistant", content: null, tool_calls: [{ id: "idA" }] },
    { role: "tool", tool_call_id: "idA", content: "x".repeat(3000) },
    { role: "assistant", content: null, tool_calls: [{ id: "idB" }] },
    { role: "tool", tool_call_id: "idB", content: "ok" },
  ];
  const out = compactToolHistory(msgs, { keepRecent: 1 });
  assert.equal(out.messages[0].tool_calls[0].id, "idA");
  assert.equal(out.messages[1].tool_call_id, "idA");
  assert.ok(String(out.messages[1].content).length > 0, "折叠后 content 非空");
});

test("折叠参数：默认阈值 12 / 保留 6；env 可调且有上下限", () => {
  assert.equal(compactThreshold({}), 12);
  assert.equal(compactKeepRecent({}), 6);
  assert.equal(compactKeepRecent({ LYNN_COMPACT_KEEP: "3" }), 3);
  assert.equal(compactKeepRecent({ LYNN_COMPACT_KEEP: "999" }), 20);
});

test("clipToolOutput：超 12000 截断保留头尾；小结果/等于 CAP 原样", () => {
  const big = "A".repeat(20000) + "MIDDLE" + "B".repeat(20000);
  const out = clipToolOutput(big);
  assert.ok(out.length < big.length && out.length <= 12300);
  assert.match(out, /已省略/);
  assert.ok(out.startsWith("A") && out.endsWith("B"));
  assert.doesNotMatch(out, /MIDDLE/);
  assert.equal(clipToolOutput("小"), "小");
  assert.equal(clipToolOutput("C".repeat(12000)), "C".repeat(12000));
});

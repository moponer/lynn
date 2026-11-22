/**
 * 前缀指纹（P1-5）：用来回答"命中率为什么掉了"——同输入必须同指纹，
 * 消息或工具变了必须能区分。
 * 2026-11-23 L12③：工具 schema（description/parameters）变化也必须能区分——
 * 只取名字时这类前缀变化对指纹不可见，命中率掉了归因不到。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { prefixFingerprint } from "../dist/main/prefix-hash.js";

const tools = [{ type: "function", function: { name: "a", description: "", parameters: {} } }];
const base = [
  { role: "system", content: "s" },
  { role: "user", content: "hi" },
];

test("同输入同输出（确定性）", () => {
  const a = prefixFingerprint({ messages: base, tools });
  assert.equal(prefixFingerprint({ messages: base, tools }), a);
  assert.match(a, /^[0-9a-z]{7,10}$/);
});

test("消息变化、工具变化都要能识别", () => {
  const a = prefixFingerprint({ messages: base, tools });
  const withReply = prefixFingerprint({ messages: [...base, { role: "assistant", content: "ok" }], tools });
  assert.notEqual(withReply, a, "追加消息应改变指纹");
  const otherTool = prefixFingerprint({
    messages: base,
    tools: [{ type: "function", function: { name: "b", description: "", parameters: {} } }],
  });
  assert.notEqual(otherTool, a, "工具面变化应改变指纹");
  const edited = prefixFingerprint({ messages: [{ role: "system", content: "s" }, { role: "user", content: "hi!" }], tools });
  assert.notEqual(edited, a, "同长度但内容不同也要能识别");
});

test("messageLimit 之外的追加不影响（只看历史前缀）", () => {
  const a = prefixFingerprint({ messages: base, tools });
  const full = [...base, { role: "assistant", content: "x" }, { role: "user", content: "y" }];
  assert.equal(prefixFingerprint({ messages: full, tools, messageLimit: 2 }), a);
});

// ---------- 工具 schema digest（2026-11-23 L12③） ----------

const schemaTools = (description, parameters) => [
  { type: "function", function: { name: "a", description, parameters } },
];

test("同名不同描述 → 指纹不同（描述变化进前缀）", () => {
  const fp1 = prefixFingerprint({ messages: base, tools: schemaTools("读取文件", {}) });
  const fp2 = prefixFingerprint({ messages: base, tools: schemaTools("写入文件", {}) });
  assert.notEqual(fp1, fp2);
});

test("同名不同参数 → 指纹不同（参数 schema 变化进前缀）", () => {
  const p1 = { type: "object", properties: { path: { type: "string" } } };
  const p2 = { type: "object", properties: { path: { type: "string" }, limit: { type: "number" } } };
  const fp1 = prefixFingerprint({ messages: base, tools: schemaTools("", p1) });
  const fp2 = prefixFingerprint({ messages: base, tools: schemaTools("", p2) });
  assert.notEqual(fp1, fp2);
});

test("完全相同的 schema（不同对象实例）→ 指纹相同", () => {
  const mk = () => schemaTools("d", { type: "object", properties: { p: { type: "string" } } });
  assert.equal(
    prefixFingerprint({ messages: base, tools: mk() }),
    prefixFingerprint({ messages: base, tools: mk() }),
  );
});

test("消息变化 → 指纹不同（工具 schema 固定）", () => {
  const t = schemaTools("d", { x: 1 });
  const a = prefixFingerprint({ messages: base, tools: t });
  const b = prefixFingerprint({ messages: [...base, { role: "assistant", content: "ok" }], tools: t });
  assert.notEqual(a, b);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { prefixFingerprint, prefixChangeKind } from "../dist/main/prefix-hash.js";

/**
 * 前缀断点判定（2026-11-26）：纯追加不算断点。
 * 实机 13 条 cache_prefix_changed 全是 unknown——因为指纹把整段 messages 都算了进去，
 * 每追加一轮就"变"一次，真断点（压缩/折叠/换系统提示）反而被淹没。
 */

const sys = (s = "你是风铃") => ({ role: "system", content: s });
const user = (s) => ({ role: "user", content: s });
const asst = (s) => ({ role: "assistant", content: s });
const tools = [{ type: "function", function: { name: "t", description: "d", parameters: { type: "object" } } }];

test("纯追加：前缀没变只是变长 → append（不该记断点）", () => {
  const m1 = [sys(), user("一")];
  const prevFp = prefixFingerprint({ messages: m1, tools });
  const m2 = [...m1, asst("二")];
  const currentFp = prefixFingerprint({ messages: m2, tools });
  const overlapFp = prefixFingerprint({ messages: m2, tools, messageLimit: m1.length });

  assert.equal(
    prefixChangeKind({ prevFp, currentFp, overlapFp }),
    "append",
    "追加是缓存友好的，不能报成前缀变了",
  );
});

test("历史被压缩重写：前半段变了 → rewritten（必须记）", () => {
  const m1 = [sys(), user("一"), asst("二"), user("三")];
  const prevFp = prefixFingerprint({ messages: m1, tools });
  // 压缩：把前几条换成一条摘要
  const m2 = [sys(), user("摘要：一二三")];
  const currentFp = prefixFingerprint({ messages: m2, tools });
  const overlapFp = prefixFingerprint({ messages: m2, tools, messageLimit: m2.length });
  assert.equal(prefixChangeKind({ prevFp, currentFp, overlapFp }), "rewritten");
});

test("系统提示变了：即使长度不变也算 rewritten", () => {
  const m1 = [sys("旧人设"), user("一")];
  const prevFp = prefixFingerprint({ messages: m1, tools });
  const m2 = [sys("新人设"), user("一")];
  const currentFp = prefixFingerprint({ messages: m2, tools });
  const overlapFp = prefixFingerprint({ messages: m2, tools, messageLimit: m1.length });
  assert.equal(prefixChangeKind({ prevFp, currentFp, overlapFp }), "rewritten");
});

test("工具面变了：也算 rewritten", () => {
  const m = [sys(), user("一")];
  const prevFp = prefixFingerprint({ messages: m, tools });
  const currentFp = prefixFingerprint({ messages: m, tools: [...tools, { type: "function", function: { name: "t2", description: "", parameters: {} } }] });
  const overlapFp = prefixFingerprint({ messages: m, tools: [{ type: "function", function: { name: "t2", description: "", parameters: {} } }], messageLimit: m.length });
  assert.equal(prefixChangeKind({ prevFp, currentFp, overlapFp }), "rewritten");
});

test("没变 → none", () => {
  const m = [sys(), user("一")];
  const fp = prefixFingerprint({ messages: m, tools });
  assert.equal(prefixChangeKind({ prevFp: fp, currentFp: fp, overlapFp: fp }), "none");
});

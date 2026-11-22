/**
 * 上下文与可观测性加固（P4 / 架构审查 #19）：
 *  - L10：错误分类结构化 status 优先（LlmError），文案正则兜底——不再随语言/文案漂移落 unknown；
 *  - L12①：巡检用量按群隔离（patrolUsageOf），切群不互相污染。
 * L7（write 参数折叠）/L12③（schema digest）由 history-compact/prefix-hash 各自测试覆盖；
 * L8（直连水位闸）走 compactToolHistory + estimateTokens，集成路径覆盖，此处不重复造模型。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { LlmError } from "../dist/main/llm.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-ctxobs-"));
function mk() {
  const root = tmp();
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({
    model: { provider: "t", baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
  }), "utf-8");
  return new Kernel(root);
}

test("L10：LlmError 的 status 优先于文案（英文/无关键词也能正确分类）", () => {
  const k = mk();
  assert.equal(k.classifyError(new LlmError("totally opaque english text", 401)).code, "auth_401");
  assert.equal(k.classifyError(new LlmError("请求过于频繁", 429)).code, "rate_429");
  assert.equal(k.classifyError(new LlmError("backend exploded", 503)).code, "endpoint_5xx");
  assert.equal(k.classifyError(new LlmError("没有任何关键词的中文", 500)).code, "endpoint_5xx");
  assert.equal(k.classifyError(new LlmError("bad gateway", 502)).message, "端点返回服务端错误（502）。");
});

test("L10：非 LlmError / 无 status 走文案兜底（进程/网络/超时/未知）", () => {
  const k = mk();
  assert.equal(k.classifyError(new Error("connect ECONNREFUSED 127.0.0.1:9")).code, "network");
  assert.equal(k.classifyError(new Error("运行时超时未响应")).code, "timeout");
  assert.equal(k.classifyError(new Error("RPC worker 退出")).code, "worker_crashed");
  assert.equal(k.classifyError(new LlmError("incorrect api key provided")).code, "auth_401", "无 status 时文案兜底");
  assert.equal(k.classifyError(new Error("完全无法归类的错误")).code, "unknown");
});

test("L12①：巡检用量按群隔离，新群从 0 起，同群取回同一累计", () => {
  const k = mk();
  const a = k.patrolUsageOf("thA");
  a.in += 100; a.read += 50; a.out += 20; a.write += 5;
  const b = k.patrolUsageOf("thB");
  assert.deepEqual(b, { in: 0, out: 0, read: 0, write: 0 }, "别群从 0 起，不被 A 群污染");
  const a2 = k.patrolUsageOf("thA");
  assert.equal(a2, a, "同群取回同一累计对象");
  assert.equal(a2.in, 100);
  // A 群继续累加不影响 B
  a2.in += 1;
  assert.equal(k.patrolUsageOf("thB").in, 0);
});

/**
 * 并行回合·阶段 1（2026-11-23）：activeTurn 单快照 → 按群 Map 的结构转换。
 * 阶段 1 不变量：busy 闸保证至多 1 个 entry，getter/setter 兼容旧语义、行为零变化。
 * 这里钉住存储已按群就位（阶段 2 开并发的基础）；行为保持由全量套件证明。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Kernel } from "../dist/main/kernel.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-turnmap-"));
function mk() {
  const root = tmp();
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({
    model: { provider: "t", baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
  }), "utf-8");
  return new Kernel(root);
}
const ctx = (sessionId) => ({ sessionId, feed: [], history: [], liveCard: null, cardSeq: 0, ephemeralFrom: -1 });

test("activeTurn 写入按 sessionId 进群 Map，getter 取回那一个", () => {
  const k = mk();
  const a = ctx("thA");
  k.activeTurn = a;
  assert.equal(k.activeTurns.has("thA"), true, "存储按群键控");
  assert.equal(k.activeTurn, a, "getter 取回在跑轮次");
  assert.equal(k.activeTurnThreadId(), "thA");
  assert.equal(k.turnCtxFor("thA"), a);
  assert.equal(k.turnCtxFor("thB"), null, "别群取不到");
});

test("activeTurn=null 清空 Map；字段突变反映到 Map 里的对象", () => {
  const k = mk();
  const a = ctx("thA");
  k.activeTurn = a;
  k.activeTurn.liveCard = { id: "c1", kind: "lynn", text: "x", createdAt: "00:00" };
  assert.equal(k.turnCtxFor("thA").liveCard.id, "c1", "getter 返回 Map 内对象引用，突变生效");
  k.activeTurn = null;
  assert.equal(k.activeTurns.size, 0, "置 null 清空");
  assert.equal(k.activeTurn, null);
  assert.equal(k.activeTurnThreadId(), "");
});

test("turnCtxFor 按群精确取（阶段 2 并发解析基础）", () => {
  const k = mk();
  // 阶段 1 正常只有 1 个；这里直接验 Map 的按群取语义（不经过 busy 闸）
  k.activeTurns.set("thA", ctx("thA"));
  k.activeTurns.set("thB", ctx("thB"));
  assert.equal(k.turnCtxFor("thA").sessionId, "thA");
  assert.equal(k.turnCtxFor("thB").sessionId, "thB");
  assert.equal(k.turnCtxFor("thC"), null);
});

/**
 * 并行回合·阶段 2a（2026-11-23）：AsyncLocalStorage 轮次上下文解析。
 * 证明 Phase 2 的使能机制——两个并发异步链各自解析各自的 feed/history/liveCard，
 * 跨 await 交错不串（这正是免去 30 方法签名 threading 的关键）。
 * 单轮行为保持由全量套件证明（ALS store === activeTurn）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Kernel } from "../dist/main/kernel.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-als-"));
function mk() {
  const root = tmp();
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({
    model: { provider: "t", baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
  }), "utf-8");
  return new Kernel(root);
}
const ctx = (sessionId, marker) => ({
  sessionId,
  feed: [{ id: marker, kind: "lynn", text: marker, createdAt: "00:00" }],
  history: [{ role: "user", content: marker }],
  liveCard: null, cardSeq: 1, ephemeralFrom: -1,
});
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

test("ALS：两个并发异步链跨 await交错，各解析各的 feed/history（不串）", async () => {
  const k = mk();
  const a = ctx("thA", "A-feed");
  const b = ctx("thB", "B-feed");
  const seen = [];
  const run = (c, ms) => k.turnAls.run(c, async () => {
    await delay(ms); // 让出事件循环，制造交错
    seen.push([c.sessionId, k.curFeed()[0].id, k.curHistory()[0].content, k.activeTurnThreadId()]);
    await delay(ms);
    // 再次 await 后仍解析本链 ctx（ALS 跨 await 传播）
    assert.equal(k.curFeed()[0].id, c.feed[0].id, "交错后仍解析本链 feed");
    assert.equal(k.activeTurnThreadId(), c.sessionId);
  });
  await Promise.all([run(a, 5), run(b, 8)]);
  assert.deepEqual(seen.find((s) => s[0] === "thA"), ["thA", "A-feed", "A-feed", "thA"]);
  assert.deepEqual(seen.find((s) => s[0] === "thB"), ["thB", "B-feed", "B-feed", "thB"]);
});

test("ALS：链外回落 activeTurn / 当前视图（单轮兼容）", () => {
  const k = mk();
  // 无 activeTurn、无 ALS：用当前视图 this.feed
  k.feed = [{ id: "view", kind: "lynn", text: "view", createdAt: "00:00" }];
  assert.equal(k.curFeed()[0].id, "view");
  // 设 activeTurn（单轮）：链外解析 activeTurn
  const a = ctx("thA", "A-feed");
  k.activeTurn = a;
  assert.equal(k.curFeed()[0].id, "A-feed", "链外回落 activeTurn");
  assert.equal(k.activeTurnThreadId(), "thA");
  // ALS 链内优先于 activeTurn（并发时各链独立）
  const b = ctx("thB", "B-feed");
  k.turnAls.run(b, () => {
    assert.equal(k.curFeed()[0].id, "B-feed", "ALS store 优先于 activeTurn");
    assert.equal(k.activeTurnThreadId(), "thB");
  });
});

test("ALS：setCurLive/ephemeral 写入本链 ctx", () => {
  const k = mk();
  const a = ctx("thA", "A");
  k.turnAls.run(a, () => {
    const live = { id: "live-A", kind: "lynn", text: "", createdAt: "00:00", streaming: true };
    k.setCurLive(live);
    k.setCurEphemeralFrom(3);
    assert.equal(a.liveCard, live, "live 写进本链 ctx");
    assert.equal(a.ephemeralFrom, 3);
    assert.equal(k.curLive(), live);
    assert.equal(k.curEphemeralFrom(), 3);
  });
  assert.equal(a.liveCard.id, "live-A");
});

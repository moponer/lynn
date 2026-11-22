/**
 * 暖宿主池（P1-#12）纯逻辑单测：停泊/精确取回/TTL/LRU/在跑保护/清池。
 * 池不 stop 进程——淘汰清单返回调用方处置，这里断言清单正确。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const { HostPool } = await jiti.import("../src/main/runtime-pool.ts", { default: true });

const fake = (id, running = false) => ({ id, isRunning: () => running });

test("take：stamp 与 sessionDir 双精确匹配才复用；取走即出池", () => {
  const pool = new HostPool(3, 60_000);
  const h = fake("a");
  pool.park("thA", h, "s1", "/pi/A", 1000);
  assert.equal(pool.take("thA", "s1", "/pi/A", 2000), h);
  assert.equal(pool.has("thA"), false, "取走后出池（成为当前宿主）");
  assert.equal(pool.take("thA", "s1", "/pi/A", 2000), null);
});

test("take：stamp 不等 / sessionDir 不等 / 群不等 → 一律 null（防串群硬闸）", () => {
  const pool = new HostPool(3, 60_000);
  pool.park("thA", fake("a"), "s1", "/pi/A", 1000);
  assert.equal(pool.take("thA", "s2", "/pi/A", 2000), null, "配置变了不复用");
  assert.equal(pool.take("thA", "s1", "/pi/B", 2000), null, "会话目录不等不复用");
  assert.equal(pool.take("thB", "s1", "/pi/A", 2000), null, "别群取不到");
  assert.equal(pool.has("thA"), true, "不匹配不出池");
});

test("TTL：过期淘汰（在跑的跳过）；淘汰清单返回调用方", () => {
  const pool = new HostPool(3, 10_000);
  const idle = fake("idle");
  const running = fake("run", true);
  pool.park("thA", idle, "s", undefined, 1000);
  pool.park("thB", running, "s", undefined, 1000);
  const evicted = pool.park("thC", fake("c"), "s", undefined, 20_000);
  assert.ok(evicted.includes(idle), "空闲过期被淘汰");
  assert.ok(!evicted.includes(running), "在跑的过期也不淘汰（不打断回合）");
  assert.equal(pool.has("thB"), true);
});

test("LRU：超容量淘汰最旧空闲；全在跑时暂不淘汰", () => {
  const pool = new HostPool(2, 60_000);
  const a = fake("a"), b = fake("b"), c = fake("c");
  pool.park("t1", a, "s", undefined, 1000);
  pool.park("t2", b, "s", undefined, 2000);
  const evicted = pool.park("t3", c, "s", undefined, 3000);
  assert.deepEqual(evicted.map((h) => h.id), ["a"], "最旧的 a 被淘汰");
  assert.equal(pool.size(), 2);
  const pool2 = new HostPool(1, 60_000);
  pool2.park("t1", fake("r1", true), "s", undefined, 1000);
  const ev2 = pool2.park("t2", fake("r2", true), "s", undefined, 2000);
  assert.deepEqual(ev2, [], "全在跑：不淘汰，容量暂超标");
  assert.equal(pool2.size(), 2);
});

test("同群再停泊：旧宿主进淘汰清单（一群一暖宿主）", () => {
  const pool = new HostPool(3, 60_000);
  const old = fake("old"), neu = fake("new");
  pool.park("thA", old, "s1", undefined, 1000);
  const evicted = pool.park("thA", neu, "s2", undefined, 2000);
  assert.deepEqual(evicted.map((h) => h.id), ["old"]);
  assert.equal(pool.take("thA", "s2", undefined, 3000), neu);
});

test("clear：返回全部宿主供调用方 stop，池清空", () => {
  const pool = new HostPool(3, 60_000);
  pool.park("t1", fake("a"), "s", undefined, 1000);
  pool.park("t2", fake("b"), "s", undefined, 1000);
  const all = pool.clear();
  assert.deepEqual(all.map((h) => h.id).sort(), ["a", "b"]);
  assert.equal(pool.size(), 0);
});

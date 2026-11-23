/**
 * 暖宿主池内核集成（P1-#12）：空闲切群停泊不杀、切回精确复用不重建、
 * 显式 reset/dispose 清池停进程、在跑宿主不入停泊。
 * 用假宿主注入（不 spawn 真 Pi）；NODE_TEST_CONTEXT=test 下 piReady=false，
 * 但 ensureHost 本身不检查 piReady——池命中路径完全离线可测。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const { Kernel } = await import("../dist/main/kernel.js");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-hostpool-"));
function seed(root) {
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({
    model: { provider: "t", baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
  }), "utf-8");
}
function fakeHost(dir, stopped, running = false) {
  return {
    isRunning: () => running,
    isBusy: () => false,
    sessionId: undefined,
    sessionDir: dir,
    start: async () => {},
    stop: async () => { stopped.push(dir); },
    prompt: async () => ({}),
    steer: async () => ({}),
    abort: async () => ({}),
    stats: async () => null,
    updateSystemPrompt: () => {},
    request: async () => ({}),
    getStderr: () => "",
  };
}

test("空闲切群：暖进程停泊不杀；切回池命中原样复用（不重建）", async () => {
  const root = tmp(); seed(root);
  const k = new Kernel(root);
  const stopped = [];
  try {
    await k.init();
    const a = k.currentThreadId;
    const b = k.threads.create("B群").id;
    const dirA = path.resolve(k.threads.piDir(a));
    const fake = fakeHost(dirA, stopped);
    k.host = fake; k.hostStamp = "stampA"; k.hostThreadId = a;
    k.handle("thread.switch", { id: b });
    assert.equal(k.host, null, "切走后当前槽空");
    assert.equal(k.hostPool.has(a), true, "暖进程停泊在池");
    assert.deepEqual(stopped, [], "停泊不杀进程");
    // 切回 A：用真实指纹构造池条目，ensureHost 应原样复用假宿主（不 spawn）
    k.handle("thread.switch", { id: a });
    const cfg = k.activeModelConfig();
    const stamp = k.hostStampFor(cfg);
    k.hostPool.park(a, fake, stamp, dirA);
    const h = await k.ensureHost();
    assert.equal(h, fake, "池命中：原样复用暖进程");
    assert.equal(k.host, fake);
    assert.equal(k.hostThreadId, a);
    assert.equal(k.hostPool.has(a), false, "取走出池");
    assert.deepEqual(stopped, [], "复用全程不杀进程");
  } finally {
    await k.dispose();
  }
});

test("在跑宿主不入停泊：保持当前 host 让轮次跑完", async () => {
  const root = tmp(); seed(root);
  const k = new Kernel(root);
  const stopped = [];
  try {
    await k.init();
    const a = k.currentThreadId;
    const b = k.threads.create("B群").id;
    const fake = fakeHost(path.resolve(k.threads.piDir(a)), stopped, true);
    k.host = fake; k.hostStamp = "stampA"; k.hostThreadId = a;
    k.handle("thread.switch", { id: b });
    // 并发收口：在跑宿主保留在**原群**（hostByThread[a]），当前群（B）槽空；不 stop 不截断
    assert.equal(k.hostByThread.get(a), fake, "在跑宿主保留在原群");
    assert.equal(k.host, null, "当前群（B）槽空");
    assert.equal(k.hostStampByThread.has(a), false, "原群指纹失效兜底");
    assert.equal(k.hostPool.has(a), false);
    assert.deepEqual(stopped, []);
  } finally {
    await k.dispose();
  }
});

test("显式 reset 与 dispose：清池并停掉暖进程", async () => {
  const root = tmp(); seed(root);
  const k = new Kernel(root);
  const stopped = [];
  try {
    await k.init();
    const a = k.currentThreadId;
    const fake = fakeHost(path.resolve(k.threads.piDir(a)), stopped);
    k.hostPool.park(a, fake, "s", undefined);
    await k.resetAgentHost();
    assert.equal(k.hostPool.size(), 0, "reset 清池");
    assert.equal(stopped.length, 1, "暖进程被停");
    const fake2 = fakeHost("dir2", stopped);
    k.hostPool.park(a, fake2, "s", undefined);
    await k.dispose();
    assert.equal(stopped.length, 2, "dispose 也停池里暖进程");
  } finally {
    await k.dispose().catch(() => {});
  }
});

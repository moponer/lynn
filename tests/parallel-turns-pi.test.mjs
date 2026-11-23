/**
 * 跨群并行回合 · 真 Pi 宿主路径（2026-11-23）：LYNN_PI_RPC=1 起真 Pi 子进程。
 * 验证 hostByThread 按群宿主 + ALS 在真 RPC 路径下跨群并发不串群。
 * mock 模型按消息标记区分快慢；捕获 activeTurns 并发峰值 + 两群内容归属。
 * 重测试：真 Pi 冷启动慢，超时给足。未装 Pi 运行时则 skip。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";

process.env.LYNN_PI_RPC = "1";
const { Kernel } = await import("../dist/main/kernel.js");

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const piEntry = path.join(repo, "node_modules/@earendil-works/pi-coding-agent/dist/bundle/rpc-entry.js");
const piExt = path.join(repo, "agent/extensions/lynn-bridge.mjs");
const piAvailable = fs.existsSync(piEntry) && fs.existsSync(piExt);

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-piconc-"));
function seed(root, baseUrl) {
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({
    model: { provider: "t", baseUrl, model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
    prefs: { autoStart: false, heartbeat: false, supervisor: false },
  }), "utf-8");
}
const sse = (res, o) => res.write("data: " + JSON.stringify(o) + "\n\n");
async function mockModel(slowMs) {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let marker = "FAST";
      try {
        const msgs = JSON.parse(body).messages ?? [];
        const lastUser = [...msgs].reverse().find((m) => m.role === "user");
        const text = String(lastUser?.content ?? "");
        if (text.includes("FAST_B")) marker = "FAST_B";
        else if (text.includes("SLOW_A")) marker = "SLOW_A";
      } catch {}
      const send = () => {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        sse(res, { choices: [{ delta: { role: "assistant" } }] });
        sse(res, { choices: [{ delta: { content: "回复:" + marker } }] });
        sse(res, { choices: [{ delta: {}, finish_reason: "stop" }] });
        sse(res, { choices: [], usage: { prompt_tokens: 5, completion_tokens: 3 } });
        res.write("data: [DONE]\n\n");
        res.end();
      };
      if (marker === "SLOW_A") setTimeout(send, slowMs);
      else send();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { baseUrl: "http://127.0.0.1:" + server.address().port + "/v1", close: () => new Promise((r) => server.close(() => r())) };
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const feedTexts = (k, tid) => {
  const feed = tid === k.currentThreadId ? k.feed : k.threads.loadState(tid).feed;
  return feed.map((c) => c.text ?? "").join("|");
};

(piAvailable ? test : test.skip)("真 Pi 跨群并发：两群各起 Pi 宿主，内容不串", { timeout: 120000 }, async () => {
  const root = tmp();
  const srv = await mockModel(15000);
  seed(root, srv.baseUrl);
  const k = new Kernel(root);
  let maxConcurrent = 0;
  try {
    await k.init();
    assert.equal(k.piReady, true, "Pi 应就绪（LYNN_PI_RPC=1）");
    const a = k.currentThreadId;
    const b = k.threads.create("B群").id;
    // A 群慢轮
    k.handle("thread.switch", { id: a });
    k.handle("feed.send", { text: "SLOW_A 慢慢想" });
    // 等 A 轮真活跃（Pi 宿主起来 + 请求在途），再发 B——保证重叠窗口确定
    let t0 = Date.now();
    while (!k.activeTurns.has(a) && Date.now() - t0 < 30000) await delay(100);
    assert.ok(k.activeTurns.has(a), "A 轮应已活跃");
    // B 群快轮（应另起 Pi 宿主，不等 A；SLOW_A 15s 保证 A 仍在跑）
    k.handle("thread.switch", { id: b });
    k.handle("feed.send", { text: "FAST_B 快答" });
    // 捕获并发峰值 + 等两群都完成
    t0 = Date.now();
    while (Date.now() - t0 < 60000) {
      maxConcurrent = Math.max(maxConcurrent, k.activeTurns.size);
      const aDone = feedTexts(k, a).includes("SLOW_A");
      const bDone = feedTexts(k, b).includes("FAST_B");
      if (aDone && bDone && k.activeTurns.size === 0) break;
      await delay(100);
    }
    const aFeed = feedTexts(k, a);
    const bFeed = feedTexts(k, b);
    assert.match(aFeed, /SLOW_A/, "A 群有自己的回复: " + aFeed);
    assert.match(bFeed, /FAST_B/, "B 群有自己的回复: " + bFeed);
    assert.doesNotMatch(aFeed, /FAST_B/, "A 群不串 B: " + aFeed);
    assert.doesNotMatch(bFeed, /SLOW_A/, "B 群不串 A: " + bFeed);
    assert.ok(maxConcurrent >= 2, "应捕获到两群并发（activeTurns 峰值≥2），实际 " + maxConcurrent);
  } finally {
    await k.dispose();
    await srv.close();
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch {}
  }
});

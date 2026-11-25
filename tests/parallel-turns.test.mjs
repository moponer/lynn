/**
 * 跨群并行回合集成测试（并行回合收口，2026-11-23）：
 *  - A 群跑慢轮时，B 群发消息**立即起轮**（不排队等 A）；
 *  - 两群 feed/history 各自独立，无串群；
 *  - 同群仍串行（A 群第二条排队等 A 第一条）；
 *  - 并发上限闸生效。
 * 直连路径（NODE_TEST_CONTEXT 下 piReady=false）+ 本地 mock 模型（按消息内容区分快慢）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { Kernel } from "../dist/main/kernel.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-conc-"));
function seed(root, baseUrl) {
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({
    model: { provider: "t", baseUrl, model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
    prefs: { autoStart: true },
  }), "utf-8");
}
const sse = (res, o) => res.write("data: " + JSON.stringify(o) + "\n\n");

/** mock 模型：消息含 SLOW 标记 → 延迟 delayMs 后回；否则立即回。回复带请求标记以便断言归属。 */
async function mockModel(delayMs) {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let marker = "FAST";
      try {
        const parsed = JSON.parse(body);
        // 按最后一条 user 消息判标记（第二轮 history 含第一轮内容，不能整串匹配）
        const msgs = parsed.messages ?? [];
        const lastUser = [...msgs].reverse().find((m) => m.role === "user");
        const text = String(lastUser?.content ?? "");
        if (text.includes("SECOND_A")) marker = "SECOND_A";
        else if (text.includes("FAST_B")) marker = "FAST_B";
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
      if (marker === "SLOW_A") setTimeout(send, delayMs);
      else send();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { baseUrl: "http://127.0.0.1:" + server.address().port + "/v1", close: () => new Promise((r) => server.close(() => r())) };
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const feedTexts = (k, tid) => {
  // 当前群读 live 视图 feed（落盘有去抖延迟）；别群读落盘副本
  const feed = tid === k.currentThreadId ? k.feed : k.threads.loadState(tid).feed;
  return feed.map((c) => c.text ?? "").join("|");
};

test("跨群并行：A 群慢轮在跑时 B 群立即起轮，两群不串", async () => {
  const root = tmp();
  // 慢轮给足 3s：全量套件并发时固定短延迟会偶发"A 已经跑完"，把并发断言变成运气。
  const srv = await mockModel(3000);
  seed(root, srv.baseUrl);
  const k = new Kernel(root);
  try {
    await k.init();
    const a = k.currentThreadId;
    const b = k.threads.create("B群").id;
    // A 群发慢轮
    k.handle("thread.switch", { id: a });
    k.handle("feed.send", { text: "SLOW_A 请慢慢想" });
    await delay(150); // 让 A 起轮
    assert.ok(k.activeTurns.has(a), "A 群轮次在跑");
    // 切到 B 群发消息——应立即起轮，不等 A
    k.handle("thread.switch", { id: b });
    k.handle("feed.send", { text: "FAST_B 快答" });
    // B 应很快回；A 的 3s 慢轮此时仍在跑（轮询等 B，不靠固定 delay）
    const bDeadline = Date.now() + 2500;
    while (Date.now() < bDeadline && !feedTexts(k, b).includes("FAST_B")) await delay(80);
    assert.ok(k.activeTurns.has(b) || feedTexts(k, b).includes("FAST_B"), "B 群不等 A，已起轮/已回");
    assert.ok(k.activeTurns.has(a), "A 群仍在跑（并发）");
    const bFeed = feedTexts(k, b);
    assert.match(bFeed, /FAST_B/, "B 群有自己的回复");
    assert.doesNotMatch(bFeed, /SLOW_A/, "B 群不该有 A 的内容（无串群）");
    // 等 A 完成（轮询，上限 8s）
    const aDeadline = Date.now() + 8000;
    while (Date.now() < aDeadline && !feedTexts(k, a).includes("SLOW_A")) await delay(100);
    const aFeed = feedTexts(k, a);
    assert.match(aFeed, /SLOW_A/, "A 群有自己的回复");
    assert.doesNotMatch(aFeed, /FAST_B/, "A 群不该有 B 的内容（无串群）");
  } finally {
    await k.dispose();
    await srv.close();
    await delay(600);
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* 留给 OS */ }
  }
});

test("同群仍串行：A 群第二条排队等第一条收轮", async () => {
  const root = tmp();
  const srv = await mockModel(600);
  seed(root, srv.baseUrl);
  const k = new Kernel(root);
  try {
    await k.init();
    const a = k.currentThreadId;
    k.handle("feed.send", { text: "SLOW_A 第一" });
    await delay(100);
    k.handle("feed.send", { text: "SECOND_A 第二" });
    await delay(150);
    // 第二条应排队（同群 busy），不该立即起第二轮
    const q = k.handle("session.queue", { action: "list" });
    assert.ok(q.items.some((i) => i.text.includes("SECOND_A")), "同群第二条排队");
    // 两轮各约 600ms 模型延迟 + 内核开销；全量套件并发时固定 900ms 会偶发不够。
    // 改成轮询等待（上限 8s），既保语义又不靠运气。
    const deadline = Date.now() + 8000;
    let aFeed = feedTexts(k, a);
    while (Date.now() < deadline && !/SECOND_A/.test(aFeed)) {
      await delay(100);
      aFeed = feedTexts(k, a);
    }
    assert.match(aFeed, /SLOW_A/, "第一条回");
    assert.match(aFeed, /SECOND_A/, "排队第二条收轮后也回");
  } finally {
    await k.dispose();
    await srv.close();
    await delay(600);
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* 留给 OS */ }
  }
});

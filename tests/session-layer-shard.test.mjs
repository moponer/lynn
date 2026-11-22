/**
 * 冷/温层按群分片（2026-11-22 架构审查 P0-#2）。
 *
 * 事故背景：timeline.jsonl 与 context.json 此前是全局的（session/ 下），
 * session.new 直接 rmSync 全局冷层 + clear 全局温层——开一个新群等于抹掉所有群的原文档案，
 * 与「原文一字不动、永不丢」的承诺直接矛盾；温层摘要还会跨群混灌。
 * 这组测试钉住：一群一份、session.new 只影响自己、旧全局档案升级时归给初始群（移动不丢）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { Kernel } = await import("../dist/main/kernel.js");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-shard-"));

function seed(root) {
  fs.writeFileSync(
    path.join(root, "settings.json"),
    JSON.stringify({
      model: { provider: "t", baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
    }),
    "utf-8",
  );
}

const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf-8") : "");

test("冷层落本群目录，不再写全局；session.new 后旧群原文仍在（核心回归）", async () => {
  const root = tmp();
  seed(root);
  const k = new Kernel(root);
  try {
    await k.init();
    const a = k.currentThreadId;
    assert.ok(a, "启动要有初始群");
    k.persist("user", "A群原文");
    k.persist("assistant", "A群回复");
    const aTimeline = path.join(root, "threads", a, "timeline.jsonl");
    assert.match(read(aTimeline), /A群原文/, "冷层要落 threads/<id>/timeline.jsonl");
    assert.equal(fs.existsSync(path.join(root, "session", "timeline.jsonl")), false, "不该再写全局冷层");

    const r = await k.handle("session.new", {});
    const b = r.threadId;
    assert.ok(b && b !== a);
    // 核心：旧群档案必须还在（修复前这里被 rmSync 抹掉）
    assert.match(read(aTimeline), /A群原文/, "session.new 绝不能删别群的冷层原文");
    assert.match(read(aTimeline), /A群回复/);

    k.persist("user", "B群原文");
    const bTimeline = path.join(root, "threads", b, "timeline.jsonl");
    assert.match(read(bTimeline), /B群原文/);
    assert.doesNotMatch(read(aTimeline), /B群原文/, "别群原文不该串进 A 群");
    assert.doesNotMatch(read(bTimeline), /A群原文/, "A 群原文不该串进 B 群");
  } finally {
    await k.dispose();
  }
});

test("温层按群分片：切回旧群读到的是旧群自己的摘要上下文", async () => {
  const root = tmp();
  seed(root);
  const k = new Kernel(root);
  try {
    await k.init();
    const a = k.currentThreadId;
    k.persist("user", "A群温层内容");
    const r = await k.handle("session.new", {});
    const b = r.threadId;
    k.persist("user", "B群温层内容");
    assert.match(read(path.join(root, "threads", a, "context.json")), /A群温层内容/);
    assert.match(read(path.join(root, "threads", b, "context.json")), /B群温层内容/);
    assert.doesNotMatch(read(path.join(root, "threads", b, "context.json")), /A群温层内容/);

    await k.handle("thread.switch", { id: a });
    const warm = k.contextStore.read();
    assert.ok(warm.recent.some((t) => t.content.includes("A群温层内容")), "切回 A 群温层要指向 A 群");
    assert.ok(!warm.recent.some((t) => t.content.includes("B群温层内容")), "别群温层不该混灌");
  } finally {
    await k.dispose();
  }
});

test("升级迁移：旧全局冷/温层归给初始群（移动而非删除），全局文件不再残留", async () => {
  const root = tmp();
  seed(root);
  fs.mkdirSync(path.join(root, "session"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "session", "timeline.jsonl"),
    JSON.stringify({ role: "user", content: "旧全局原文", at: new Date().toISOString() }) + "\n",
    "utf-8",
  );
  fs.writeFileSync(
    path.join(root, "session", "context.json"),
    JSON.stringify({ summary: "旧摘要", summarizedTurns: 3, recent: [{ role: "user", content: "旧温层", at: new Date().toISOString() }], updatedAt: new Date().toISOString() }),
    "utf-8",
  );
  const k = new Kernel(root);
  try {
    await k.init();
    const a = k.currentThreadId;
    assert.match(read(path.join(root, "threads", a, "timeline.jsonl")), /旧全局原文/, "旧冷层要迁进初始群");
    assert.match(read(path.join(root, "threads", a, "context.json")), /旧摘要/, "旧温层要迁进初始群");
    assert.equal(fs.existsSync(path.join(root, "session", "timeline.jsonl")), false, "全局冷层迁走后不残留");
    assert.equal(fs.existsSync(path.join(root, "session", "context.json")), false, "全局温层迁走后不残留");
  } finally {
    await k.dispose();
  }
});

// M1-14：多会话线程 —— ThreadStore 单元 + Kernel 级切换/持久化/重启恢复
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ThreadStore } from "../dist/main/threads.js";
import { Kernel } from "../dist/main/kernel.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-threads-"));
const card = (text) => ({ kind: "text", text, at: new Date().toISOString() });

test("ThreadStore：建/列/改名/删，状态按线程隔离", () => {
  const root = tmp();
  const s = new ThreadStore(root);
  const a = s.create("甲");
  const b = s.create("乙");
  assert.deepEqual(s.list().map((t) => t.id), [b.id, a.id], "新的排前");

  s.saveState(a.id, { feed: [card("hi")], history: [{ role: "user", content: "hi" }] });
  assert.equal(s.loadState(a.id).feed.length, 1);
  assert.equal(s.loadState(b.id).feed.length, 0, "两线程互不串");

  s.rename(a.id, "甲改名");
  assert.equal(s.get(a.id).title, "甲改名");
  assert.throws(() => s.rename("不存在", "x"), /不存在/);

  s.remove(b.id);
  assert.equal(s.get(b.id), null);
  assert.ok(!fs.existsSync(path.join(root, "threads", `${b.id}.json`)), "状态文件一并删");
  assert.ok(!fs.existsSync(s.piDir(b.id)), "Pi 会话目录一并删");
});

test("ThreadStore：search 命中卡片文本与 history，空关键词返回空", () => {
  const root = tmp();
  const s = new ThreadStore(root);
  const a = s.create("检索");
  s.saveState(a.id, {
    feed: [card("关于季度报表的讨论")],
    history: [{ role: "assistant", content: "季度报表已生成" }],
  });
  const hits = s.search("季度报表");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, a.id);
  assert.ok(hits[0].hits.length >= 1);
  assert.deepEqual(s.search(""), []);
  assert.deepEqual(s.search("不存在的词"), []);
});

test("ThreadStore：autoTitle 只改首条消息时的『新群』", () => {
  const root = tmp();
  const s = new ThreadStore(root);
  const a = s.create();
  assert.equal(a.title, "新群");
  s.autoTitle(a.id, "帮我写一个导出脚本");
  assert.equal(s.get(a.id).title, "帮我写一个导出脚本");
  s.autoTitle(a.id, "第二条不该覆盖标题");
  assert.equal(s.get(a.id).title, "帮我写一个导出脚本");
});

test("Kernel：双线程切换互不串；重启后恢复最后线程", async () => {
  const root = tmp();
  // 先落一个带内容的线程 A，再起 Kernel（ctor 会 loadState 装载）
  const store = new ThreadStore(root);
  const a = store.create("线程A");
  store.saveState(a.id, { feed: [card("线程A的标记")], history: [{ role: "user", content: "线程A的消息" }] });

  let kernel = new Kernel(root);
  try {
    await kernel.init();
    const first = kernel.handle("session.snapshot").thread.id;
    assert.equal(first, a.id, "恢复最近活跃线程");
    assert.ok(kernel.handle("session.snapshot").feed.some((c) => (c.text ?? "").includes("线程A的标记")), "启动时装载 A 的卡");

    kernel.handle("thread.new", { title: "线程B" });
    const second = kernel.handle("session.snapshot").thread.id;
    assert.notEqual(second, first);
    assert.equal(kernel.handle("session.snapshot").thread.title, "线程B");
    assert.ok(!kernel.handle("session.snapshot").feed.some((c) => (c.text ?? "").includes("线程A的标记")), "切走后不看到 A 的卡");

    kernel.handle("thread.switch", { id: first });
    assert.equal(kernel.handle("session.snapshot").thread.id, first);
    assert.ok(kernel.handle("session.snapshot").feed.some((c) => (c.text ?? "").includes("线程A的标记")), "切回 A 能看到 A 的卡");

    kernel.handle("thread.rename", { id: second, title: "线程B改名" });
    assert.ok(kernel.handle("session.snapshot").threads.find((t) => t.id === second).title === "线程B改名");

    // 删除当前线程 → 自动落到新线程
    kernel.handle("thread.remove", { id: first });
    const snap = kernel.handle("session.snapshot");
    assert.notEqual(snap.thread.id, first);
    assert.equal(snap.threads.find((t) => t.id === first), undefined);

    // 盘上 A 的状态文件应已清理
    assert.ok(!fs.existsSync(path.join(root, "threads", `${first}.json`)), "删除线程会清状态文件");
  } finally {
    await kernel.dispose();
  }

  // 重启恢复：列表与最后线程的对话内容都还在
  kernel = new Kernel(root);
  try {
    await kernel.init();
    const snap = kernel.handle("session.snapshot");
    assert.ok(snap.threads.length >= 1, "重启后线程列表还在");
    assert.ok(snap.threads.find((t) => t.title === "线程B改名"), "改名结果持久化");
    assert.equal(snap.thread.id, snap.threads[0].id, "恢复的是最近活跃线程");
  } finally {
    await kernel.dispose();
  }
});

test("Kernel：thread.search 返回命中会话", async () => {
  const root = tmp();
  // 先落一个带内容的线程，再起 Kernel
  const store = new ThreadStore(root);
  const a = store.create("检索");
  store.saveState(a.id, { feed: [card("独一无二的暗号xyzzy")], history: [] });

  const kernel = new Kernel(root);
  try {
    await kernel.init();
    kernel.handle("thread.new", { title: "另一个" });
    const r = kernel.handle("thread.search", { q: "xyzzy" });
    assert.ok(r.results.some((h) => h.id === a.id), "能搜回上一个线程");
    assert.equal(kernel.handle("thread.search", { q: "" }).results.length, 0);
  } finally {
    await kernel.dispose();
  }
});

// ============================================================================
// 原子写 + bak 恢复（架构审查 P0-#1，2026-11-22）
// 事故场景：断电写半截 JSON → 旧 loadState 静默清零整群对话。
// 这里覆盖：正常往返 / bak 救回 / 双坏归零 / bak 是上一版 / index 原子写 /
// remove 清残留 / 不传 opts 兼容 / 从未落盘不通知 / 坏旧文件不冲掉好 bak。
// 每个用例独立临时目录，收尾清理。
// ============================================================================
const cleanup = (root) => fs.rmSync(root, { recursive: true, force: true });

test("原子写 a：正常写读往返，不触发恢复通知，不留 tmp", () => {
  const root = tmp();
  try {
    const events = [];
    const s = new ThreadStore(root, { onRecover: (info) => events.push(info) });
    const a = s.create("往返");
    const state = {
      feed: [card("第一条"), card("第二条")],
      history: [{ role: "user", content: "你好" }],
      usage: { sessionIn: 10, sessionOut: 20, tokensUsed: 30 },
    };
    s.saveState(a.id, state);
    const got = s.loadState(a.id);
    assert.deepEqual(got.feed.map((c) => c.text), ["第一条", "第二条"]);
    assert.deepEqual(got.history, state.history);
    assert.deepEqual(got.usage, state.usage);
    assert.deepEqual(events, [], "完好读写不该有恢复通知");
    assert.ok(!fs.existsSync(s.stateFile(a.id) + ".tmp"), "rename 后不留 tmp");
  } finally {
    cleanup(root);
  }
});

test("原子写 b：主文件写半截 → 从 bak 救回，onRecover(recovered:true)", () => {
  const root = tmp();
  try {
    const events = [];
    const s = new ThreadStore(root, { onRecover: (info) => events.push(info) });
    const a = s.create("断电群");
    s.saveState(a.id, { feed: [card("完好版本")], history: [{ role: "user", content: "旧消息" }] });
    // 再存一次让 bak 存在（bak = 上一版完好内容）
    s.saveState(a.id, { feed: [card("完好版本"), card("第二条")], history: [] });
    // 模拟断电/崩溃：主文件被写成半截 JSON
    fs.writeFileSync(s.stateFile(a.id), '{"feed":[{"kind":"text","text":"写一半', "utf-8");
    const got = s.loadState(a.id);
    assert.deepEqual(got.feed.map((c) => c.text), ["完好版本"], "救回的是 bak 里的上一版");
    assert.deepEqual(got.history, [{ role: "user", content: "旧消息" }]);
    assert.deepEqual(events, [{ id: a.id, recovered: true }]);
  } finally {
    cleanup(root);
  }
});

test("原子写 c：主+bak 都坏 → 归零，onRecover(recovered:false)", () => {
  const root = tmp();
  try {
    const events = [];
    const s = new ThreadStore(root, { onRecover: (info) => events.push(info) });
    const a = s.create("双坏群");
    s.saveState(a.id, { feed: [card("曾经存在")], history: [] });
    s.saveState(a.id, { feed: [card("曾经存在"), card("第二条")], history: [] });
    fs.writeFileSync(s.stateFile(a.id), "{半截", "utf-8");
    fs.writeFileSync(s.stateFile(a.id) + ".bak", "{也半截", "utf-8");
    const got = s.loadState(a.id);
    assert.deepEqual(got, { feed: [], history: [] }, "两者都坏才归零");
    assert.deepEqual(events, [{ id: a.id, recovered: false }]);
  } finally {
    cleanup(root);
  }
});

test("原子写 d：连续两次 saveState 后，bak 是上一版内容", () => {
  const root = tmp();
  try {
    const s = new ThreadStore(root);
    const a = s.create("版本群");
    const v1 = { feed: [card("v1")], history: [{ role: "user", content: "第一版" }] };
    const v2 = { feed: [card("v1"), card("v2")], history: [{ role: "user", content: "第二版" }] };
    s.saveState(a.id, v1);
    s.saveState(a.id, v2);
    const file = s.stateFile(a.id);
    const bakRaw = JSON.parse(fs.readFileSync(file + ".bak", "utf-8"));
    assert.deepEqual(bakRaw.feed.map((c) => c.text), ["v1"], "bak 保存上一版");
    assert.deepEqual(bakRaw.history, v1.history);
    const mainRaw = JSON.parse(fs.readFileSync(file, "utf-8"));
    assert.deepEqual(mainRaw.feed.map((c) => c.text), ["v1", "v2"], "主文件是最新版");
  } finally {
    cleanup(root);
  }
});

test("原子写 e：index tmp+rename 往返，重启实例可读，不留 tmp", () => {
  const root = tmp();
  try {
    const s = new ThreadStore(root);
    const a = s.create("索引群");
    s.rename(a.id, "改名后");
    s.setPinned(a.id, true);
    const indexFile = path.join(root, "threads", "index.json");
    const idx = JSON.parse(fs.readFileSync(indexFile, "utf-8"));
    const meta = idx.threads.find((t) => t.id === a.id);
    assert.ok(meta, "索引里有这个群");
    assert.equal(meta.title, "改名后");
    assert.equal(meta.pinned, true);
    assert.ok(!fs.existsSync(indexFile + ".tmp"), "index 不留 tmp");
    // 模拟重启：新实例读同一份索引
    const s2 = new ThreadStore(root);
    assert.equal(s2.get(a.id).title, "改名后");
    assert.equal(s2.list().length, 1);
  } finally {
    cleanup(root);
  }
});

test("原子写：remove 连带清理 .bak/.tmp 残留", () => {
  const root = tmp();
  try {
    const s = new ThreadStore(root);
    const a = s.create("待删群");
    s.saveState(a.id, { feed: [card("v1")], history: [] });
    s.saveState(a.id, { feed: [card("v2")], history: [] }); // 产生 bak
    const file = s.stateFile(a.id);
    assert.ok(fs.existsSync(file + ".bak"), "删前 bak 存在");
    fs.writeFileSync(file + ".tmp", "崩溃残留", "utf-8"); // 模拟上次崩溃留下的 tmp
    s.remove(a.id);
    assert.ok(!fs.existsSync(file), "主文件删");
    assert.ok(!fs.existsSync(file + ".bak"), "bak 连带删");
    assert.ok(!fs.existsSync(file + ".tmp"), "tmp 连带删");
  } finally {
    cleanup(root);
  }
});

test("原子写：不传 opts 行为兼容——损坏照样从 bak 救回，不抛错", () => {
  const root = tmp();
  try {
    const s = new ThreadStore(root); // 旧调用姿势：单参
    const a = s.create("兼容群");
    s.saveState(a.id, { feed: [card("旧版完好")], history: [] });
    s.saveState(a.id, { feed: [card("旧版完好"), card("新版")], history: [] });
    fs.writeFileSync(s.stateFile(a.id), "{坏", "utf-8");
    const got = s.loadState(a.id);
    assert.deepEqual(got.feed.map((c) => c.text), ["旧版完好"]);
  } finally {
    cleanup(root);
  }
});

test("原子写：从未落盘的线程返回空且不通知（不是事故）", () => {
  const root = tmp();
  try {
    const events = [];
    const s = new ThreadStore(root, { onRecover: (info) => events.push(info) });
    const got = s.loadState("th-从未存在");
    assert.deepEqual(got, { feed: [], history: [] });
    assert.deepEqual(events, [], "文件不存在 ≠ 损坏，不该通知");
  } finally {
    cleanup(root);
  }
});

test("原子写：旧主文件已损坏时，saveState 不拿坏内容冲掉好 bak", () => {
  const root = tmp();
  try {
    const s = new ThreadStore(root);
    const a = s.create("保 bak 群");
    s.saveState(a.id, { feed: [card("v1")], history: [] });
    s.saveState(a.id, { feed: [card("v1"), card("v2")], history: [] }); // bak = v1
    fs.writeFileSync(s.stateFile(a.id), "{外部损坏", "utf-8");
    s.saveState(a.id, { feed: [card("v3")], history: [] });
    const bakRaw = JSON.parse(fs.readFileSync(s.stateFile(a.id) + ".bak", "utf-8"));
    assert.deepEqual(bakRaw.feed.map((c) => c.text), ["v1"], "bak 仍是完好旧版，没被坏内容覆盖");
    const got = s.loadState(a.id);
    assert.deepEqual(got.feed.map((c) => c.text), ["v3"], "主文件已是新写入的完好版");
  } finally {
    cleanup(root);
  }
});

test("原子写：onRecover 回调自身抛错不影响读盘", () => {
  const root = tmp();
  try {
    const s = new ThreadStore(root, {
      onRecover: () => {
        throw new Error("回调炸了");
      },
    });
    const a = s.create("回调炸群");
    s.saveState(a.id, { feed: [card("bak 完好")], history: [] });
    s.saveState(a.id, { feed: [card("bak 完好"), card("第二条")], history: [] });
    fs.writeFileSync(s.stateFile(a.id), "{坏", "utf-8");
    const got = s.loadState(a.id); // 不该因回调抛错而失败
    assert.deepEqual(got.feed.map((c) => c.text), ["bak 完好"]);
  } finally {
    cleanup(root);
  }
});

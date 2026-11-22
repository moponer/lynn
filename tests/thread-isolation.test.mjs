// 串群与排队归属（2026-11-20 回归）。
//
// 用户报的四个现象：
//  1) A 群执行任务时新开 B 群，发消息发不出去 / 消息跑到 A 群；
//  2) 新建的 B 群出现 A 群正在执行的消息；
//  3) 排队只能撤回，不能立即发送 / 编辑；
//  4) 新群默认继承了上一个群的工作区。
//
// 这些都不是"渲染层小问题"：根因在内核是单例，但 currentThreadId / busy / queue
// 只认"当前视图"，在跑轮次（activeTurn）却属于另一个群。测试直接构造这个状态，
// 不依赖真实模型/子进程。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-thread-iso-"));

function seedModel(root) {
  fs.writeFileSync(
    path.join(root, "settings.json"),
    JSON.stringify({
      model: {
        provider: "test",
        baseUrl: "http://127.0.0.1:9/v1",
        model: "test-model",
        apiKey: { encrypted: false, data: "test-key" },
        updatedAt: new Date().toISOString(),
      },
    }),
    "utf-8",
  );
}

async function setup() {
  const root = tmp();
  seedModel(root);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false, heartbeat: false, supervisor: false });
  await kernel.init();
  return { kernel, root };
}

/** 构造"A 群正在跑一轮"的内核状态（不真的起模型） */
function beginTurn(kernel, threadId) {
  kernel.currentThreadId = threadId;
  kernel.busy = true;
  kernel.activeTurn = {
    sessionId: threadId,
    feed: kernel.feed,
    history: kernel.history,
    liveCard: null,
    cardSeq: kernel.cardSeq,
    ephemeralFrom: -1,
  };
  kernel.turn = { phase: "accepted", busy: true, pending: 0, threadId };
}

function endTurn(kernel) {
  kernel.busy = false;
  kernel.activeTurn = null;
  kernel.turn = { phase: "idle", busy: false, pending: 0 };
}

test("新群默认不设工作区；显式选目录后才绑定", async () => {
  const { kernel } = await setup();
  try {
    assert.equal(kernel.handle("session.snapshot").workspace.primary, undefined, "默认会话不该有工作区");
    const first = kernel.handle("session.snapshot").thread.id;
    assert.ok(first);
    const proj = path.join(kernel.dataRoot, "proj-a");
    fs.mkdirSync(proj, { recursive: true });
    kernel.handle("project.setRoot", { root: proj });
    assert.equal(kernel.handle("session.snapshot").workspace.primary, proj);

    const created = kernel.handle("session.new", {});
    assert.ok(created.threadId && created.threadId !== first);
    assert.equal(kernel.handle("session.snapshot").workspace.primary, undefined, "新群不能继承上一个群的目录");
  } finally {
    await kernel.dispose();
  }
});

test("A 群在跑时 B 群的排队留在 B 群，收轮后只发 B 群那条", async () => {
  const { kernel } = await setup();
  try {
    const a = kernel.handle("session.snapshot").thread.id;
    const b = kernel.handle("session.new", {}).threadId;
    // A 群进入执行态
    kernel.handle("thread.switch", { id: a });
    beginTurn(kernel, a);

    const qa = kernel.handle("feed.send", { text: "A 的排队", mode: "queue", threadId: a });
    assert.equal(qa.queued, true);
    assert.equal(kernel.queue.at(-1).threadId, a, "排队必须记住它属于 A");

    // 用户在 A 执行时切到 B：B 的视图应当是空闲，且能看出 A 正在跑
    kernel.handle("thread.switch", { id: b });
    const snapB = kernel.handle("session.snapshot");
    assert.equal(snapB.turn.busy, false, "B 群不能借用 A 群的 busy");
    assert.equal(snapB.busyElsewhere?.id, a, "要如实告诉界面是 A 群在跑");
    assert.deepEqual(snapB.queue, [], "B 群看不到 A 群的排队");

    const qb = kernel.handle("feed.send", { text: "B 的排队", mode: "queue", threadId: b });
    assert.equal(qb.queued, true);
    assert.equal(qb.deferred, true, "别群在跑时要说明这条排在 B 群");
    const snapB2 = kernel.handle("session.snapshot");
    assert.equal(snapB2.queue.length, 1);
    assert.equal(snapB2.queue[0].text, "B 的排队");

    // 换成记录器：只验证"轮到 B 时发的是 B 的排队"
    const submitted = [];
    kernel.submitTurn = (text) => submitted.push(String(text));
    endTurn(kernel);
    kernel.currentThreadId = b;
    kernel.drainQueue();
    assert.deepEqual(submitted, ["B 的排队"]);
    assert.equal(kernel.queue.length, 1, "A 群的排队不能被 B 群的收轮吃掉");
    assert.equal(kernel.queue[0].text, "A 的排队");
    assert.equal(kernel.queue[0].threadId, a);
  } finally {
    await kernel.dispose();
  }
});

test("卡片事件带群 id：在 B 群视图里写卡不会混进 A 群正在跑的轮次", async () => {
  const { kernel } = await setup();
  try {
    const a = kernel.handle("session.snapshot").thread.id;
    const b = kernel.handle("session.new", {}).threadId;
    kernel.handle("thread.switch", { id: a });
    beginTurn(kernel, a);

    const events = [];
    const off = kernel.onEvent((ev) => events.push(ev));
    // 轮次内部的卡 → 属于 A，哪怕当前视图已经被切到 B
    kernel.handle("thread.switch", { id: b });
    kernel.card({ kind: "system", text: "A 群执行中的卡" });
    // 用户动作的卡 → 属于 B 的视图
    kernel.cardView({ kind: "system", text: "B 群自己的卡" });
    off();

    const cardEvents = events.filter((e) => e.type === "card");
    const forA = cardEvents.filter((e) => e.threadId === a);
    const forB = cardEvents.filter((e) => e.threadId === b);
    assert.equal(forA.length, 1);
    assert.equal(forB.length, 1);
    assert.equal(forA[0].card.text, "A 群执行中的卡");
    assert.equal(forB[0].card.text, "B 群自己的卡");
    const bTexts = kernel.feed.map((c) => c.text);
    assert.ok(bTexts.includes("B 群自己的卡"), "B 的 feed 要有 B 自己的卡");
    assert.ok(!bTexts.includes("A 群执行中的卡"), "B 的 feed 不能混进 A 群执行中的卡");

    endTurn(kernel);
  } finally {
    await kernel.dispose();
  }
});

test("切回正在跑的群：视图恢复在跑轮次，不拿落盘旧副本把它变没", async () => {
  const { kernel } = await setup();
  try {
    const a = kernel.handle("session.snapshot").thread.id;
    const b = kernel.handle("session.new", {}).threadId;
    kernel.handle("thread.switch", { id: a });
    beginTurn(kernel, a);
    const live = kernel.card({ kind: "lynn", text: "正在写的正文" });
    kernel.setCurLive(live);
    kernel.card({ kind: "tool", badge: "进度", title: "A · task-1", body: "第 1 步" });

    kernel.handle("thread.switch", { id: b });
    assert.ok(!kernel.feed.some((c) => c.text === "正在写的正文"), "B 视图不应有 A 的卡");
    kernel.handle("thread.switch", { id: a });
    const feed = kernel.handle("session.snapshot").feed;
    assert.ok(feed.some((c) => c.text === "正在写的正文"), "切回来要看见她正在写的那张卡");
    assert.ok(feed.some((c) => c.title === "A · task-1"), "动作卡也不能丢");

    endTurn(kernel);
  } finally {
    await kernel.dispose();
  }
});

test("消息认群：界面送来的 threadId 与内核当前群不一致时按消息里的群发", async () => {
  const { kernel } = await setup();
  try {
    const a = kernel.handle("session.snapshot").thread.id;
    const b = kernel.handle("session.new", {}).threadId;
    kernel.handle("thread.switch", { id: a });
    const submitted = [];
    kernel.submitTurn = (text) => submitted.push(String(text));

    kernel.handle("feed.send", { text: "发给 B", mode: "queue", threadId: b });
    assert.equal(kernel.currentThreadId, b, "发送前必须切到消息所属的群");
    assert.deepEqual(submitted, ["发给 B"]);

    // 不存在的群：如实拒绝，不能退回到当前群发出去
    const bad = kernel.handle("feed.send", { text: "发给幽灵", mode: "queue", threadId: "th-ghost" });
    assert.equal(bad.ok, false);
    assert.equal(submitted.length, 1);
  } finally {
    await kernel.dispose();
  }
});

test("排队支持编辑、删除与立即发送", async () => {
  const { kernel } = await setup();
  try {
    const a = kernel.handle("session.snapshot").thread.id;
    const submitted = [];
    kernel.submitTurn = (text) => submitted.push(String(text));
    kernel.queue = [
      { id: "q-1", threadId: a, text: "原文", at: new Date().toISOString(), mode: "queue" },
      { id: "q-2", threadId: a, text: "第二条", at: new Date().toISOString(), mode: "queue" },
    ];

    const edited = kernel.handle("session.queue", { action: "update", id: "q-1", text: "改过" });
    assert.equal(edited.items[0].text, "改过");

    kernel.handle("session.queue", { action: "remove", id: "q-2" });
    assert.equal(kernel.queue.length, 1);

    // 空闲时立即发送：取出这条并马上提交到本群
    kernel.handle("session.queue", { action: "now", id: "q-1" });
    assert.deepEqual(submitted, ["改过"]);
    assert.equal(kernel.queue.length, 0);
  } finally {
    await kernel.dispose();
  }
});

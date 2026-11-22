/**
 * 同群消息重复 / 对话流乱序（2026-11-22 回归）。
 *
 * 实机症状：群里每条消息「两条两条」地显示，重启界面后又看不到重复；整个对话流是脏的。
 * 根因是卡片 id 重复：
 *  - 内核每轮把 cardSeq 拷进 activeTurn，轮次内用 activeTurn.cardSeq 自增，收尾从不写回
 *    this.cardSeq → 下一轮从旧值重新起算，同一个 feed 里冒出多张同 id 的卡。
 *  - moveCardToEnd 还会改 card.id，身份不稳定。
 *  - 渲染层 key={id}，重复 key → 同一张卡渲染两条；seq 也撞 → 顺序乱。
 *
 * 这里同时钉住纯函数归一化、内核跨轮 id 唯一、老脏盘读入即修。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createJiti } from "jiti";
import { Kernel } from "../dist/main/kernel.js";

const jiti = createJiti(import.meta.url);
const { normalizeFeedCards } = await jiti.import("../src/shared/feed-clean.ts", { default: true });

const mk = (over) => ({ id: "c-1", kind: "system", createdAt: "10:00", ...over });

test("normalizeFeedCards：重复 id 按顺序重发唯一 id/seq，内容一条不丢", () => {
  const feed = [
    mk({ id: "c-1", text: "A" }),
    mk({ id: "c-2", text: "B" }),
    mk({ id: "c-1", text: "C" }), // 撞 id（不同内容）
    mk({ id: "c-2", text: "D" }), // 撞 id
  ];
  const out = normalizeFeedCards(feed);
  const ids = out.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, "id 必须唯一");
  assert.deepEqual(ids, ["c-1", "c-2", "c-3", "c-4"]);
  assert.deepEqual(out.map((c) => c.text), ["A", "B", "C", "D"], "顺序与内容都不许丢");
  assert.deepEqual(out.map((c) => c.seq), [1, 2, 3, 4], "seq 要重排成唯一递增值");
});

test("normalizeFeedCards：完全相同的重复条目直接去掉（同 id + 同内容）", () => {
  const feed = [
    mk({ id: "c-5", kind: "system", text: "收到 1 件交付物" }),
    mk({ id: "c-5", kind: "system", text: "收到 1 件交付物" }),
  ];
  const out = normalizeFeedCards(feed);
  assert.equal(out.length, 1, "同一张卡落盘两次，只留一条");
});

test("normalizeFeedCards：只有 seq 撞车时 id 不动，只重排 seq", () => {
  const feed = [
    mk({ id: "c-7", seq: 2, text: "X" }),
    mk({ id: "c-8", seq: 2, text: "Y" }),
    mk({ id: "c-9", seq: 1, text: "Z" }),
  ];
  const out = normalizeFeedCards(feed);
  assert.deepEqual(out.map((c) => c.id), ["c-7", "c-8", "c-9"], "id 不该被重发");
  assert.deepEqual(out.map((c) => c.seq), [1, 2, 3], "seq 按数组顺序重排");
});

test("normalizeFeedCards：干净的 feed 原样返回（同一引用，便于跳过重渲）", () => {
  const feed = [mk({ id: "c-1", seq: 1 }), mk({ id: "c-2", seq: 2 })];
  assert.equal(normalizeFeedCards(feed), feed);
});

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

test("内核：连续多轮收尾后，同一个 feed 里的卡 id 仍然唯一（不再每轮从头起算）", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-dedupe-"));
  seedModel(root);
  const kernel = new Kernel(root);
  try {
    kernel.handle("config.prefs", { autoStart: false, heartbeat: false, supervisor: false });
    await kernel.init();
    const tid = kernel.handle("session.snapshot").thread.id;
    // 模拟三轮：每轮建 activeTurn（拷贝 cardSeq）→ 落卡 → 收尾清 activeTurn（不写回旧实现）
    for (let t = 1; t <= 3; t += 1) {
      kernel.busy = true;
      kernel.activeTurn = {
        sessionId: tid,
        feed: kernel.feed,
        history: kernel.history,
        liveCard: null,
        cardSeq: kernel.cardSeq,
        ephemeralFrom: -1,
      };
      kernel.card({ kind: "lynn", text: `第 ${t} 轮结论` });
      kernel.card({ kind: "tool", badge: "派单", title: `派单卡 ${t}` });
      kernel.activeTurn = null;
      kernel.busy = false;
    }
    const ids = kernel.feed.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length, `同群卡片 id 必须唯一，实际：${JSON.stringify(ids)}`);
  } finally {
    await kernel.dispose();
  }
});

test("内核：读到已经写脏的老线程文件，启动时自动修成唯一 id", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-dirty-"));
  seedModel(root);
  const first = new Kernel(root);
  await first.init();
  const tid = first.handle("session.snapshot").thread.id;
  await first.dispose();
  // 手工把线程文件写成"重复 id"的脏数据（就是实机里那批文件的形状）
  const file = path.join(root, "threads", `${tid}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify({
      feed: [
        mk({ id: "c-1", text: "第一条" }),
        mk({ id: "c-2", kind: "user", text: "第二条" }),
        mk({ id: "c-1", text: "第三条（撞 id）" }),
        mk({ id: "c-2", kind: "tool", text: "第四条（撞 id）" }),
      ],
      history: [],
    }),
    "utf-8",
  );
  const second = new Kernel(root);
  try {
    await second.init();
    const ids = second.handle("session.snapshot").feed.map((c) => c.id);
    assert.equal(ids.length, 4, "四条内容都还在");
    assert.equal(new Set(ids).size, ids.length, `读入即修：id 必须唯一，实际 ${JSON.stringify(ids)}`);
  } finally {
    await second.dispose();
  }
});

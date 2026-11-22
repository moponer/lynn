// 事件流顺序（P1-E）：前端按 seq 稳定排序，物理位置被搬动不影响展示顺序。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);

const mod = await jiti.import("../src/renderer/desk/feed-window.ts", { default: true });
const { orderBySeq, feedWindow } = mod;

const card = (id, seq, kind = "system") => ({ id, seq, kind, createdAt: "00:00" });

test("orderBySeq：按 seq 升序；seq 相同保持原数组顺序；缺 seq 用索引兜底", () => {
  const cards = [card("a", 3), card("b", 1), card("c", 2)];
  assert.deepEqual(orderBySeq(cards).map((c) => c.id), ["b", "c", "a"]);
  const tie = [card("x", 5), card("y", 5), card("z", 4)];
  assert.deepEqual(orderBySeq(tie).map((c) => c.id), ["z", "x", "y"]);
  const legacy = [{ id: "p", createdAt: "0" }, { id: "q", seq: 0, createdAt: "0" }];
  assert.deepEqual(orderBySeq(legacy).map((c) => c.id), ["p", "q"]);
});

test("feedWindow：物理顺序被搬乱后仍按 seq 展示", () => {
  const cards = [card("u1", 1), card("member", 2), card("conclusion", 5), card("late", 3)];
  const win = feedWindow(cards, { visibleCount: 100 });
  assert.deepEqual(win.recent.map((c) => c.id), ["u1", "member", "late", "conclusion"]);
});

// 群 feed 隔离兜底（2026-11-22）：展示层只画"当前群"的卡，别群卡即使混进快照也不显示。
// 起因：实机"新群又出现旧群消息"，后端磁盘数据干净、事件带正确 threadId，
// 但展示层缺最后一道过滤。这里锁住 deskFromSnapshot 的按群过滤 + 卡自带 threadId。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const { deskFromSnapshot } = await jiti.import("../src/renderer/desk/model.ts", { default: true });

function fakeSnap(feed, curId) {
  return {
    project: "x", subdir: "", workspaceExtras: [], jobs: [], archived: [], members: [],
    teamCount: 1, decisions: [], tokensUsed: 0, running: [], orphans: 0,
    feed, board: { track: [], teams: [], decisions: [] }, turn: { phase: "idle" }, usage: {}, queue: [],
    autoStart: false, thread: { id: curId, title: "新群" }, threads: [],
    prefs: { softBudgetTokens: 0 }, permission: "auto", model: { configured: true, baseUrl: "", model: "" },
    workspace: { project: "x" }, capacity: undefined, budget: undefined, busyElsewhere: undefined,
  };
}
const mkCard = (id, threadId, text) => ({ id, kind: "system", text, createdAt: "00:00", ...(threadId ? { threadId } : {}) });

test("deskFromSnapshot：只保留当前群的卡，别群卡被过滤，无 threadId 老卡保留", () => {
  const snap = fakeSnap([
    mkCard("c-1", "T1", "旧群T1的卡"),
    mkCard("c-2", "T2", "本群T2的卡"),
    mkCard("c-3", undefined, "无归属老卡"),
    mkCard("c-4", "T3", "别的群T3"),
  ], "T2");
  const texts = deskFromSnapshot(snap).feed.map((c) => c.text);
  assert.ok(texts.includes("本群T2的卡"), "本群卡保留");
  assert.ok(texts.includes("无归属老卡"), "无 threadId 老卡保留（向后兼容）");
  assert.ok(!texts.includes("旧群T1的卡"), "别群卡必须过滤");
  assert.ok(!texts.includes("别的群T3"), "别群卡必须过滤");
});

test("deskFromSnapshot：当前群为空时不过滤（避免误删）", () => {
  const snap = fakeSnap([mkCard("c-1", "T1", "卡A")], "");
  assert.equal(deskFromSnapshot(snap).feed.length, 1, "无当前群 id 时原样保留");
});
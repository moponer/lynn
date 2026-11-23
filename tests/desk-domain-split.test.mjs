/**
 * D 分域等价与 memo 稳定性（2026-11-23）：
 *  - deskFeedOf + deskBoardOf + assembleDesk 与 deskFromSnapshot 输出逐字一致；
 *  - 流式正文 delta（改 lynn 卡正文，不动回报卡）→ feedReportSignature 不变（board 域可跳过重建）；
 *  - 回报卡变更 → 签名变（board 域须重建）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const { deskFromSnapshot, deskFeedOf, deskBoardOf, assembleDesk, feedReportSignature } = await jiti.import("../src/renderer/desk/model.ts", { default: true });

const snap = {
  workspace: { project: "p", subdir: "", primary: "/w", extras: [] },
  prefs: { autoStart: true, softBudgetTokens: 0 },
  board: {
    teams: [{ id: "t1", name: "队", status: "active", threadId: "th1", members: [{ name: "林工", role: "dev", status: "working", model: "m", color: "#fff", budgetUsed: 10, budgetTotal: 100, toolWhitelist: ["read_file"], progress: 40 }] }],
    track: [{ id: "j1", teamId: "t1", title: "单", status: "in_progress", member: "林工", at: "2026-11-23T00:00:00Z", threadId: "th1" }],
    decisions: [], tokensUsed: 10,
  },
  feed: [
    { id: "c1", kind: "lynn", text: "正文", createdAt: "00:00", threadId: "th1" },
    { id: "c2", kind: "report", jobId: "j1", report: { conclusion: "完成", evidence: "e", unfinished: "", decision: "accept" }, createdAt: "00:01", threadId: "th1" },
  ],
  turn: { phase: "idle", busy: false, pending: 0 },
  usage: { turnIn: 0, turnOut: 0, sessionIn: 5, sessionOut: 5, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, contextWindow: 128000, contextPercent: null },
  queue: [], running: [], orphans: 0,
  thread: { id: "th1", title: "群" }, threads: [{ id: "th1", title: "群", updatedAt: "2026-11-23T00:00:00Z" }],
};

test("分域组装与 deskFromSnapshot 逐字一致", () => {
  const whole = deskFromSnapshot(snap);
  const fd = deskFeedOf(snap);
  const bd = deskBoardOf(snap, fd.reportIndex);
  const split = assembleDesk(snap, fd, bd);
  assert.deepEqual(split, whole);
});

test("流式正文 delta 不改回报签名（board 域 memo 可跳过）", () => {
  const sig0 = feedReportSignature(deskFeedOf(snap).feed);
  // 模拟流式 delta：lynn 卡正文增长（新 feed 数组，回报卡不变）
  const streamed = { ...snap, feed: snap.feed.map((c) => (c.id === "c1" ? { ...c, text: c.text + "增量" } : c)) };
  const sig1 = feedReportSignature(deskFeedOf(streamed).feed);
  assert.equal(sig1, sig0, "正文 delta 回报签名不变");
});

test("回报卡变更 → 签名变（board 域须重建）", () => {
  const sig0 = feedReportSignature(deskFeedOf(snap).feed);
  const reported = { ...snap, feed: snap.feed.map((c) => (c.id === "c2" ? { ...c, report: { ...c.report, conclusion: "改结论" } } : c)) };
  const sig1 = feedReportSignature(deskFeedOf(reported).feed);
  assert.notEqual(sig1, sig0, "回报变更签名变");
});

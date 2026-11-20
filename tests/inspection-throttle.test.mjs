/**
 * 巡检节流单一事实源（2026-11-20 立项：多巡检路径 + 多节流表收敛）。
 *
 * 证明：六张散表收进 InspectionThrottle 后，窗口/上限/一次性语义逐条与旧行为一致，
 * 且 resetTask 一处清干净（此前漏清就是实机『重做后巡检不再跟进』的根因）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { InspectionThrottle, INSPECTION_WINDOWS } from "../dist/main/inspection.js";

test("窗口常量与原实现一致（回归护栏）", () => {
  assert.equal(INSPECTION_WINDOWS.supervisorGlobalMs, 5 * 60_000);
  assert.equal(INSPECTION_WINDOWS.supervisorPerTaskMs, 10 * 60_000);
  assert.equal(INSPECTION_WINDOWS.supervisorMaxPerTask, 3);
  assert.equal(INSPECTION_WINDOWS.blockedAgeMs, 30 * 60_000);
  assert.equal(INSPECTION_WINDOWS.heartbeatSameFactsMs, 30 * 60_000);
  assert.equal(INSPECTION_WINDOWS.silentMs, 5 * 60_000);
});

test("bumpSupervisorCount：每单跟进次数可累加、互不影响", () => {
  const t = new InspectionThrottle();
  assert.equal(t.bumpSupervisorCount("A"), 1);
  assert.equal(t.bumpSupervisorCount("A"), 2);
  assert.equal(t.supervisorCount.get("A"), 2);
  assert.equal(t.supervisorCount.get("B") ?? 0, 0);
});

test("firstTimeBlocked：首次 true、之后 false", () => {
  const t = new InspectionThrottle();
  assert.equal(t.firstTimeBlocked("A"), true);
  assert.equal(t.firstTimeBlocked("A"), false);
  assert.equal(t.firstTimeBlocked("B"), true);
});

test("resetTask：清该单六表状态，不动别单与批次签名", () => {
  const t = new InspectionThrottle();
  const now = 5_000_000;
  t.bumpSupervisorCount("A");
  t.supervisorNoted.set("A", now);
  t.blockedAgedNoted.set("A", now);
  t.silentNoted.set("A", now);
  t.blockedHandled.add("A");
  t.heartbeatNoted.set("facts:A,B", now); // 批次签名（含 A 但是批次级）
  t.bumpSupervisorCount("B");
  t.blockedHandled.add("B");

  t.resetTask("A");

  assert.equal(t.supervisorCount.has("A"), false);
  assert.equal(t.supervisorNoted.has("A"), false);
  assert.equal(t.blockedAgedNoted.has("A"), false);
  assert.equal(t.silentNoted.has("A"), false);
  assert.equal(t.blockedHandled.has("A"), false);
  assert.equal(t.heartbeatNoted.has("facts:A,B"), true, "批次签名不被动（批次级去重）");
  // 别单不受影响
  assert.equal(t.supervisorCount.get("B"), 1);
  assert.equal(t.blockedHandled.has("B"), true);
});

test("prune：清掉超期记录，保留窗口内（覆盖四张 noted 表）", () => {
  const t = new InspectionThrottle();
  const now = 10_000_000;
  const old = now - 3 * 60 * 60_000;
  const fresh = now - 60_000;
  t.supervisorNoted.set("old", old);
  t.blockedAgedNoted.set("old", old);
  t.heartbeatNoted.set("old", old);
  t.silentNoted.set("old", old);
  t.heartbeatNoted.set("fresh", fresh);
  t.prune(now, 2 * 60 * 60_000);
  assert.equal(t.supervisorNoted.has("old"), false);
  assert.equal(t.blockedAgedNoted.has("old"), false);
  assert.equal(t.heartbeatNoted.has("old"), false);
  assert.equal(t.silentNoted.has("old"), false);
  assert.equal(t.heartbeatNoted.has("fresh"), true);
});

test("snapshot：导出可读快照（诊断用），与内部状态一致", () => {
  const t = new InspectionThrottle();
  t.lastSupervisorAt = 123;
  t.bumpSupervisorCount("A");
  t.blockedHandled.add("B");
  t.backlogGate = { at: 5, count: 7, waitMin: 15 };
  const s = t.snapshot();
  assert.equal(s.lastSupervisorAt, 123);
  assert.equal(s.supervisorCount.A, 1);
  assert.deepEqual(s.blockedHandled, ["B"]);
  assert.deepEqual(s.backlogGate, { at: 5, count: 7, waitMin: 15 });
});

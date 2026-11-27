// 打回三要素推导（2026-11-27 真机）。
//
// 事故：风铃看穿「封面标题写成了 2026 Q1」，要打回，只填了 what，
// 缺 expect/deadline → 打回被拒，白费一轮，任务挂在原地。
import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveRejectReason } from "../dist/main/reject-reason.js";

test("只给 what：expect / deadline 自动补齐，不再拦下打回", () => {
  const r = deriveRejectReason({ what: "封面标题写成了 2026 Q1，不是要求的「季度复盘」" });
  assert.ok(r);
  assert.match(r.what, /封面标题/);
  assert.match(r.expect, /完成标准/);
  assert.match(r.deadline, /20 分钟/);
});

test("what 空但成员报了 notDone：用 notDone 兜住", () => {
  const r = deriveRejectReason({ failedHint: ["封面标题不对", "缺下周计划"] });
  assert.ok(r);
  assert.match(r.what, /封面标题不对/);
});

test("what 与 notDone 都空：真的没得说，返回 null（由调用方拒绝）", () => {
  assert.equal(deriveRejectReason({}), null);
  assert.equal(deriveRejectReason({ what: "   ", failedHint: [] }), null);
});

test("三要素都给：原样保留，不覆盖", () => {
  const r = deriveRejectReason({ what: "A3 未过", expect: "补测试", deadline: "今晚" });
  assert.deepEqual(r, { what: "A3 未过", expect: "补测试", deadline: "今晚" });
});

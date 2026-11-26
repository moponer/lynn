import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeReportList, isEmptyReportStructured } from "../dist/shared/member-report.js";

/**
 * 结构化回报 v2（P1，2026-11-26）：字段先规整再落库。
 * 规则：只收字符串、trim/压空白、去重、条数上限、单条字符上限；空数组就是空。
 */

test("normalizeReportList：去空/去重/截断（条数与单条长度）", () => {
  const raw = [" 表 B 缺日期列 ", "", "表 B 缺日期列", 42, null, "a".repeat(260)];
  const out = normalizeReportList(raw, 20, 200);
  assert.equal(out.length, 2, "空串/非字符串/重复项都丢掉");
  assert.equal(out[0], "表 B 缺日期列");
  assert.equal(out[1].length, 200, "单条截到 200 字符");

  const many = Array.from({ length: 30 }, (_, i) => `item-${i}`);
  assert.equal(normalizeReportList(many, 20, 200).length, 20, "条数上限 20");
  assert.deepEqual(normalizeReportList("not-an-array"), [], "非数组按空处理");
});

test("isEmptyReportStructured：全空/undefined 才算空", () => {
  assert.equal(isEmptyReportStructured(undefined), true);
  assert.equal(
    isEmptyReportStructured({ files: [], actions: [], notDone: [], nextSteps: [] }),
    true,
  );
  assert.equal(
    isEmptyReportStructured({ files: ["a.md"], actions: [], notDone: [], nextSteps: [] }),
    false,
  );
});

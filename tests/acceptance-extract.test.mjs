// 验收点自动抽取（2026-11-28 真机复盘）。
//
// 三张单 acceptance 全是 0 条 → 验收闸拿不到判据、打回没有焦点、
// 一张 small 单来回两轮烧 50 万 token。现在从【完成标准】自动抽成 A1/A2/A3。
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractAcceptance } from "../dist/main/acceptance-extract.js";

test("从【完成标准】按行抽出条目", () => {
  const brief = [
    "【目标】清理垃圾",
    "【完成标准】",
    "- 清理记录里列出每一项删除及其依据",
    "- 复核 dir 与 list_dir 结果一致",
    "- 不删除工作区外的文件",
    "【材料与位置】F:\\proxy",
  ].join("\n");
  const items = extractAcceptance(brief);
  assert.deepEqual(items, [
    "清理记录里列出每一项删除及其依据",
    "复核 dir 与 list_dir 结果一致",
    "不删除工作区外的文件",
  ]);
});

test("分号/句号分隔也能抽", () => {
  const items = extractAcceptance("【完成标准】文件存在且非空；合计等于 2830000；无 TODO 残留");
  assert.equal(items.length, 3, JSON.stringify(items));
});

test("已给 acceptance 就用给的那份（不覆盖她的判断）", () => {
  const items = extractAcceptance("【完成标准】随便", ["她写的判据"]);
  assert.deepEqual(items, ["她写的判据"]);
});

test("没有【完成标准】→ 空（由调用方决定是否拒派）", () => {
  assert.deepEqual(extractAcceptance("【目标】做点事"), []);
});

test("太短的条目被丢掉（「好」「完成」不是判据）", () => {
  const items = extractAcceptance("【完成标准】\n好\n完成\n文件存在且内容完整");
  assert.deepEqual(items, ["文件存在且内容完整"]);
});

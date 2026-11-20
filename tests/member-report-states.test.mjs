/**
 * 成员回报「收尾四态」单一来源（2026-11-20 打磨：状态词表三套不一致）。
 *
 * 要证明的是：本模块是唯一口径——成员书写标记、schema 描述枚举、播报解析三者同源，
 * 且解析顺序正确（「完成有保留」不会被「完成」抢先），不误判正文中段的字面量。
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  MEMBER_REPORT_STATES,
  MEMBER_REPORT_MARKERS,
  MEMBER_REPORT_HEAD_LINE,
  MEMBER_REPORT_MARKER_SLASH,
  parseMemberReportState,
  isMemberReportStateStuck,
} from "../dist/shared/member-report.js";

test("四态齐全、顺序固定（done/reserved/blocked/missing）", () => {
  assert.deepEqual([...MEMBER_REPORT_STATES], ["done", "reserved", "blocked", "missing"]);
  for (const s of MEMBER_REPORT_STATES) {
    assert.ok(MEMBER_REPORT_MARKERS[s].marker.startsWith("【"), `${s} 的标记应带【】`);
    assert.ok(MEMBER_REPORT_MARKERS[s].hint.length > 0, `${s} 缺一句定义`);
  }
});

test("书写面：HEAD_LINE 与 SLASH 都从同一份 MARKERS 生成（不各写一份）", () => {
  for (const s of MEMBER_REPORT_STATES) {
    assert.ok(MEMBER_REPORT_HEAD_LINE.includes(MEMBER_REPORT_MARKERS[s].marker), `HEAD_LINE 漏了 ${s}`);
    assert.ok(MEMBER_REPORT_MARKER_SLASH.includes(MEMBER_REPORT_MARKERS[s].marker), `SLASH 漏了 ${s}`);
  }
  assert.equal(MEMBER_REPORT_MARKER_SLASH, "【完成】/【完成有保留】/【受阻】/【缺上下文】");
});

test("解析：四个中文首行标记各自解析到规范状态", () => {
  assert.equal(parseMemberReportState("【完成】报告已写好，已核对数字"), "done");
  assert.equal(parseMemberReportState("【完成有保留】做完但第 3 章没核"), "reserved");
  assert.equal(parseMemberReportState("【受阻】缺写权限，需要授权 D:\\data"), "blocked");
  assert.equal(parseMemberReportState("【缺上下文】简报没给口径"), "missing");
});

test("解析顺序：完成有保留不被完成抢先；缺上下文不被受阻抢先", () => {
  // 同时含「完成」与「有保留」：有保留更具体，必须先命中
  assert.equal(parseMemberReportState("完成有保留：主体做完，细节待核"), "reserved");
  // 含「缺上下文」且含「做不了」：missing 判定在 blocked 之前
  assert.equal(parseMemberReportState("缺上下文，材料不够做不了"), "missing");
});

test("解析：没按约定标 / 空 → plain（不属于四态），不猜", () => {
  assert.equal(parseMemberReportState(""), "plain");
  assert.equal(parseMemberReportState(undefined), "plain");
  assert.equal(parseMemberReportState(null), "plain");
  assert.equal(parseMemberReportState("我把文件放在工作区了，具体你看着办"), "plain");
});

test("解析只读开头一段：正文中段偶然出现的「完成」不影响首行判定", () => {
  const body = "【受阻】缺材料。补充说明：" + "前文铺垫".repeat(100) + "后来意外完成了";
  assert.equal(parseMemberReportState(body), "blocked");
});

test("卡住语义：受阻/缺上下文才算没正常交付", () => {
  assert.equal(isMemberReportStateStuck("blocked"), true);
  assert.equal(isMemberReportStateStuck("missing"), true);
  assert.equal(isMemberReportStateStuck("done"), false);
  assert.equal(isMemberReportStateStuck("reserved"), false);
  assert.equal(isMemberReportStateStuck("plain"), false);
});

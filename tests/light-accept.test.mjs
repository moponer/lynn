// 轻验收（P0-B）：结论型任务"有结论 + ≥1 条可信证据"即通过，只验核心项，不加目标。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyAcceptanceMode,
  lightAcceptVerdict,
  splitAcceptanceMust,
} from "../dist/main/light-accept.js";

test("classifyAcceptanceMode：有 deliverables=产物型（explore 也不例外）；无产物=结论型", () => {
  assert.equal(classifyAcceptanceMode({ deliverables: [{ p: "a" }], evidence: [] }), "artifact");
  // 2026-11-23：explore 且交了文件 → 仍按产物型，必须 read_artifact 看正文
  assert.equal(classifyAcceptanceMode({ mode: "explore", deliverables: [{ p: "a" }] }), "artifact");
  // 只有证据（命令输出）、没有产物文件 → 结论型
  assert.equal(classifyAcceptanceMode({ deliverables: [], evidence: ["cmd out"] }), "conclusion");
  assert.equal(classifyAcceptanceMode({ mode: "explore", deliverables: [], evidence: ["cmd out"] }), "conclusion");
  assert.equal(classifyAcceptanceMode({}), "conclusion");
});

test("lightAcceptVerdict：完成 + 正文 + 1 条证据 → accept（一个可信证据即可）", () => {
  const r = lightAcceptVerdict({
    report: "【完成】根因是账号被上游停用；依据：上游返回 suspended 原文。",
    evidence: ["artifacts/ocr.txt"],
    verifiedCount: 1,
  });
  assert.equal(r.verdict, "accept");
});

test("lightAcceptVerdict：【完成有保留】不自动归档，交人/验收员看保留项", () => {
  const r = lightAcceptVerdict({
    report: "【完成有保留】结论 a；但 key 未取到。",
    evidence: ["note: 已按简报立即交回"],
    verifiedCount: 1,
  });
  assert.equal(r.verdict, "needsLynn");
});

test("lightAcceptVerdict：标【完成】但正文自述未完成/待补 → needsLynn", () => {
  const r = lightAcceptVerdict({
    report: "【完成】整体做完了，但第三节目录还没取到，待补。",
    evidence: ["artifacts/x.txt"],
    verifiedCount: 1,
  });
  assert.equal(r.verdict, "needsLynn");
});

test("lightAcceptVerdict：标完成但正文空 → reject（假交付）", () => {
  const r = lightAcceptVerdict({ report: "【完成】", evidence: ["x"], verifiedCount: 1 });
  assert.equal(r.verdict, "reject");
  assert.ok(r.reject && r.reject.what);
});

test("lightAcceptVerdict：核心任务 0 证据 → reject 补证据", () => {
  const r = lightAcceptVerdict({
    report: "【完成】结论是这样。",
    evidence: [],
    verifiedCount: 0,
    mustChecks: ["结论可核对"],
  });
  assert.equal(r.verdict, "reject");
});

test("lightAcceptVerdict：受阻/缺上下文不是验收，交回人判断", () => {
  assert.equal(lightAcceptVerdict({ report: "【受阻】需要授权 C:\\Program Files", evidence: [] }).verdict, "needsLynn");
  assert.equal(lightAcceptVerdict({ report: "【缺上下文】缺材料", evidence: [] }).verdict, "needsLynn");
});

test("splitAcceptanceMust：只把显式可选项归 nice，其余默认 core", () => {
  const { core, nice } = splitAcceptanceMust(["给出结论", "证据可核对", "（可选）加一张配图", "建议附来源"]);
  assert.deepEqual(core, ["给出结论", "证据可核对"]);
  assert.deepEqual(nice, ["（可选）加一张配图", "建议附来源"]);
});

// 任务契约 v2（2026-11-24）：完成标准编号 + 结构化核对表。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  numberAcceptance,
  renderAcceptanceTable,
  validateAcceptanceChecks,
} from "../dist/main/acceptance-contract.js";
import { runMemberTask } from "../dist/main/member-runner.js";

test("numberAcceptance：编号稳定，空条目跳过", () => {
  const items = numberAcceptance(["有结论", "  ", "数字可对账", ""]);
  assert.deepEqual(items, [
    { id: "A1", text: "有结论" },
    { id: "A2", text: "数字可对账" },
  ]);
  assert.match(renderAcceptanceTable(items), /A1\. 有结论\nA2\. 数字可对账/);
});

test("validateAcceptanceChecks：完成必须全过 + 每条有证据", () => {
  const items = numberAcceptance(["结论", "数字"]);
  const missing = validateAcceptanceChecks([{ checkId: "A1", pass: true, evidence: "r.md" }], items, true);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /没判定/);

  const noEvidence = validateAcceptanceChecks(
    [
      { checkId: "A1", pass: true, evidence: "r.md" },
      { checkId: "A2", pass: true },
    ],
    items,
    true,
  );
  assert.equal(noEvidence.ok, false);
  assert.match(noEvidence.error, /没给 evidence/);

  const failed = validateAcceptanceChecks(
    [
      { checkId: "A1", pass: true, evidence: "r.md" },
      { checkId: "A2", pass: false, evidence: "没算" },
    ],
    items,
    true,
  );
  assert.equal(failed.ok, false);
  assert.match(failed.error, /未过/);

  const ok = validateAcceptanceChecks(
    [
      { checkId: "A1", pass: true, evidence: "r.md 第 1 节" },
      { checkId: "A2", pass: true, evidence: "r.md 第 2 节" },
    ],
    items,
    true,
  );
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.checks.map((c) => c.checkId), ["A1", "A2"]);
});

test("validateAcceptanceChecks：有保留允许缺项/未过；未知 id / 重复仍拒", () => {
  const items = numberAcceptance(["结论", "数字"]);
  const reserved = validateAcceptanceChecks([{ checkId: "A1", pass: false, evidence: "只做了一半" }], items, false);
  assert.equal(reserved.ok, true);
  assert.deepEqual(reserved.missing, ["A2"]);

  const unknown = validateAcceptanceChecks([{ checkId: "A9", pass: true, evidence: "x" }], items, false);
  assert.equal(unknown.ok, false);

  const dup = validateAcceptanceChecks(
    [
      { checkId: "A1", pass: true, evidence: "x" },
      { checkId: "A1", pass: false },
    ],
    items,
    false,
  );
  assert.equal(dup.ok, false);
});

test("validateAcceptanceChecks：老单用标准原文做 name，唯一匹配归一成 id", () => {
  const items = numberAcceptance(["有结论", "数字可对账"]);
  const r = validateAcceptanceChecks([{ name: "数字可对账", pass: true, evidence: "表" }], items, false);
  assert.equal(r.ok, true);
  assert.equal(r.checks[0].checkId, "A2");
});

function profile(overrides = {}) {
  return {
    name: "林工",
    role: "数据整理员",
    goal: "干活",
    boundaries: ["只动工作区"],
    tools: ["write_file"],
    model: "deepseek-chat",
    limits: { maxTurns: 5, budgetTokens: 300000, wallClockMin: 20 },
    outputContract: { deliverable: "out.md", evidence: ["文件"], acceptance: ["结论", "数字"] },
    escalateWhen: "卡住",
    body: "",
    ...overrides,
  };
}
const tc = (id, name, args) => ({ id, name, arguments: JSON.stringify(args) });
function scriptedChat(script) {
  let i = 0;
  return async (input) => {
    const step = script[Math.min(i++, script.length - 1)];
    input.messages.push({ role: "assistant", content: step.content ?? null, tool_calls: step.toolCalls ?? [] });
    for (const c of step.toolCalls ?? []) input.messages.push({ role: "tool", tool_call_id: c.id, name: c.name, content: "占位" });
    return { content: step.content ?? "", toolCalls: step.toolCalls ?? [], promptTokens: 10, completionTokens: 5 };
  };
}

test("runMemberTask：标【完成】但核对表缺条 → 拒收；补齐后 reported", async () => {
  const wd = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-accept-v2-"));
  const chat = scriptedChat([
    { toolCalls: [tc("1", "write_file", { path: "out.md", content: "# 结论\n数字 42" })] },
    {
      toolCalls: [
        tc("2", "submit_report", {
          text: "【完成】写好了", say: "任务清楚了，我准备开工交回结果",
          deliverables: ["out.md"],
          checks: [{ checkId: "A1", pass: true, evidence: "out.md 第 1 节" }],
        }),
      ],
    },
    {
      toolCalls: [
        tc("3", "submit_report", {
          text: "【完成】补齐核对", say: "任务清楚了，我准备开工交回结果",
          deliverables: ["out.md"],
          checks: [
            { checkId: "A1", pass: true, evidence: "out.md 第 1 节" },
            { checkId: "A2", pass: true, evidence: "out.md 第 2 节：42" },
          ],
        }),
      ],
    },
  ]);
  const r = await runMemberTask({
    profile: profile(),
    brief: "出结论",
    deadline: "今天",
    tools: ["write_file"],
    workdir: wd,
    acceptance: ["有结论", "数字可对账"],
    model: { baseUrl: "http://x", apiKey: "k", model: "m" },
    chatFn: chat,
  });
  assert.equal(r.status, "reported");
  assert.ok(r.turns >= 3, "第一次缺 A2 的【完成】必须被拒");
  assert.match(r.report, /A2/);
});

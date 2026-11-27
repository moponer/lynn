// 验收前置闸（2026-11-23 P0-C）：交付物含代码时，必须先跑过 verify 且 PASS 才能 submit_report。
//
// 事故背景：前端任务脚本崩在备份步骤、一个文件都没改，却仍以 status:error + 空 checks 交回；
// 风铃无法一眼看出"零交付"。这道闸让"代码交付没经过 typecheck/lint/test"交不上来。
// 本测试只验闸的判据（代码交付物判定 + verify 状态），不真跑 npm（那需要完整工具链）。

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runMemberTask } from "../dist/main/member-runner.js";

function tmpWorkdir() { return fs.mkdtempSync(path.join(os.tmpdir(), "lynn-vgate-")); }

function profile(overrides = {}) {
  return {
    name: "小码", role: "开发", goal: "改代码",
    boundaries: ["只动工作区"],
    tools: ["read_file", "write_file", "edit_file", "verify"],
    model: "deepseek-chat",
    limits: { maxTurns: 3, budgetTokens: 300000, wallClockMin: 20 },
    outputContract: { deliverable: "x.ts", evidence: ["改动"], acceptance: ["typecheck 过"] },
    escalateWhen: "卡住", body: "",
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

test("代码交付物 + 没跑 verify → submit_report 被拒收（成员拿不到 reported）", async () => {
  const wd = tmpWorkdir();
  const seen = [];
  const chat = scriptedChat([
    { toolCalls: [tc("1", "write_file", { path: "x.ts", content: "export const a = 1;" })] },
    { toolCalls: [tc("2", "submit_report", { text: "【完成】改好了", deliverables: ["x.ts"] , say: "任务清楚了，我准备开工交回结果" })] },
  ]);
  const r = await runMemberTask({
    profile: profile(), brief: "改 x.ts", deadline: "今天",
    // 2026-11-27：闸只对"本单真的发了 verify"生效——拿不到的证明不能被要求
    tools: ["write_file", "verify", "submit_report"], workdir: wd,
    model: { baseUrl: "http://x", apiKey: "k", model: "m" },
    chatFn: chat,
    // 捕获工具结果文本
    onToolResult: undefined,
    onEvent: (e) => seen.push(e),
  });
  // 没跑 verify → 不该 reported（被闸挡在门外，最后轮次耗尽）
  assert.notEqual(r.status, "reported", "代码交付未验证却被收下 = 闸失效");
});

test("没发 verify 工具 → 代码交付物不再死等（真机死锁回归）", async () => {
  const wd = tmpWorkdir();
  const chat = scriptedChat([
    { toolCalls: [tc("1", "write_file", { path: "y.mjs", content: "export const b = 2;" })] },
    { toolCalls: [tc("2", "submit_report", { text: "【完成】写好了", deliverables: ["y.mjs"], say: "工具写完了，交回" })] },
  ]);
  const r = await runMemberTask({
    profile: profile(), brief: "改 y.mjs", deadline: "今天",
    tools: ["write_file", "submit_report"], workdir: wd,
    model: { baseUrl: "http://x", apiKey: "k", model: "m" },
    chatFn: chat,
  });
  // 实机：风铃没发 verify，闸要 verify PASS，成员连试 8 次全被拒、两轮耗尽
  assert.equal(r.status, "reported", "没有 verify 工具时不该卡死：闸不能要求拿不到的证明");
});

test("非代码交付物（报告）→ 不受验收闸限制，正常 reported", async () => {
  const wd = tmpWorkdir();
  const chat = scriptedChat([
    { toolCalls: [tc("1", "write_file", { path: "r.md", content: "# 结论\nGMV 100" })] },
    { toolCalls: [tc("2", "submit_report", { text: "【完成】写好了", deliverables: ["r.md"] , say: "任务清楚了，我准备开工交回结果" })] },
  ]);
  const r = await runMemberTask({
    profile: profile({ outputContract: { deliverable: "r.md", evidence: ["报告"], acceptance: ["数字对账"] } }),
    brief: "写报告", deadline: "今天",
    tools: ["write_file", "submit_report"], workdir: wd,
    model: { baseUrl: "http://x", apiKey: "k", model: "m" },
    chatFn: chat,
  });
  assert.equal(r.status, "reported", "非代码交付不该被验收闸误伤");
  assert.deepEqual(r.deliverables, ["r.md"]);
});

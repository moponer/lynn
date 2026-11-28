// 占位内容不许瞒报（2026-11-28 真机）。
//
// 事故：成员用 python-docx 生成了一份 Word，表格里「负责」三行全是「待定」，
// 但 submit_report 里 notDone 空、正文一个字没提，直接报【完成】——全靠风铃读正文才发现。
// 根因之一：原来的占位扫描只扫**纯文本**交付物，docx 是二进制，被 `buf.includes(0)` 直接跳过。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runMemberTask } from "../dist/main/member-runner.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-ph-"));

function profile(overrides = {}) {
  return {
    name: "小文", role: "文档工程师", goal: "写文档", boundaries: ["只动工作区"],
    tools: ["read_file", "write_file", "office_write_docx"], model: "m",
    limits: { maxTurns: 6, budgetTokens: 200000, wallClockMin: 10 },
    outputContract: { deliverable: "报告.docx", evidence: ["文件"], acceptance: ["内容完整"] },
    escalateWhen: "卡住", body: "",
    ...overrides,
  };
}
const tc = (id, name, args) => ({ id, name, arguments: JSON.stringify(args) });

/** 第一轮用工具写 docx（表格里带占位词），后面按 script 交回报 */
function chatWritingDocx(script) {
  let i = -1;
  return async (input) => {
    i += 1;
    const step =
      i === 0
        ? {
            toolCalls: [
              tc("w", "office_write_docx", {
                path: "报告.docx",
                blocks: [
                  { type: "heading", level: 1, text: "基线测试报告" },
                  { type: "paragraph", text: "背景：这一段是完整的话。" },
                  { type: "table", headers: ["项目", "负责"], rows: [["用例执行", "待定"], ["结果记录", "待定"]] },
                ],
              }),
            ],
          }
        : script[Math.min(i - 1, script.length - 1)];
    input.messages.push({ role: "assistant", content: null, tool_calls: step.toolCalls });
    return { content: "", toolCalls: step.toolCalls, promptTokens: 10, completionTokens: 5 };
  };
}

test("docx 里有「待定」且回报没声明 → 不放行", async () => {
  const wd = tmp();
  const r = await runMemberTask({
    profile: profile(), brief: "写一份报告", deadline: "今天",
    tools: ["read_file", "write_file", "office_write_docx"],
    workdir: wd,
    model: { baseUrl: "http://x", apiKey: "k", model: "m" },
    chatFn: chatWritingDocx([
      { toolCalls: [tc("1", "submit_report", { say: "报告写好了", text: "【完成】", deliverables: ["报告.docx"] })] },
    ]),
  });
  assert.ok(fs.existsSync(path.join(wd, "报告.docx")), "docx 确实写出来了");
  assert.notEqual(r.status, "reported", "带「待定」又不声明，不该被当完成收下");
});

test("同样的 docx，但回报 notDone 里声明了缺什么 → 放行", async () => {
  const wd = tmp();
  const r = await runMemberTask({
    profile: profile(), brief: "写一份报告", deadline: "今天",
    tools: ["read_file", "write_file", "office_write_docx"],
    workdir: wd,
    model: { baseUrl: "http://x", apiKey: "k", model: "m" },
    chatFn: chatWritingDocx([
      {
        toolCalls: [
          tc("1", "submit_report", {
            say: "报告写好了，负责列缺数据",
            text: "【完成有保留】",
            deliverables: ["报告.docx"],
            notDone: ["表格「负责」列缺人名：需求没给，已标待定，需用户确认"],
          }),
        ],
      },
    ]),
  });
  assert.equal(r.status, "reported", "声明了缺什么就该放行：" + String(r.report).slice(0, 120));
});

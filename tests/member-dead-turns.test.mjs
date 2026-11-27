// 死轮保护（2026-11-27 真机）：成员既不说话也不调工具的轮次，不能一直空转。
//
// 事故：一张办公单连续 15 轮"没有文本、没有工具调用"，每轮 46 个 completion token，
// 累计烧掉 12 万输入 token，最后只交回一句「受阻」——而它其实手上有 office_write_table。

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runMemberTask } from "../dist/main/member-runner.js";

const tmpWorkdir = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-dead-"));

function profile(overrides = {}) {
  return {
    name: "小办",
    role: "办公文档工程师",
    goal: "产出台账",
    boundaries: ["只动工作区"],
    tools: ["read_file", "write_file", "office_write_table"],
    model: "m",
    limits: { maxTurns: 12, budgetTokens: 300000, wallClockMin: 20 },
    outputContract: { deliverable: "台账.xlsx", evidence: ["能打开"], acceptance: ["有合计行"] },
    escalateWhen: "卡住",
    body: "",
    ...overrides,
  };
}

/** 每轮都返回空：没文本、没工具调用（真机就是这样空转的） */
function deadChat() {
  return async () => ({ content: "", toolCalls: [], promptTokens: 7000, completionTokens: 46 });
}

test("连续空轮 → 三轮即停，而不是耗满轮次", async () => {
  const wd = tmpWorkdir();
  const r = await runMemberTask({
    profile: profile(),
    brief: "把 台账-旧.xlsx 补两行",
    deadline: "今天",
    tools: ["read_file", "write_file", "office_write_table"],
    workdir: wd,
    model: { baseUrl: "http://x", apiKey: "k", model: "m" },
    chatFn: deadChat(),
  });
  assert.notEqual(r.status, "reported", "什么都没做却 reported 才是真事故");
  assert.ok(r.turns <= 4, `应当在第 3 个空轮就停手，实际跑了 ${r.turns} 轮`);
  assert.match(String(r.report), /没有任何动作/, "要说清是空转，不是轮次不够");
  assert.equal(r.error, "dead_turns", "错误码要能和 turn_limit 区分开");
});

test("空一轮但随后动手 → 不误杀", async () => {
  const wd = tmpWorkdir();
  let calls = 0;
  const chat = async (input) => {
    calls += 1;
    if (calls === 1) return { content: "", toolCalls: [], promptTokens: 10, completionTokens: 5 };
    const toolCalls = [
      { id: "1", name: "write_file", arguments: JSON.stringify({ path: "x.txt", content: "ok" }) },
      { id: "2", name: "submit_report", arguments: JSON.stringify({ say: "写好了", text: "【完成】", deliverables: ["x.txt"] }) },
    ];
    input.messages.push({ role: "assistant", content: null, tool_calls: toolCalls });
    return { content: "", toolCalls, promptTokens: 10, completionTokens: 5 };
  };
  const r = await runMemberTask({
    profile: profile(),
    brief: "写个文件",
    deadline: "今天",
    tools: ["write_file", "submit_report"],
    workdir: wd,
    model: { baseUrl: "http://x", apiKey: "k", model: "m" },
    chatFn: chat,
  });
  assert.equal(r.status, "reported", "空一轮之后动手，就该正常交回");
  assert.ok(fs.existsSync(path.join(wd, "x.txt")));
});

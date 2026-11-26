// 成员中途权限申请（2026-11-23 P0）：策略纯函数 + 成员通道。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { decideMemberPermission } from "../dist/main/permission-policy.js";
import { runMemberTask } from "../dist/main/member-runner.js";

const tmp = (p = "lynn-perm-") => fs.mkdtempSync(path.join(os.tmpdir(), p));

test("decideMemberPermission：工作区/过程目录无害；项目同级相近目录可写", () => {
  const boundary = tmp();
  const workdir = path.join(boundary, "clash-party");
  const scratch = path.join(boundary, ".scratch");
  fs.mkdirSync(workdir, { recursive: true });
  fs.mkdirSync(scratch, { recursive: true });
  const ctx = { workdir, scratchDir: scratch, dataRoot: tmp("lynn-data-") };

  const inside = decideMemberPermission({ kind: "write", target: path.join(workdir, "a.txt"), reason: "x" }, ctx);
  assert.equal(inside.allowed, true);

  const scratchW = decideMemberPermission({ kind: "write", target: path.join(scratch, "b.txt"), reason: "x" }, ctx);
  assert.equal(scratchW.allowed, true);

  const sibling = path.join(boundary, "clash-party-src");
  fs.mkdirSync(sibling, { recursive: true });
  const sibW = decideMemberPermission({ kind: "write", target: sibling, reason: "克隆源码" }, ctx);
  assert.equal(sibW.allowed, true);

  const readme = path.join(boundary, "README.md");
  fs.writeFileSync(readme, "# x", "utf-8");
  const readParentFile = decideMemberPermission({ kind: "read", target: readme, reason: "看说明" }, ctx);
  assert.equal(readParentFile.allowed, true);

  const unrelated = path.join(boundary, "other-project");
  fs.mkdirSync(unrelated, { recursive: true });
  const denyW = decideMemberPermission({ kind: "write", target: unrelated, reason: "x" }, ctx);
  assert.equal(denyW.allowed, false);

  const outside = tmp("lynn-outside-");
  const denyOut = decideMemberPermission({ kind: "read", target: outside, reason: "x" }, ctx);
  assert.equal(denyOut.allowed, false);

  const gitDir = path.join(workdir, ".git");
  fs.mkdirSync(gitDir, { recursive: true });
  const denyGit = decideMemberPermission({ kind: "read", target: gitDir, reason: "x" }, ctx);
  assert.equal(denyGit.allowed, false);
});

function profile(overrides = {}) {
  return {
    name: "林工",
    role: "开发",
    goal: "干活",
    boundaries: ["只动工作区"],
    tools: ["write_file"],
    model: "deepseek-chat",
    limits: { maxTurns: 4, budgetTokens: 300000, wallClockMin: 20 },
    outputContract: { deliverable: "out.md", evidence: ["文件"], acceptance: ["可用"] },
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

test("runMemberTask：request_permission 授权后同轮继续，不停手回报", async () => {
  const wd = tmp();
  const extra = tmp("lynn-perm-extra-");
  const calls = [];
  const chat = scriptedChat([
    { toolCalls: [tc("1", "request_permission", { kind: "write", target: extra, reason: "写产物" })] },
    { toolCalls: [tc("2", "write_file", { path: path.join(extra, "out.md"), content: "ok" })] },
    { toolCalls: [tc("3", "submit_report", { text: "【完成】写好了", say: "任务清楚了，我准备开工交回结果", deliverables: [path.join(extra, "out.md")] })] },
  ]);
  const r = await runMemberTask({
    profile: profile(),
    brief: "写到授权目录",
    deadline: "今天",
    tools: ["write_file"],
    workdir: wd,
    writableRoots: [extra],
    model: { baseUrl: "http://x", apiKey: "k", model: "m" },
    chatFn: chat,
    onPermissionRequest: (req) => {
      calls.push(req);
      return { allowed: true, reason: "测试授权", normalized: req.target };
    },
  });
  assert.equal(r.status, "reported");
  assert.equal(calls.length, 1);
  assert.ok(fs.existsSync(path.join(extra, "out.md")));
});

test("runMemberTask：request_permission 被拒时返回原因，不崩", async () => {
  const wd = tmp();
  const chat = scriptedChat([
    { toolCalls: [tc("1", "request_permission", { kind: "write", target: "C:\\Windows", reason: "x" })] },
    { toolCalls: [tc("2", "submit_report", { text: "【受阻】没有权限", say: "任务清楚了，我准备开工交回结果", evidence: [] })] },
  ]);
  const r = await runMemberTask({
    profile: profile(),
    brief: "申请被拒",
    deadline: "今天",
    tools: ["write_file"],
    workdir: wd,
    model: { baseUrl: "http://x", apiKey: "k", model: "m" },
    chatFn: chat,
    onPermissionRequest: () => ({ allowed: false, reason: "系统目录不授" }),
  });
  assert.equal(r.status, "reported");
  assert.match(r.report, /受阻/);
});

// 重做单群归属（2026-11-22 串群真根因）：assign_task 带 reworkTaskId 时，
// 原单必须**沿用原单自己的 threadId**，不能取当前视图群。
// 实机：原单属 ni 群，用户在 ni 发起重做、但视图已切到新群 → 旧代码 ensureThreadId()
// 返回新群 → 原单 threadId 被改成新群 → 其进度卡/归属与新群错乱 = "新群出现旧群消息"。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";
import { TaskStore } from "../dist/main/task-store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-rwtid-"));
function seedModel(root) {
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({
    model: { provider: "test", baseUrl: "http://127.0.0.1:9/v1", model: "test-model", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
  }), "utf-8");
}
function seedTeam(root) {
  const t = new TeamStore(root); t.createTeam("t1", "小组");
  t.writeMember("t1", { name: "林工", role: "implementer", goal: "x", boundaries: [], tools: ["read_file", "write_file"], model: "test-model", limits: { maxTurns: 6, budgetTokens: 100000, wallClockMin: 10 }, outputContract: { deliverable: "r", evidence: [], acceptance: ["有结论"] }, escalateWhen: "卡住", body: "" });
}
const BRIEF = "【目标】写报告\n【完成标准】有结论\n【材料与位置】工作区\n【限制】只动工作区";

test("reworkTaskId 重做沿用原单的群 threadId，不随当前视图群改变", async () => {
  const root = tmp(); seedModel(root); seedTeam(root);
  const kernel = new Kernel(root); kernel.handle("config.prefs", { autoStart: false });
  const tasks = new TaskStore(root);
  try { await kernel.init(); } catch { /* 无模型不影响 */ }
  const ws = path.join(root, "proj"); fs.mkdirSync(ws, { recursive: true });
  kernel.memberChatFn = async () => ({ content: "", toolCalls: [], promptTokens: 1, completionTokens: 1 });
  const resA = kernel.runTool("assign_task", { teamId: "t1", member: "林工", brief: BRIEF, deadline: "30 分钟" });
  const idA = (String(resA).match(/任务 ID：(task-[a-z0-9-]+)/) || [])[1];
  const threadA = kernel.handle("session.snapshot").thread.id;
  tasks.transition(idA, "blocked", { member: "林工", note: "t", blockedReason: "crash" });
  const resB = kernel.handle("session.new", {});
  const threadB = resB.threadId;
  assert.notEqual(threadA, threadB, "应有两个不同的群");
  kernel.runTool("assign_task", { teamId: "t1", member: "林工", brief: BRIEF, deadline: "30 分钟", reworkTaskId: idA });
  assert.equal(tasks.get(idA).threadId, threadA, "重做必须沿用原单群 A，绝不变成当前视图群 B");
});

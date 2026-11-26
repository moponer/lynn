// 编排改进端到端（2026-11-25）：真实成员任务全链路验证提准提速。
// 真：Kernel/TaskStore/TeamStore/成员执行循环/工具落盘/回报/状态机。假：仅模型输出（scriptedChat）。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";
import { TaskStore } from "../dist/main/task-store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-orch-e2e-"));
const tc = (id, name, args) => ({ id, name, arguments: JSON.stringify(args) });
function seedModel(root) {
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({
    model: { provider: "test", baseUrl: "http://127.0.0.1:9/v1", model: "test-model", apiKey: { encrypted: false, data: "test-key" }, updatedAt: new Date().toISOString() },
  }), "utf-8");
}
function seedTeam(root) {
  const teams = new TeamStore(root);
  teams.createTeam("t1", "测试队");
  teams.writeMember("t1", {
    name: "林工", role: "开发", goal: "完成任务", boundaries: ["只动工作区"],
    tools: ["read_file", "write_file", "edit_file"], model: "test-model",
    limits: { maxTurns: 10, budgetTokens: 100000, wallClockMin: 10 },
    outputContract: { deliverable: "out.md", evidence: ["产物"], acceptance: ["完成"] },
    escalateWhen: "卡住", body: "",
  });
}
function scriptedChat(script) {
  let i = 0;
  return async (input) => {
    const step = script[Math.min(i++, script.length - 1)];
    if (step.throw) throw new Error(step.throw);
    input.messages.push({ role: "assistant", content: step.content ?? null, tool_calls: step.toolCalls ?? [] });
    return { content: step.content ?? "", toolCalls: step.toolCalls ?? [], promptTokens: 10, completionTokens: 5 };
  };
}
async function until(fn, ms = 10000, label = "条件") {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return; await new Promise((r) => setTimeout(r, 50)); }
  assert.fail("等待超时：" + label);
}
function setup() {
  const root = tmp(); seedModel(root); seedTeam(root);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false, heartbeat: false, supervisor: false });
  return { root, kernel, tasks: new TaskStore(root) };
}
function dispatch(kernel, label, extra = {}) {
  const out = String(kernel.runTool("assign_task", {
    teamId: "t1", taskId: label, member: "林工",
    brief: "【目标】读材料写产物\n【完成标准】产出 out.md\n【材料与位置】工作区\n【限制】只动工作区",
    deadline: "30 分钟", acceptance: ["完成"],
    ...extra,
  }));
  const m = out.match(/任务 ID：([A-Za-z0-9_-]+)/);
  assert.ok(m, out.slice(0, 160));
  const tid = m[1];
  const plan = kernel.handle("session.snapshot").board.decisions.find((d) => d.kind === "plan" && d.jobId === tid);
  kernel.handle("decision.resolve", { id: plan.id, action: "start" });
  return tid;
}

test("端到端：成员读→写→回报，facts 账本记录已读/已写（续跑基础）", async () => {
  const { root, kernel, tasks } = setup();
  try {
    await kernel.init();
    const proj = tmp(); fs.writeFileSync(path.join(proj, "src.txt"), "材料内容\n");
    kernel.handle("project.setRoot", { root: proj });
    kernel.memberChatFn = scriptedChat([
      { toolCalls: [tc("1", "read_file", { path: "src.txt" })] },
      { toolCalls: [tc("2", "write_file", { path: "out.md", content: "# 产物\n基于材料\n" })] },
      { toolCalls: [tc("3", "submit_report", { text: "【完成】产物已写", say: "任务清楚了，我准备开工交回结果", evidence: ["out.md"], deliverables: ["out.md"], checks: [{ name: "完成", pass: true, evidence: "out.md" }] })] },
    ]);
    const tid = dispatch(kernel, "WO-OK");
    await until(() => tasks.get(tid)?.status === "in_review", 10000, "进入待审");
    const rec = tasks.get(tid);
    assert.ok(fs.existsSync(path.join(rec.workspaceRoot, "out.md")), "产物真落盘");
    const facts = rec.run?.facts ?? [];
    assert.ok(facts.some((f) => f.kind === "read" && f.path.includes("src.txt")), "facts 记录已读: " + JSON.stringify(facts));
    assert.ok(facts.some((f) => f.kind === "write" && f.path.includes("out.md")), "facts 记录已写");
  } finally { await kernel.dispose(); }
});

test("端到端：模型端点故障 → 归因 model_error（不是成员没交回报）", async () => {
  const { root, kernel, tasks } = setup();
  try {
    await kernel.init();
    const proj = tmp(); kernel.handle("project.setRoot", { root: proj });
    kernel.memberChatFn = scriptedChat([{ throw: "模型请求失败 HTTP 429：额度已用尽" }]);
    const tid = dispatch(kernel, "WO-ERR");
    await until(() => tasks.get(tid)?.status === "blocked", 10000, "模型故障 blocked");
    const rec = tasks.get(tid);
    assert.equal(rec.blockedReason, "model_error", "应归因 model_error 而非 no_report: " + rec.blockedReason);
    assert.match(rec.statusNote ?? "", /执行出错|端点|非成员/, "状态说明应是端点故障: " + rec.statusNote);
  } finally { await kernel.dispose(); }
});

test("端到端：打回已 done 的单被拒（状态校验），in_review 正常打回", async () => {
  const { root, kernel, tasks } = setup();
  try {
    await kernel.init();
    const proj = tmp(); kernel.handle("project.setRoot", { root: proj });
    kernel.memberChatFn = scriptedChat([
      { toolCalls: [tc("1", "write_file", { path: "out.md", content: "# 产物\n" })] },
      { toolCalls: [tc("2", "submit_report", { text: "【完成】", say: "产物写完了，交回核对", deliverables: ["out.md"], checks: [{ name: "完成", pass: true, evidence: "out.md" }] })] },
    ]);
    const tid = dispatch(kernel, "WO-REJ");
    await until(() => tasks.get(tid)?.status === "in_review", 10000, "待审");
    // in_review 正常打回
    const rej = String(kernel.runTool("accept_or_reject", { teamId: "t1", taskId: tid, member: "林工", verdict: "reject", what: "缺章节", expect: "补全", deadline: "10 分钟" }));
    assert.equal(tasks.get(tid).rejectRounds, 1, "in_review 打回轮次+1");
    assert.doesNotMatch(rej, /已自动回炉/, "没有未过项时不自动回炉（避免整段盲重做）");
    // 归档后再打回 → 拒（打回后是 in_progress，先回待审再归档）
    kernel.taskStore.transition(tid, "in_review", {});
    kernel.taskStore.approve(tid, "user", "test");
    kernel.taskStore.transition(tid, "done", {});
    const rej2 = String(kernel.runTool("accept_or_reject", { teamId: "t1", taskId: tid, member: "林工", verdict: "reject", what: "x", expect: "y", deadline: "z" }));
    assert.match(rej2, /不能打回/, "done 单拒打回: " + rej2);
  } finally { await kernel.dispose(); }
});

test("端到端：submit_report v2 的 notDone 进 check_progress，并在打回时自动生成 reworkFocus", async () => {
  const { root, kernel, tasks } = setup();
  try {
    await kernel.init();
    const proj = tmp(); kernel.handle("project.setRoot", { root: proj });
    kernel.memberChatFn = scriptedChat([
      { toolCalls: [tc("1", "write_file", { path: "out.md", content: "# 产物\n" })] },
      { toolCalls: [tc("2", "submit_report", {
        text: "【完成有保留】先交一版，表 B 还差日期列",
        deliverables: ["out.md"],
        notDone: ["表 B 缺日期列"],
        nextSteps: ["补 2024 年数据"],
       say: "任务清楚了，我准备开工交回结果" })] },
    ]);
    const tid = dispatch(kernel, "WO-V2");
    await until(() => tasks.get(tid)?.status === "in_review", 10000, "待审");

    const cp = String(kernel.runTool("check_progress", { teamId: "t1", taskId: tid }));
    assert.match(cp, /表 B 缺日期列/, "check_progress 应带 notDone");
    assert.match(cp, /补 2024 年数据/, "check_progress 应带 nextSteps");

    const rej = String(kernel.runTool("accept_or_reject", { teamId: "t1", taskId: tid, member: "林工", verdict: "reject", what: "表 B 未完成", expect: "补日期列", deadline: "10 分钟" }));
    assert.deepEqual(tasks.get(tid).reworkFocus?.items, ["表 B 缺日期列"], "未填 failedChecks 时用 notDone 自动生成");
    assert.match(rej, /来自成员 notDone/, rej);
  } finally { await kernel.dispose(); }
});

test("端到端：dispatch 预派发结果进成员简报，契约卡/工单 goal 保持四段", async () => {  const { root, kernel, tasks } = setup();
  try {
    await kernel.init();
    const proj = tmp(); fs.writeFileSync(path.join(proj, "src.txt"), "材料：型号 X-42\n", "utf-8");
    kernel.handle("project.setRoot", { root: proj });
    let seenBrief = "";
    kernel.memberChatFn = async (input) => {
      seenBrief = (input.messages ?? [])
        .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "")))
        .join("\n");
      return {
        content: "", toolCalls: [tc("1", "submit_report", { text: "【完成】看到了", evidence: [] , say: "任务清楚了，我准备开工交回结果" })],
        promptTokens: 1, completionTokens: 1,
      };
    };
    const tid = dispatch(kernel, "WO-PRE", {
      dispatch: [{ tool: "read_file", args: { path: "src.txt" } }],
    });
    await until(() => tasks.get(tid)?.status === "in_review", 10000, "待审");
    assert.match(seenBrief, /<pre-dispatch>/, "成员简报应带预派发块");
    assert.match(seenBrief, /型号 X-42/, "预派发要真读到材料");
    assert.ok(!String(tasks.get(tid)?.brief ?? "").includes("<pre-dispatch>"), "工单 goal 不带预派发块");
  } finally { await kernel.dispose(); }
});

test("端到端：打回自动回炉（原单原成员，只重做 notDone，不新建工单）", async () => {  const { root, kernel, tasks } = setup();
  try {
    await kernel.init();
    const proj = tmp(); kernel.handle("project.setRoot", { root: proj });
    kernel.memberChatFn = scriptedChat([
      { toolCalls: [tc("1", "write_file", { path: "out.md", content: "# 产物\n" })] },
      { toolCalls: [tc("2", "submit_report", {
        text: "【完成有保留】先交一版，表 B 还差日期列",
        deliverables: ["out.md"],
        notDone: ["补 2024 年数据"],
       say: "任务清楚了，我准备开工交回结果" })] },
      { toolCalls: [tc("3", "submit_report", { text: "【完成】补好了", deliverables: ["out.md"] , say: "任务清楚了，我准备开工交回结果" })] },
    ]);
    const tid = dispatch(kernel, "WO-AUTO");
    await until(() => tasks.get(tid)?.status === "in_review", 10000, "待审");
    const beforeCount = tasks.list().length;

    const rej = String(kernel.runTool("accept_or_reject", {
      teamId: "t1", taskId: tid, member: "林工", verdict: "reject",
      what: "表 B 缺日期列", expect: "补 2024 年数据", deadline: "10 分钟",
    }));
    assert.match(rej, /已自动回炉/, rej);
    assert.match(rej, /来自成员 notDone/, "回执要说明未过项来源");
    assert.equal(tasks.get(tid)?.run?.attempt, 2, "自动回炉应把 attempt +1");
    assert.deepEqual(tasks.get(tid)?.reworkFocus?.items, ["补 2024 年数据"]);
    assert.equal(tasks.list().length, beforeCount, "自动回炉不得新建工单");
  } finally { await kernel.dispose(); }
});

test("端到端：上下文继承快照进成员首条 user（medium 任务）", async () => {  const { root, kernel, tasks } = setup();
  try {
    await kernel.init();
    const proj = tmp(); kernel.handle("project.setRoot", { root: proj });
    // 造一份"本群近期 Pi 会话"：只保留一条用户确认，验证它进了快照
    const th = kernel.ensureThreadId();
    const piDir = kernel.threads.piDir(th);
    fs.mkdirSync(piDir, { recursive: true });
    fs.writeFileSync(
      path.join(piDir, "probe-session.jsonl"),
      [
        JSON.stringify({ type: "session", id: "s1", cwd: proj }),
        JSON.stringify({ type: "message", message: { role: "user", content: "我们确认过：只改前端，不动代理内核" } }),
        JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "收到，保留代理内核。" }] } }),
      ].join("\n"),
      "utf-8",
    );
    let seen = "";
    kernel.memberChatFn = async (input) => {
      seen = (input.messages ?? []).map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""))).join("\n");
      return { content: "", toolCalls: [tc("1", "submit_report", { text: "【完成】看到了", evidence: [] , say: "任务清楚了，我准备开工交回结果" })], promptTokens: 1, completionTokens: 1 };
    };
    const tid = dispatch(kernel, "WO-CTX", { scale: "medium" });
    await until(() => tasks.get(tid)?.status === "in_review", 10000, "待审");
    assert.match(seen, /<context-snapshot>/, "成员首条 user 应带上下文快照");
    assert.match(seen, /只改前端，不动代理内核/, "快照要保留已确认的上下文");
    assert.match(seen, /<context-seal>/, "快照要带封印");
  } finally { await kernel.dispose(); }
});

test("端到端：打回后写入 L2 编排教训（项目卷）", async () => {
  const { root, kernel, tasks } = setup();
  try {
    await kernel.init();
    const proj = tmp(); kernel.handle("project.setRoot", { root: proj });
    kernel.memberChatFn = scriptedChat([
      { toolCalls: [tc("1", "write_file", { path: "out.md", content: "# 产物\n" })] },
      { toolCalls: [tc("2", "submit_report", {
        text: "【完成有保留】还差来源",
        deliverables: ["out.md"],
        notDone: ["证据：缺少日期列来源"],
       say: "任务清楚了，我准备开工交回结果" })] },
      { toolCalls: [tc("3", "submit_report", { text: "【完成】补了", deliverables: ["out.md"] , say: "任务清楚了，我准备开工交回结果" })] },
    ]);
    const tid = dispatch(kernel, "WO-LESSON");
    await until(() => tasks.get(tid)?.status === "in_review", 10000, "待审");
    const pid = kernel.handle("session.snapshot").workspace.projectId;
    assert.ok(pid, "项目卷要有 id 才能落教训");

    kernel.runTool("accept_or_reject", {
      teamId: "t1", taskId: tid, member: "林工", verdict: "reject",
      what: "证据不足", expect: "补来源", deadline: "10 分钟",
    });
    const file = path.join(root, "projects", pid, "orchestration-lessons.jsonl");
    assert.ok(fs.existsSync(file), "打回后应写项目编排教训");
    assert.match(fs.readFileSync(file, "utf-8"), /证据/, "证据类打回应产出对应教训");
  } finally { await kernel.dispose(); }
});

test("端到端：派单注入同项目最近编排经验（≤3 条）", async () => {
  const { root, kernel, tasks } = setup();
  try {
    await kernel.init();
    const proj = tmp(); kernel.handle("project.setRoot", { root: proj });
    const pid = kernel.handle("session.snapshot").workspace.projectId;
    assert.ok(pid);
    const dir = path.join(root, "projects", pid);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "orchestration-lessons.jsonl"),
      [
        { id: "l1", taskId: "t-old", kind: "rework", when: "打回", lesson: "证据先写进完成标准：每条配文件+行号", evidence: "t-old", at: new Date().toISOString() },
      ].map((x) => JSON.stringify(x)).join("\n") + "\n",
      "utf-8",
    );
    let seen = "";
    kernel.memberChatFn = async (input) => {
      seen = (input.messages ?? []).map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""))).join("\n");
      return { content: "", toolCalls: [tc("1", "submit_report", { text: "【完成】看到了", evidence: [] , say: "任务清楚了，我准备开工交回结果" })], promptTokens: 1, completionTokens: 1 };
    };
    const tid = dispatch(kernel, "WO-LESSON-INJ");
    await until(() => tasks.get(tid)?.status === "in_review", 10000, "待审");
    assert.match(seen, /同项目编排经验/, "派单简报应带编排经验块");
    assert.match(seen, /证据先写进完成标准/, "教训正文要进简报");
  } finally { await kernel.dispose(); }
});

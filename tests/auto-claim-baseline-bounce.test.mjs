// 2026-12-07 三项验收：
//  ① 产物自动认领：portable/、dist/、deliverables/ 里没登记的成品补进交付箱 + 报告；
//  ② 基线喂评审者：顾问 / 独立确认者提示里带「本轮基线 HEAD + 已脏 N 个文件」，只判本轮新改动；
//  ③ 顾问判「会返工」→ 立即打回/换策略，不等验收轮。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";
import { TaskStore } from "../dist/main/task-store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-claim-"));
const tc = (id, name, args) => ({ id, name, arguments: JSON.stringify(args) });

function seedModel(root) {
  fs.writeFileSync(
    path.join(root, "settings.json"),
    JSON.stringify({
      model: {
        provider: "test",
        baseUrl: "http://127.0.0.1:9/v1",
        model: "test-model",
        apiKey: { encrypted: false, data: "test-key" },
        updatedAt: new Date().toISOString(),
      },
    }),
    "utf-8",
  );
}

const WORKER = {
  name: "审计员",
  role: "写报告",
  goal: "按完成标准交出报告",
  boundaries: ["只动工作区"],
  tools: ["read_file", "write_file"],
  model: "test-model",
  limits: { maxTurns: 6, budgetTokens: 100000, wallClockMin: 10 },
  outputContract: { deliverable: "report.md", evidence: ["报告文件"], acceptance: ["有结论"] },
  escalateWhen: "卡住",
  body: "",
};
const ACCEPTOR = {
  ...WORKER,
  name: "验收员",
  role: "验收把关",
  goal: "对照完成标准核对交付物",
  tools: ["read_file", "list_dir"],
  acceptor: true,
};

function seedTeam(root, withAcceptor) {
  const teams = new TeamStore(root);
  teams.createTeam("t1", "验收小组");
  teams.writeMember("t1", WORKER);
  if (withAcceptor) teams.writeMember("t1", ACCEPTOR);
}

function scriptedChat(script) {
  let i = 0;
  return async (input) => {
    const step = script[Math.min(i++, script.length - 1)];
    input.messages.push({ role: "assistant", content: step.content ?? null, tool_calls: step.toolCalls ?? [] });
    for (const call of step.toolCalls ?? []) {
      input.messages.push({ role: "tool", tool_call_id: call.id, name: call.name, content: "（占位）" });
    }
    return { content: step.content ?? "", toolCalls: step.toolCalls ?? [], promptTokens: 10, completionTokens: 5 };
  };
}

async function until(fn, ms = 8000, label = "条件") {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`等待超时：${label}`);
}

const assign = (kernel, taskId) => {
  const out = String(kernel.runTool("assign_task", {
    teamId: "t1",
    taskId,
    member: "审计员",
    brief: "【目标】写一份报告\n【完成标准】输出 report.md 且结论清楚\n【材料与位置】工作区\n【限制】只读不改源",
    deadline: "30 分钟",
  }));
  const m = out.match(/任务 ID：([A-Za-z0-9_-]+)/);
  assert.ok(m, `派单要回报系统生成的任务 ID：${out.slice(0, 160)}`);
  return m[1];
};

const start = (kernel, taskId) => {
  const plan = kernel.handle("session.snapshot").board.decisions.find((d) => d.kind === "plan" && d.jobId === taskId);
  assert.ok(plan, `应有 ${taskId} 的契约`);
  assert.equal(kernel.handle("decision.resolve", { id: plan.id, action: "start" }).ok, true);
};

// ---------- ① 产物自动认领 ----------

test("① 产物自动认领：portable 下没登记的成品补进交付箱与报告，历史说明稿不误收", async () => {
  const root = tmp();
  seedModel(root);
  seedTeam(root, false);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false, advisorEnabled: false, heartbeat: false });
  const tasks = new TaskStore(root);
  try {
    await kernel.init();
    kernel.memberChatFn = scriptedChat([
      { toolCalls: [tc("1", "write_file", { path: "report.md", content: "# 报告\n完成" })] },
      // 成品在「跑的过程中」产出（更贴近真实打包）：派单快照里没有它，才会被自动认领
      { toolCalls: [tc("2", "write_file", { path: "portable/desktop-client.exe", content: "MZ-fake-exe" })] },
      {
        toolCalls: [
          tc("3", "submit_report", {
            text: "完成，已构建 portable 包",
            evidence: ["report.md"],
            deliverables: ["report.md"],
            say: "做完了",
          }),
        ],
      },
    ]);
    const id = assign(kernel, "task-claim");
    // 派单前就存在的旧说明稿（不应被认领）；portable 目录先建好供成员写入
    const ws = path.join(root, "tasks", id, "workspace");
    fs.mkdirSync(path.join(ws, "portable"), { recursive: true });
    const oldNotes = path.join(ws, "portable", "OLD-NOTES.md");
    fs.writeFileSync(oldNotes, "# 旧说明");
    const oldT = new Date(Date.now() - 3600_000);
    fs.utimesSync(oldNotes, oldT, oldT);

    start(kernel, id);
    await until(
      () => (tasks.get(id)?.deliverables ?? []).some((d) => /portable[\\/]desktop-client\.exe$/i.test(d.path)),
      10000,
      "自动认领 desktop-client.exe",
    );
    const paths = (tasks.get(id)?.deliverables ?? []).map((d) => d.path);
    assert.ok(paths.some((p) => /portable[\\/]desktop-client\.exe$/i.test(p)), `应认领 exe，实际：${paths.join("、")}`);
    assert.equal(paths.filter((p) => /desktop-client\.exe$/i.test(p)).length, 1, "同一份产物只登记一次");
    assert.ok(paths.some((p) => /report\.md$/i.test(p)), "成员自己列的 report.md 仍在");
    assert.ok(!paths.some((p) => /OLD-NOTES\.md$/i.test(p)), "历史说明稿不该被认领");

    // 报告里也要能看到（回报正文带【自动认领】）
    const reportCard = kernel.handle("session.snapshot").feed.find((c) => c.badge === "回报");
    const text = `${reportCard?.detail ?? ""}${reportCard?.body ?? ""}`;
    assert.match(text, /自动认领/, "报告里应能看到自动认领的说明");
  } finally {
    await kernel.dispose();
  }
});

// ---------- ② 基线喂评审者 ----------

test("② 顾问提示带本轮基线：HEAD + 已脏文件数 + 只判新改动", async () => {
  const root = tmp();
  seedModel(root);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false, advisorEnabled: false, heartbeat: false });
  const tasks = new TaskStore(root);
  try {
    await kernel.init();
    kernel.registerReport("t1", "task-base", "worker", "完成", ["x.md"]);
    kernel.taskStore.writeBaseline("task-base", {
      head: "deadbee",
      dirty: [" M a.txt", "?? b.txt"],
      at: new Date().toISOString(),
    });
    let captured = "";
    kernel.advisorChatFn = async (input) => {
      captured = input.messages.map((m) => m.content).join("\n");
      return { content: "[]" };
    };
    kernel.handle("config.prefs", { advisorEnabled: true });
    await kernel.consultAdvisorFor("task-base", kernel.currentThreadId, "完成", []);
    assert.match(captured, /本轮基线/, "顾问提示应带本轮基线");
    assert.match(captured, /HEAD deadbee/, "基线应含 HEAD");
    assert.match(captured, /已脏 2 个文件/, "基线应含派单时已脏文件数");
    assert.match(captured, /只判这些之外的新改动/, "应表明只判本轮新改动");
    assert.equal(tasks.get("task-base")?.status, "in_review", "顾问只审不改状态");
  } finally {
    await kernel.dispose();
  }
});

test("② 独立确认者简报带本轮基线", async () => {
  const root = tmp();
  seedModel(root);
  seedTeam(root, true);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false, advisorEnabled: false, heartbeat: false });
  const tasks = new TaskStore(root);
  try {
    await kernel.init();
    kernel.registerReport("t1", "task-conf", "审计员", "完成", ["report.md"]);
    kernel.taskStore.writeBaseline("task-conf", {
      head: "deadbee",
      dirty: [" M a.txt", "?? b.txt"],
      at: new Date().toISOString(),
    });
    let captured = null;
    kernel.dispatchMember = (teamId, taskId, member, brief) => {
      captured = { member, brief };
      return { ok: true, message: "" };
    };
    kernel.engageAcceptor("t1", "task-conf", "审计员", "完成", 1);
    await new Promise((r) => setTimeout(r, 20)); // engageAcceptor 内含 setTimeout(0)
    assert.ok(captured, "应派给独立确认者");
    assert.equal(captured.member, "验收员");
    assert.match(captured.brief, /本轮基线/);
    assert.match(captured.brief, /HEAD deadbee/);
    assert.match(captured.brief, /已脏 2 个文件/);
  } finally {
    await kernel.dispose();
  }
});

// ---------- ③ 顾问判会返工 → 立即打回 ----------

test("③ 顾问判「会返工」：直接打回并自动回炉，不等验收轮", async () => {
  const root = tmp();
  seedModel(root);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false, advisorEnabled: false, heartbeat: false });
  const tasks = new TaskStore(root);
  try {
    await kernel.init();
    kernel.registerReport("t1", "task-b", "worker", "完成", ["x.md"]);
    assert.equal(tasks.get("task-b")?.status, "in_review", "回报后先停在待审");
    let rework = null;
    kernel.autoReworkTask = (taskId, member, focus) => {
      rework = { taskId, member, focus };
      return "stub";
    };
    kernel.advisorChatFn = async () => ({
      content: JSON.stringify([
        { severity: "blocker", title: "结论没有产物支撑", evidence: "回报说完成但没有产物", suggest: "补上产物再交" },
      ]),
    });
    kernel.handle("config.prefs", { advisorEnabled: true });
    await kernel.consultAdvisorFor("task-b", kernel.currentThreadId, "完成", []);
    const rec = tasks.get("task-b");
    assert.equal(rec.status, "in_progress", "顾问判会返工应直接打回（不是继续等验收）");
    assert.equal(rec.rejectRounds, 1);
    assert.equal(rec.reworkFocus?.items?.length, 1);
    assert.match(rec.reworkFocus.items[0], /产物支撑/);
    assert.ok(rework && rework.taskId === "task-b", "应触发自动回炉");
    const card = kernel.handle("session.snapshot").feed.find((c) => c.badge === "顾问");
    assert.match(card?.text ?? "", /会返工|打回/);
  } finally {
    await kernel.dispose();
  }
});

test("③ 顾问只报 concern：不抢验收，状态保持待审", async () => {
  const root = tmp();
  seedModel(root);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false, advisorEnabled: false, heartbeat: false });
  const tasks = new TaskStore(root);
  try {
    await kernel.init();
    kernel.registerReport("t1", "task-c", "worker", "完成", ["x.md"]);
    let reworkCalled = false;
    kernel.autoReworkTask = () => {
      reworkCalled = true;
      return "stub";
    };
    kernel.advisorChatFn = async () => ({
      content: JSON.stringify([{ severity: "concern", title: "结论缺少数字", evidence: "报告里没有表格" }]),
    });
    kernel.handle("config.prefs", { advisorEnabled: true });
    await kernel.consultAdvisorFor("task-c", kernel.currentThreadId, "完成", []);
    assert.equal(tasks.get("task-c")?.status, "in_review", "只有 concern 时不应打回");
    assert.equal(reworkCalled, false, "只有 concern 时不应回炉");
    const card = kernel.handle("session.snapshot").feed.find((c) => c.badge === "顾问");
    assert.match(card?.body ?? "", /值得看/);
  } finally {
    await kernel.dispose();
  }
});

// ---------- ⑧ 验收精简默认开 ----------

test("⑧ 验收精简默认开：新装默认 reviewCompact=true", async () => {
  const root = tmp();
  const kernel = new Kernel(root);
  try {
    await kernel.init();
    assert.equal(kernel.settings.getPrefs().reviewCompact, true, "验收轮精简上下文应默认打开");
  } finally {
    await kernel.dispose();
  }
});

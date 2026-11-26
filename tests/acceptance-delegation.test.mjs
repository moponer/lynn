// 常驻验收员岗位（2026-11-15）：验收下沉给成员。
// 执行成员回报 → 交给本队验收员验收（风铃不读执行成员全文）；
// 验收员交【验收结论】→ 才叫醒风铃看结论拍板。队里没验收员回落老行为。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";
import { TaskStore } from "../dist/main/task-store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-accept-"));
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
  name: "执行员",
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

function setup(withAcceptor) {
  const root = tmp();
  seedModel(root);
  seedTeam(root, withAcceptor);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false });
  return { root, kernel, teams: new TeamStore(root), tasks: new TaskStore(root) };
}

/**
 * 验收下沉只对中/大任务生效（2026-11-15），所以显式给 scale=medium。
 * 2026-11-22：原先靠"3 条判据"隐式落中任务，但规模判定已改成看难度信号不看条数，
 * 这份简报会被判 small → 不走验收员。这里测的是「验收下沉的路由」，不是规模判定，
 * 所以把规模显式钉住（顺带覆盖 assign_task.scale 这个新参数）。
 */
// 工单 ID 系统生成（派生单追踪改造）：taskId 参数只是标签，返回系统回报的真 ID
const assign = (kernel, taskId) => {
  const out = String(kernel.runTool("assign_task", {
    teamId: "t1",
    taskId,
    member: "执行员",
    brief: "【目标】写一份报告\n【完成标准】输出 report.md 且结论清楚\n【材料与位置】工作区\n【限制】只读不改源",
    deadline: "30 分钟",
    scale: "medium",
    acceptance: ["report.md 存在", "结论清楚", "无占位符"],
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

const workerScript = [
  { toolCalls: [tc("1", "write_file", { path: "report.md", content: "# 报告\n两条隐患" })] },
  { toolCalls: [tc("2", "submit_report", { text: "审计完成：两条隐患", evidence: ["report.md"], deliverables: ["report.md"] , say: "任务清楚了，我准备开工交回结果" })] },
];
const acceptorScript = [
  { toolCalls: [tc("3", "read_file", { path: "report.md" })] },
  {
    toolCalls: [
      tc("4", "submit_report", {
        text: "【验收结论】通过：report.md 两条隐患齐全，逐项对完成标准一致", say: "任务清楚了，我准备开工交回结果",
        checks: [
          { checkId: "A1", pass: true, evidence: "report.md 存在且已读正文" },
          { checkId: "A2", pass: true, evidence: "report.md 两条隐患" },
          { checkId: "A3", pass: true, evidence: "全文无占位符" },
        ],
      }),
    ],
  },
];

/** 记录风铃被叫醒的（单，成员）——验收下沉的关键观测量 */
function spyWake(kernel) {
  const wakes = [];
  const orig = kernel.wakeLynnForReview.bind(kernel);
  kernel.wakeLynnForReview = (taskId, member, text) => {
    wakes.push(`${taskId}::${member}`);
    orig(taskId, member, text);
  };
  return wakes;
}

test("acceptor 标记随岗位档案落盘并读回（常驻验收员岗位的存储层）", () => {
  const { teams } = setup(true);
  assert.equal(teams.readMember("t1", "验收员").acceptor, true, "验收员的 acceptor 标记要落盘");
  assert.ok(!teams.readMember("t1", "执行员").acceptor, "执行成员不该带 acceptor 标记");
});

test("有验收员：执行成员回报后验收员开工，风铃不被执行成员的全文叫醒", async () => {
  const { kernel, teams, root } = setup(true);
  try {
    await kernel.init();
    kernel.memberChatFn = scriptedChat([...workerScript, ...acceptorScript]);
    const wakes = spyWake(kernel);
    const id1 = assign(kernel, "task-1");
    start(kernel, id1);
    // 验收员开工：群里出现「验收」卡
    await until(() => kernel.handle("session.snapshot").feed.some((c) => c.badge === "验收"), 8000, "验收员开工卡");
    // 验收员交【验收结论】：自己的回报卡 + 这时才叫醒风铃
    await until(
      () => kernel.handle("session.snapshot").feed.some((c) => c.badge === "回报" && /验收员/.test(c.title ?? "")),
      8000,
      "验收员的结论卡",
    );
    await until(() => wakes.includes(`${id1}::验收员`), 8000, "风铃被验收员的结论叫醒");
    assert.equal(
      wakes.includes(`${id1}::执行员`),
      false,
      `执行成员的回报不该直接叫醒风铃（实际叫醒：${wakes.join("、") || "无"}）`,
    );
    // 验收员跑的确实是「验收」简报，不是执行简报
    const assigns = teams.readAssignments("t1", id1).filter((a) => a.member === "验收员");
    assert.ok(assigns.length >= 1, "验收员应有自己的派单记录");
    assert.match(assigns[0].text, /验收结论/, "验收员的简报要求以【验收结论】交回报");
  } finally {
    await kernel.dispose();
  }
});

test("没验收员 + small 单：回落老行为，执行成员回报直接叫醒风铃", async () => {
  const { kernel } = setup(false);
  try {
    await kernel.init();
    kernel.memberChatFn = scriptedChat(workerScript);
    const wakes = spyWake(kernel);
    // small 单不补独立确认者（判据少，单独跑一轮比产出还贵）→ 走回落路径
    const out = String(kernel.runTool("assign_task", {
      teamId: "t1", taskId: "task-2", member: "执行员",
      brief: "【目标】写一份报告\n【完成标准】输出 report.md 且结论清楚\n【材料与位置】工作区\n【限制】只读不改源",
      deadline: "30 分钟", scale: "small",
    }));
    const m = out.match(/任务 ID：([A-Za-z0-9_-]+)/);
    assert.ok(m, `派单要回报任务 ID：${out.slice(0, 160)}`);
    const id2 = m[1];
    start(kernel, id2);
    await until(() => wakes.includes(`${id2}::执行员`), 8000, "风铃被执行成员回报叫醒（回落路径）");
    assert.equal(kernel.handle("session.snapshot").feed.some((c) => c.badge === "验收"), false, "不该有验收卡");
  } finally {
    await kernel.dispose();
  }
});

test("有确认者：核对表没交不能验收；A1/A2 全过有证据才归档", async () => {
  const { kernel, tasks } = setup(true);
  try {
    await kernel.init();
    kernel.memberChatFn = scriptedChat([...workerScript, ...acceptorScript]);
    const id = assign(kernel, "task-gate");
    start(kernel, id);
    await until(() => tasks.get(id)?.run?.verification?.length > 0, 10000, "确认者核对表落进 run");
    // 先读正文（产物型硬闸），否则验收会先被 read_artifact 挡住
    kernel.runTool("read_artifact", { taskId: id });
    const saved = tasks.get(id).run;
    assert.ok(saved?.verification?.length, "确认者的 A1/A2 应在 run.verification");
    // 清空核对表 → 验收必须被挡
    tasks.setRunState(id, { ...saved, verification: [] });
    const blocked = String(kernel.runTool("accept_or_reject", { teamId: "t1", taskId: id, member: "执行员", verdict: "accept" }));
    assert.match(blocked, /核对表|独立确认者/, `没有核对表时不能验收，实际：${blocked.slice(0, 200)}`);
    assert.equal(tasks.get(id)?.status, "in_review", "被挡后仍停在待审");
    // 恢复核对表 → 验收通过
    tasks.setRunState(id, saved);
    const ok = String(kernel.runTool("accept_or_reject", { teamId: "t1", taskId: id, member: "执行员", verdict: "accept" }));
    assert.match(ok, /验收|归档|通过/, `有完整核对表应能归档，实际：${ok.slice(0, 200)}`);
    assert.equal(tasks.get(id)?.status, "done");
  } finally {
    await kernel.dispose();
  }
});

test("没验收员 + 产物型 medium 单：自动补独立确认者，作者不自证", async () => {
  // 测试环境默认不自动补人（避免存量用例多跑一轮）；本用例显式打开
  process.env.LYNN_TEST_CONFIRMER = "1";
  const { kernel, teams } = setup(false);
  try {
    await kernel.init();
    // 执行员交产物；确认者读正文后给【验收结论】
    kernel.memberChatFn = scriptedChat([
      ...workerScript,
      { toolCalls: [tc("3", "read_file", { path: "report.md" })] },
      {
        toolCalls: [
          tc("4", "submit_report", {
            text: "【验收结论】通过：report.md 正文齐全，逐条对完成标准一致", say: "任务清楚了，我准备开工交回结果",
            checks: [
              { checkId: "A1", pass: true, evidence: "report.md 存在且已读正文" },
              { checkId: "A2", pass: true, evidence: "report.md 正文结论清楚" },
              { checkId: "A3", pass: true, evidence: "全文无占位符" },
            ],
          }),
        ],
      },
    ]);
    const wakes = spyWake(kernel);
    const id3 = assign(kernel, "task-3"); // assign 默认 scale=medium
    start(kernel, id3);
    await until(() => kernel.handle("session.snapshot").feed.some((c) => c.badge === "验收"), 8000, "独立确认者开工卡");
    const confirmer = teams.listMembers("t1").find((m) => m.name === "独立确认者");
    assert.ok(confirmer, "应自动补一名独立确认者");
    assert.equal(confirmer.acceptor, true, "确认者必须带 acceptor 标记");
    assert.equal(confirmer.roleId, "reviewer-spec", "确认者用规格评审角色");
    await until(() => wakes.includes(`${id3}::独立确认者`), 8000, "风铃被确认者结论叫醒");
    assert.equal(wakes.includes(`${id3}::执行员`), false, "执行成员不该直接叫醒风铃（作者不自证）");
  } finally {
    await kernel.dispose();
    delete process.env.LYNN_TEST_CONFIRMER;
  }
});

// 阶段账接入内核（2026-11-15）：阶段进度由代码持有，不再靠模型在上下文里记。
//
// 实机背景：写作/办公类任务里顺序混乱、反复重派——阶段只存在于模型记忆，
// 上下文一压缩就重来一遍。这里锁死四件事：
//  ① 阶段清单按规模/型态取（小任务不架三支队）；
//  ② 派单落阶段账、开工推进「契约」、成员回报推进「产出」；
//  ③ 通过 → 独立验收 → 全阶段齐了由代码收尾；
//  ④ 打回 → 只把产出段拉回执行中，未过项记在单上并带进重派简报。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";
import { TaskStore } from "../dist/main/task-store.js";
import {
  createStagePlan,
  completeStage,
  finalizeStagePlan,
  reopenStage,
  stageDefsFor,
  stageLine,
} from "../dist/main/stage-plan.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-stage-"));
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
  name: "写作者",
  role: "写稿",
  goal: "按判据交稿",
  boundaries: ["只动工作区"],
  tools: ["read_file", "write_file"],
  model: "test-model",
  limits: { maxTurns: 6, budgetTokens: 100000, wallClockMin: 10 },
  outputContract: { deliverable: "稿子", evidence: ["稿件文件"], acceptance: ["主题清楚"] },
  escalateWhen: "卡住",
  body: "",
};

function setup({ withAcceptor = false } = {}) {
  const root = tmp();
  seedModel(root);
  const teams = new TeamStore(root);
  teams.createTeam("t1", "写作小组");
  teams.writeMember("t1", WORKER);
  if (withAcceptor) {
    teams.writeMember("t1", { ...WORKER, name: "验收员", role: "验收", acceptor: true, tools: ["read_file"] });
  }
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false });
  return { root, kernel, teams, tasks: new TaskStore(root) };
}

// 措辞对齐 P2-C 规模判定（2026-11-22）：「写一篇」命中 WRITE_HEAVY 会判 large；
// 中档夹具用「先…再…」跨阶段信号（hard=1 → medium），保持本测试「中档 4 段」的原意。
const BRIEF_MEDIUM = [
  "【目标】把秋季素材整理成赞叹秋天的散文，落到 article.md；先列意象再成文",
  "【完成标准】主题句明确；至少有 3 处季节意象；通读无占位符",
  "【材料与位置】无外部材料，直接在工作区产出",
  "【限制】不要写诗，不要套模板，不要出现 TODO",
].join("\n");

const ASSIGN_MEDIUM = {
  teamId: "t1",
  member: "写作者",
  brief: BRIEF_MEDIUM,
  deadline: "30 分钟",
  acceptance: ["主题句清楚", "季节意象不少于 3 处", "通读无占位符"],
};

const start = (kernel, taskId) => {
  const plan = kernel.handle("session.snapshot").board.decisions.find((d) => d.kind === "plan" && d.jobId === taskId);
  assert.ok(plan, `应有 ${taskId} 的契约`);
  assert.equal(kernel.handle("decision.resolve", { id: plan.id, action: "start" }).ok, true);
};

const until = async (fn, ms = 9000, label = "条件") => {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`等待超时：${label}`);
};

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

const WORKER_SCRIPT = [
  { toolCalls: [tc("1", "write_file", { path: "article.md", content: "# 秋\n秋风起，稻穗低垂。三处意象：稻穗、晚霞、桂香。" })] },
  {
    toolCalls: [
      tc("2", "submit_report", {
        text: "【完成】散文已写好", say: "任务清楚了，我准备开工交回结果",
        deliverables: ["article.md"],
        evidence: ["article.md"],
        checks: [
          // 验收标准按 A1/A2/A3 编号核对（2026-11-24 起必须带 checkId，否则"标完成但没判定"会被拒收）
          { checkId: "A1", name: "主题句清楚", pass: true, evidence: "article.md 首段" },
          { checkId: "A2", name: "季节意象不少于 3 处", pass: true, evidence: "稻穗/晚霞/桂香" },
          { checkId: "A3", name: "通读无占位符", pass: true, evidence: "通读一遍无 TODO" },
        ],
      }),
    ],
  },
];

test("阶段模板跟规模/型态走：小任务 3 段、中任务 4 段、探索型只到结论", () => {
  assert.deepEqual(
    stageDefsFor({ scale: "small", mode: "execute" }).map((s) => s.id),
    ["contract", "produce", "report"],
    "小任务不该有独立验收段（一次散文不值一次完整执行）",
  );
  assert.deepEqual(
    stageDefsFor({ scale: "medium", mode: "execute" }).map((s) => s.id),
    ["contract", "produce", "verify", "report"],
  );
  assert.deepEqual(
    stageDefsFor({ scale: "large", mode: "explore" }).map((s) => s.id),
    ["contract", "survey", "report"],
    "探索型要结论与依据，不硬凑产物",
  );
  // 每段都得有可核对的完成判据，否则"阶段完成"又变成主观判定
  for (const d of stageDefsFor({ scale: "large", mode: "execute" })) assert.ok(d.acceptance.trim().length > 4);
});

test("打回重做只动那一段：下游退 pending、轮次 +1、证据清空", () => {
  let p = createStagePlan("p", "写作", stageDefsFor({ scale: "medium", mode: "execute" }));
  p = completeStage(p, "contract", ["契约已定"]);
  p = completeStage(p, "produce", ["article.md 落盘"]);
  assert.equal(p.stages.find((s) => s.id === "verify").status, "active");
  const reopened = reopenStage(p, "produce", "打回：意象只有 1 处");
  const produce = reopened.stages.find((s) => s.id === "produce");
  assert.equal(produce.status, "active", "产出段回到执行中");
  assert.equal(produce.round, 1, "轮次记在同一段上，不新建阶段");
  assert.deepEqual(produce.evidence, []);
  assert.equal(reopened.stages.find((s) => s.id === "verify").status, "pending", "验收必须重来");
  assert.match(stageLine(reopened), /产出落盘/);

  // 已收尾的单被用户重开再来一轮：收尾标记必须撤销（否则出现"已收尾但仍在跑"的矛盾态）
  let fin = createStagePlan("p2", "写作", stageDefsFor({ scale: "medium", mode: "execute" }));
  for (const id of ["contract", "produce", "verify", "report"]) fin = completeStage(fin, id, [`${id}-ok`]);
  fin = finalizeStagePlan(fin);
  const again = reopenStage(fin, "produce", "用户重开：稿子要改");
  assert.equal(again.finalized, false);
  assert.equal(again.stages.find((s) => s.id === "produce").status, "active");
});

test("派单落阶段账，开工推进契约，查进度带阶段而不是让人自己数", async () => {
  const { kernel, tasks } = setup();
  try {
    await kernel.init();
    const out = String(kernel.runTool("assign_task", { ...ASSIGN_MEDIUM, taskId: "task-s1" }));
    // 工单 ID 系统生成：从派单回报里解析真 ID
    const m = out.match(/任务 ID：([A-Za-z0-9_-]+)/);
    assert.ok(m, `派单要回报系统生成的任务 ID：${out.slice(0, 160)}`);
    const idS1 = m[1];
    const rec = tasks.get(idS1);
    assert.ok(rec.stagePlan, "派单就该把阶段清单落单");
    assert.equal(rec.stagePlan.stages[0].id, "contract");
    assert.equal(rec.stagePlan.stages[0].status, "active", "建单时只有契约段在执行");
    assert.equal(rec.scale, "medium", "规模要落单（小任务验收下沉靠它）");
    start(kernel, idS1);
    const after = tasks.get(idS1);
    assert.equal(after.stagePlan.stages.find((s) => s.id === "contract").status, "done", "用户点开始 = 契约段完成");
    assert.equal(after.stagePlan.stages.find((s) => s.id === "produce").status, "active");
    const poll = kernel.runTool("check_progress", { taskId: idS1 });
    assert.match(poll, /阶段 1\/4/, "查进度直接给「阶段 x/y」，不让模型自己数");
    // 界面读同一份阶段账（2026-11-15）：台账一行就能看见走到第几段，不用点开问风铃
    const track = kernel.handle("session.snapshot").board.track.find((t) => t.id === idS1);
    assert.ok(track?.stage, "快照要带阶段摘要");
    assert.equal(track.stage.total, 4);
    assert.equal(track.stage.done, 1);
  } finally {
    await kernel.dispose();
  }
});

test("成员回报推进产出段；通过后验收段完成；汇报齐了由代码收尾", async () => {
  const { kernel, tasks } = setup();
  try {
    await kernel.init();
    /**
     * 这条测的是**阶段账**（产出段完成 → 验收段激活 → 汇报齐了收尾），
     * 不是"作者不自证"的确认者闸。2026-11-24 起确认者会自动建，
     * 于是验收被"核对表还没过"挡住——那道闸有自己的测试（acceptance-delegation）。
     * 这里按测试意图关掉它，才能验到阶段推进本身。
     */
    kernel.teamHasAcceptor = () => false;
    kernel.memberChatFn = scriptedChat(WORKER_SCRIPT);
    const out = String(kernel.runTool("assign_task", { ...ASSIGN_MEDIUM, taskId: "task-s2" }));
    // 工单 ID 系统生成：从派单回报里解析真 ID
    const m = out.match(/任务 ID：([A-Za-z0-9_-]+)/);
    assert.ok(m, `派单要回报系统生成的任务 ID：${out.slice(0, 160)}`);
    const idS2 = m[1];
    start(kernel, idS2);
    await until(() => tasks.get(idS2)?.status === "in_review", 9000, "回报进待审查");
    const afterReport = tasks.get(idS2);
    assert.equal(afterReport.stagePlan.stages.find((s) => s.id === "produce").status, "done", "成员交了活 = 产出段完成");
    assert.equal(afterReport.stagePlan.stages.find((s) => s.id === "verify").status, "active");

    kernel.runTool("read_artifact", { taskId: idS2 });
    const acc = kernel.runTool("accept_or_reject", { taskId: idS2, member: "写作者", verdict: "accept" });
    assert.match(acc, /阶段/, "验收结果要带上阶段进度");
    const afterAccept = tasks.get(idS2);
    assert.equal(afterAccept.stagePlan.stages.find((s) => s.id === "verify").status, "done");
    assert.equal(afterAccept.stagePlan.finalized, false, "汇报还没交，不许收尾");

    kernel.runTool("report_to_user", { taskId: idS2, conclusion: "散文已交付并归档" });
    const afterReportUser = tasks.get(idS2);
    assert.equal(afterReportUser.stagePlan.stages.find((s) => s.id === "report").status, "done");
    assert.equal(afterReportUser.stagePlan.finalized, true, "全阶段齐了由代码生成最终验收表");
  } finally {
    await kernel.dispose();
  }
});

test("打回：产出段拉回执行中，未过项落在单上并进重派简报", async () => {
  const { kernel, tasks } = setup();
  try {
    await kernel.init();
    kernel.memberChatFn = scriptedChat(WORKER_SCRIPT);
    const out = String(kernel.runTool("assign_task", { ...ASSIGN_MEDIUM, taskId: "task-s3" }));
    // 工单 ID 系统生成：从派单回报里解析真 ID
    const m = out.match(/任务 ID：([A-Za-z0-9_-]+)/);
    assert.ok(m, `派单要回报系统生成的任务 ID：${out.slice(0, 160)}`);
    const idS3 = m[1];
    start(kernel, idS3);
    await until(() => tasks.get(idS3)?.status === "in_review", 9000, "回报进待审查");

    kernel.runTool("read_artifact", { taskId: idS3 });
    const rej = kernel.runTool("accept_or_reject", {
      taskId: idS3,
      member: "写作者",
      verdict: "reject",
      what: "季节意象只有 1 处",
      expect: "补到 3 处且分布在正文里",
      deadline: "20 分钟",
      failedChecks: ["季节意象不少于 3 处"],
    });
    assert.match(rej, /只重做/, "要明确告诉它只重做未过项");
    const rec = tasks.get(idS3);
    assert.equal(rec.stagePlan.stages.find((s) => s.id === "produce").status, "active", "只把产出段拉回执行中");
    assert.equal(rec.stagePlan.stages.find((s) => s.id === "verify").status, "pending", "旧验收作废");
    assert.deepEqual(rec.reworkFocus.items, ["季节意象不少于 3 处"]);

    /**
     * 2026-11-26：打回后改为**自动回炉**（P2）——不等风铃再手动 assign_task，
     * 原单原成员直接重派。所以这里不再手工重派（手工重派会被"成员还在跑"正确拒绝）。
     * 未过项要"写在成员看得到的地方"：自动回炉卡的正文就是那份重做清单。
     */
    assert.match(rej, /已自动回炉|只重做/, "打回要立刻回炉，不留在原地");
    const reworkCard = kernel
      .handle("session.snapshot")
      .feed.find((c) => /自动回炉/.test(`${c.title ?? ""}${c.body ?? ""}`));
    assert.ok(reworkCard, "要有一张自动回炉卡说明重派了什么");
    assert.match(
      `${reworkCard.title ?? ""}${reworkCard.body ?? ""}${reworkCard.detail ?? ""}`,
      /季节意象不少于 3 处/,
      "未过项必须写在成员看得到的地方",
    );
    assert.equal(tasks.get(idS3).stagePlan.stages.length, 4, "重做不新建阶段");
  } finally {
    await kernel.dispose();
  }
});

test("小任务不另起验收员：判据少的事由风铃看核对清单拍板", async () => {
  const { kernel, tasks } = setup({ withAcceptor: true });
  try {
    await kernel.init();
    kernel.memberChatFn = scriptedChat(WORKER_SCRIPT);
    const wakes = [];
    const orig = kernel.wakeLynnForReview.bind(kernel);
    kernel.wakeLynnForReview = (taskId, member, text) => {
      wakes.push(`${taskId}::${member}`);
      orig(taskId, member, text);
    };
    const out = String(kernel.runTool("assign_task", {
      teamId: "t1",
      taskId: "task-s4",
      member: "写作者",
      brief: "【目标】写一段 200 字短文\n【完成标准】有结论\n【材料与位置】工作区\n【限制】不要跑题",
      deadline: "10 分钟",
    }));
    // 工单 ID 系统生成：从派单回报里解析真 ID
    const m = out.match(/任务 ID：([A-Za-z0-9_-]+)/);
    assert.ok(m, `派单要回报系统生成的任务 ID：${out.slice(0, 160)}`);
    const idS4 = m[1];
    assert.equal(tasks.get(idS4).scale, "small");
    start(kernel, idS4);
    await until(() => wakes.includes(`${idS4}::写作者`), 9000, "小任务直接叫醒风铃");
    assert.equal(
      kernel.handle("session.snapshot").feed.some((c) => c.badge === "验收"),
      false,
      "小任务不该再起一名验收员",
    );
  } finally {
    await kernel.dispose();
  }
});

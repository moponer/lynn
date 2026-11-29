// 编排质量回归（2026-11-22）：把"全链路输出质量审计"固化成可重复用例。
//
// 覆盖本轮打磨的稳定修复，防止回退：
//  - 结论型任务 → 代码轻验收自动归档（不叫醒风铃起整轮）
//  - 产物型任务 → 绝不轻验收放行（必须 in_review 等读正文）
//  - 成员报【受阻】 → 停 blocked（不进验收队列）
//  - 对话流无原始技术动作（list_dir：/ C:\ / powershell），进度卡是人话
//  - 无空内容卡、标题不暴露内部 taskId
// 真：Kernel / TaskStore / TeamStore / 成员执行循环 / 工具落盘 / 回报闸 / 验收状态机。
// 假：只有模型输出（scriptedChat）——无真实 LLM。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";
import { TaskStore } from "../dist/main/task-store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-oq-"));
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

function seedTeam(root, maxTurns = 10) {
  const t = new TeamStore(root);
  t.createTeam("t1", "小组");
  t.writeMember("t1", {
    name: "林工",
    role: "implementer",
    goal: "干活",
    boundaries: ["只动工作区"],
    tools: ["read_file", "write_file", "list_dir"],
    model: "test-model",
    limits: { maxTurns, budgetTokens: 100000, wallClockMin: 10 },
    outputContract: { deliverable: "report.md", evidence: ["报告"], acceptance: ["有结论"] },
    escalateWhen: "卡住",
    body: "",
  });
}

function scriptedChat(script) {
  let i = 0;
  return async (input) => {
    const step = script[Math.min(i++, script.length - 1)];
    input.messages.push({ role: "assistant", content: step.content ?? null, tool_calls: step.toolCalls ?? [] });
    return { content: step.content ?? "", toolCalls: step.toolCalls ?? [], promptTokens: 10, completionTokens: 5 };
  };
}

async function until(fn, ms = 15000, label = "条件") {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.fail("等待超时：" + label);
}

/** 起一张真实工单并让成员跑完；返回 { root, kernel, tasks, id, status } */
async function runTask({ brief, script, maxTurns = 10 }) {
  const root = tmp();
  seedModel(root);
  seedTeam(root, maxTurns);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false });
  const tasks = new TaskStore(root);
  try {
    await kernel.init();
  } catch {
    /* 无网络/无模型：init 的副作用不影响本测试 */
  }
  const ws = path.join(root, "proj");
  fs.mkdirSync(ws, { recursive: true });
  kernel.handle("project.setRoot", { root: ws });
  kernel.memberChatFn = scriptedChat(script);
  const res = kernel.runTool("assign_task", { teamId: "t1", member: "林工", brief, deadline: "30 分钟" });
  const id = (String(res).match(/任务 ID：(task-[a-z0-9-]+)/) || [])[1];
  assert.ok(id, "assign 应返回 taskId：" + String(res).slice(0, 120));
  const plan = kernel.handle("session.snapshot").board.decisions.find((d) => d.kind === "plan" && d.jobId === id);
  assert.ok(plan, "应有任务契约 " + id);
  kernel.handle("decision.resolve", { id: plan.id, action: "start" });
  await until(
    () => {
      const s = tasks.get(id)?.status;
      return !kernel.memberRuns.has(id) && (s === "in_review" || s === "done" || s === "blocked" || s === "canceled");
    },
    15000,
    "成员跑完进终态",
  );
  await new Promise((r) => setTimeout(r, 120));
  return { root, kernel, tasks, id, status: tasks.get(id)?.status };
}

const cardsOf = (kernel, id) => kernel.handle("session.snapshot").feed.filter((c) => c.jobId === id);
const textOf = (c) => String(c.text ?? "") || String(c.body ?? "") || String(c.title ?? "");
const BRIEF = "【目标】干活\n【完成标准】有结果\n【材料与位置】工作区\n【限制】只动工作区";

test("结论型任务（无产物文件）→ 轻验收自动归档 done，不进退收队列", async () => {
  const { kernel, id, status } = await runTask({
    brief:
      "【目标】把'一发消息就报错'的根因定到一个可执行的下一步，定位并用最小请求复现，给出三选一判定\n【完成标准】一句结论+一条依据\n【材料与位置】工作区\n【限制】不许改配置",
    script: [
      /**
       * 2026-11-28：这条单的【完成标准】是「一句结论+一条依据」，现在验收点会被自动抽成判据，
       * 轻验收据此要求**至少 1 条证据**——0 证据会被判"要求可核验却没给证据"。
       * 所以这里给一条真证据（这正是该单自己写的要求）。
       */
      { toolCalls: [tc("1", "submit_report", { text: "【完成】根因是账号被上游停用；依据：上游返回 suspended 原文。", say: "任务清楚了，我准备开工交回结果", evidence: ["命令行输出：upstream responded 403 suspended"] })] },
    ],
  });
  assert.equal(status, "done", "结论型应被轻验收自动归档为 done");
  const feed = cardsOf(kernel, id).map(textOf).join("\n");
  assert.match(feed, /自动验收|轻验收/, "应有一张自动验收卡");
});

test("产物型任务（写文件）→ 必须停在 in_review，绝不被轻验收放行", async () => {
  const { root, tasks, id, status } = await runTask({
    brief: "【目标】产出 report.md\n【完成标准】report.md 存在且内容完整\n【材料与位置】工作区\n【限制】只动工作区",
    script: [
      { toolCalls: [tc("1", "write_file", { path: "report.md", content: "# 骨架\nTODO\n" })] },
      { toolCalls: [tc("2", "submit_report", { text: "【完成】报告写好了", say: "任务清楚了，我准备开工交回结果", evidence: ["report.md"], deliverables: ["report.md"] })] },
    ],
  });
  assert.equal(status, "in_review", "产物型必须 in_review 等风铃读正文验收");
  assert.ok(fs.existsSync(path.join(tasks.get(id).workspaceRoot, "report.md")), "report.md 真落盘");
});

test("成员报【受阻】→ 停 blocked，不进验收队列（受阻不是交付）", async () => {
  const { status } = await runTask({
    brief: BRIEF,
    script: [{ toolCalls: [tc("1", "submit_report", { text: "【受阻】需要读取 C:\\Program Files 下的配置，但没有授权。", say: "任务清楚了，我准备开工交回结果", evidence: [] })] }],
  });
  assert.equal(status, "blocked", "受阻回报应停 blocked 待风铃决策，而不是 in_review");
});

test("对话流无原始技术动作：进度卡是人话，不露路径/命令；无空卡", async () => {
  const { kernel, id } = await runTask({
    brief: "【目标】检查目录、读配置、写报告\n【完成标准】report.md 存在\n【材料与位置】工作区\n【限制】只动工作区",
    script: [
      { toolCalls: [tc("1", "list_dir", { path: "." })] },
      { toolCalls: [tc("2", "read_file", { path: "src/config.json" })] },
      { toolCalls: [tc("3", "write_file", { path: "report.md", content: "# 报告\n" })] },
      { toolCalls: [tc("4", "submit_report", { text: "【完成】报告写好", say: "任务清楚了，我准备开工交回结果", evidence: ["report.md"], deliverables: ["report.md"] })] },
    ],
  });
  const cards = cardsOf(kernel, id);
  const joined = cards.map(textOf).join("\n");
  // 无原始技术动作
  assert.doesNotMatch(joined, /list_dir：|read_file：C:|powershell -NoProfile/, "不得残留原始工具动作");
  // 无空内容卡
  const empty = cards.filter((c) => !textOf(c).trim());
  assert.equal(empty.length, 0, "不应有空内容卡");
  // 进度卡是人话（含"查看目录/读取/写入"之一），不含完整路径
  const prog = cards.filter((c) => c.badge === "进度").map((c) => String(c.body ?? "")).join("\n");
  assert.match(prog, /查看目录|读取|写入/, "进度卡应是人话进度");
  assert.doesNotMatch(prog, /C:\\|powershell/, "进度卡不得含完整路径/命令");
});

test("卡片标题不把内部任务号暴露给用户（task-xxxx-N 不可见）", async () => {
  const { kernel, id } = await runTask({
    brief: BRIEF,
    script: [{ toolCalls: [tc("1", "submit_report", { text: "【完成】好了", say: "任务清楚了，我准备开工交回结果", evidence: [] })] }],
  });
  // 后端 title 这里是 "林工 · task-xxx-1"，前端渲染时剥离；此处断言后端仍带 id（前端负责隐藏），
  // 并确认前端源码确实有剥离逻辑（防回退）。
  const fsx = fs.readFileSync(new URL("../src/renderer/desk/Feed.tsx", import.meta.url), "utf-8");
  // 这里比对的是**源码里的正则文本**（task-[a-z0-9]+-\d+），不是某个具体任务号；
  // 原写法把 [a-z0-9] 当成了字符类去匹配源码，永远不会命中。
  assert.ok(fsx.includes("task-[a-z0-9]+-\\d+"), "Feed.tsx 应保留 taskId 隐藏逻辑");
  assert.ok(cardsOf(kernel, id).length > 0, "确有卡片");
});

test("相同步骤折叠成 ×N，不堆 8 行一模一样（去噪）", async () => {
  const { kernel, id } = await runTask({
    brief: BRIEF,
    script: [
      { toolCalls: [tc("1", "list_dir", { path: "." })] },
      { toolCalls: [tc("2", "list_dir", { path: "." })] },
      { toolCalls: [tc("3", "list_dir", { path: "." })] },
      { toolCalls: [tc("4", "submit_report", { text: "【完成】好了", say: "任务清楚了，我准备开工交回结果", evidence: [] })] },
    ],
  });
  const prog = cardsOf(kernel, id)
    .filter((c) => c.badge === "进度")
    .map((c) => String(c.body ?? ""))
    .join("\n");
  const lines = prog.split("\n").filter((l) => l.trim());
  const dupLines = lines.filter((l) => l === "查看目录");
  assert.ok(dupLines.length <= 1, "相同步骤不应重复成多行（应折叠为 ×N）");
});

test("跑到轮次上限不假装完成：停 blocked 并如实说明未完成", async () => {
  const { root, kernel, tasks, id } = await runTask({
    brief: BRIEF,
    maxTurns: 3,
    // 永远只 list_dir，不交回报
    script: [{ toolCalls: [tc("x", "list_dir", { path: "." })] }],
  });
  assert.notEqual(tasks.get(id)?.status, "done", "跑到上限不能假装完成");
  const joined = cardsOf(kernel, id).map((c) => String(c.text ?? "") + String(c.body ?? "")).join("\n");
  assert.match(joined, /轮次用尽|未交回报|未完成/, "应如实说明未完成");
});

test("同一卡点重做后再次受阻 → 累计并停手（收敛，不无限重派）", async () => {
  const root = tmp();
  seedModel(root);
  seedTeam(root);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false });
  const tasks = new TaskStore(root);
  try {
    await kernel.init();
  } catch {
    /* 无模型不影响本测 */
  }
  const ws = path.join(root, "proj");
  fs.mkdirSync(ws, { recursive: true });
  kernel.handle("project.setRoot", { root: ws });
  const stuck = "【受阻】需要读取 C:\\Program Files 下的配置，但没有授权。";
  kernel.memberChatFn = async () => ({
    content: "",
    toolCalls: [tc("1", "submit_report", { say: "任务清楚了，我准备开工交回结果", text: stuck, evidence: [] })],
    promptTokens: 10,
    completionTokens: 5,
  });
  const brief = "【目标】读配置\n【完成标准】有结论\n【材料与位置】工作区\n【限制】只动工作区";
  const runOnce = async (reworkTaskId) => {
    const res = kernel.runTool("assign_task", { teamId: "t1", member: "林工", brief, deadline: "30 分钟", ...(reworkTaskId ? { reworkTaskId } : {}) });
    const id = (String(res).match(/任务 ID：(task-[a-z0-9-]+)/) || [])[1];
    const plan = kernel.handle("session.snapshot").board.decisions.find((d) => d.kind === "plan" && d.jobId === id);
    if (plan) kernel.handle("decision.resolve", { id: plan.id, action: "start" });
    const s = Date.now();
    while (Date.now() - s < 8000) {
      if (!kernel.memberRuns.has(id) && ["in_review", "done", "blocked", "canceled"].includes(tasks.get(id)?.status)) break;
      await new Promise((rr) => setTimeout(rr, 40));
    }
    await new Promise((rr) => setTimeout(rr, 80));
    return id;
  };
  const id = await runOnce();
  assert.equal(tasks.get(id)?.status, "blocked", "第 1 次受阻即 blocked");
  await runOnce(id); // 重做同单，再次同因受阻
  const rec = tasks.get(id);
  assert.ok((rec?.blockerHistory?.length ?? 0) >= 2, "同一卡点应累计 ≥2 次");
  const feed = cardsOf(kernel, id).map((c) => String(c.text ?? "") + String(c.body ?? "")).join("\n");
  assert.match(feed, /同一卡点|停止返工/, "应给出收敛停手提示");
});

test("成员提问 → 风铃 reply → 成员下一轮收到并完成（往返打通，不空转耗尽）", async () => {
  const root = tmp();
  seedModel(root);
  seedTeam(root);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false });
  const tasks = new TaskStore(root);
  try {
    await kernel.init();
  } catch {
    /* 无模型不影响 */
  }
  const ws = path.join(root, "proj");
  fs.mkdirSync(ws, { recursive: true });
  kernel.handle("project.setRoot", { root: ws });
  let sawInbox = false;
  let qDone = false;
  kernel.memberChatFn = async (input) => {
    const hasInbox = input.messages.some((m) => m.role === "user" && /风铃补充指示/.test(String(m.content || "")));
    if (hasInbox) sawInbox = true;
    if (hasInbox) {
      return { content: "", toolCalls: [tc("2", "submit_report", { text: "【完成】按不含税口径完成", say: "任务清楚了，我准备开工交回结果", evidence: [] })], promptTokens: 10, completionTokens: 5 };
    }
    if (!qDone) {
      qDone = true;
      return { content: "", toolCalls: [tc("1", "post_message", { kind: "question", text: "口径含税还是不含税？", needAnswer: true })], promptTokens: 10, completionTokens: 5 };
    }
    await new Promise((rr) => setTimeout(rr, 250));
    return { content: "", toolCalls: [], promptTokens: 10, completionTokens: 5 };
  };
  const res = kernel.runTool("assign_task", { teamId: "t1", member: "林工", brief: "【目标】算报表\n【完成标准】有结论\n【材料与位置】工作区\n【限制】只动工作区", deadline: "30 分钟" });
  const id = (String(res).match(/任务 ID：(task-[a-z0-9-]+)/) || [])[1];
  const plan = kernel.handle("session.snapshot").board.decisions.find((d) => d.kind === "plan" && d.jobId === id);
  kernel.handle("decision.resolve", { id: plan.id, action: "start" });
  await until(() => kernel.handle("session.snapshot").feed.some((c) => c.jobId === id && (c.badge === "疑问" || c.badge === "进展")), 8000, "成员提问卡");
  assert.ok(kernel.memberRuns.has(id), "此刻成员应在跑");
  const replyRes = kernel.replyMember(id, "按不含税口径。");
  const inbox = kernel.memberInbox.get(id) || [];
  assert.ok(inbox.some((x) => /不含税/.test(x)), "回复应进成员 inbox：" + replyRes);
  await until(() => {
    const s = tasks.get(id)?.status;
    return !kernel.memberRuns.has(id) && ["in_review", "done", "blocked", "canceled"].includes(s);
  }, 12000, "完成");
  assert.ok(sawInbox, "成员下一轮应看到 inbox 回复");
  assert.notEqual(tasks.get(id)?.status, "blocked", "有答复后不应空转耗尽");
});

test("群隔离：旧群后台回报卡带正确 threadId，不串进新建群", async () => {
  const root = tmp();
  seedModel(root);
  seedTeam(root);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false });
  const tasks = new TaskStore(root);
  try {
    await kernel.init();
  } catch {
    /* 无模型不影响 */
  }
  const ws = path.join(root, "proj");
  fs.mkdirSync(ws, { recursive: true });
  const cardEvents = [];
  const origNotify = kernel.notify.bind(kernel);
  kernel.notify = (ev) => {
    if (ev && ev.type === "card") cardEvents.push(ev.threadId);
    return origNotify(ev);
  };
  // 慢成员：期间用户切到新群
  kernel.memberChatFn = async () => {
    await new Promise((rr) => setTimeout(rr, 300));
    return { content: "", toolCalls: [tc("1", "submit_report", { text: "【完成】A群报告", say: "任务清楚了，我准备开工交回结果", evidence: [] })], promptTokens: 10, completionTokens: 5 };
  };
  const res = kernel.runTool("assign_task", { teamId: "t1", member: "林工", brief: "【目标】写报告\n【完成标准】有结论\n【材料与位置】工作区\n【限制】只动工作区", deadline: "30 分钟" });
  const threadA = kernel.handle("session.snapshot").thread.id;
  const plan = kernel.handle("session.snapshot").board.decisions.find((d) => d.kind === "plan");
  if (plan) kernel.handle("decision.resolve", { id: plan.id, action: "start" });
  const resB = kernel.handle("session.new", {});
  const threadB = resB.threadId || kernel.handle("session.snapshot").thread.id;
  assert.notEqual(threadA, threadB, "应有两个不同的群");
  await new Promise((rr) => setTimeout(rr, 1200));
  const feedB = kernel.handle("session.snapshot").feed || [];
  // B 群 feed 里不能出现 A 的回报内容
  assert.ok(!feedB.some((c) => /A群报告/.test(String(c.text ?? "") + String(c.body ?? ""))), "A 的回报不能串进 B");
  // 所有 card 事件必须带非空 threadId（空 tid 会让前端 foreign() 放行 → 串群）
  assert.equal(cardEvents.filter((tid) => !tid).length, 0, "card 事件不得有空 threadId");
});

test("成员在跑时，计时巡检直接跳过（不花 token）", async () => {
  /**
   * 2026-11-28 成本复盘：近 3 小时 16 个巡检回合 57.8 万 token（占 17%），
   * 而这几小时几乎一直有成员在跑——成员退出/提问有事件唤醒，静默有零 token 探针，
   * 计时巡检纯属重复。这里断言：成员运行期间不应真正跑出计时巡检回合。
   */
  const { kernel } = await runTask({
    brief: "【目标】写一段话 【完成标准】有结论 【材料与位置】工作区 【限制】不要跑题",
    script: [{ toolCalls: [tc("1", "submit_report", { text: "【完成】写好了", say: "开工交回", evidence: [] })] }],
  });
  const logs = String(JSON.stringify(kernel.logs?.() ?? []) + JSON.stringify(kernel.exportLogs?.() ?? []));
  const realPatrol = logs.includes("metric_patrol_turn");
  assert.equal(realPatrol, false, "成员运行期间不应真正执行计时巡检");
});

test("环境测不了（BLOCKED_ENV）也要累计卡点，不许反复重派白烧", async () => {
  /**
   * 2026-11-29 实机：同一张单两次都因为「9222 被别的应用占用」测不了，
   * 第一次报【受阻】、第二次报【完成有保留】（正文里 7 个功能面全是 BLOCKED_ENV），
   * 恰好绕过只认【受阻】的判定 → 卡点不累计 → 又重派一次，共烧约 75 万 token。
   */
  const root = tmp();
  seedModel(root);
  seedTeam(root);
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false });
  const tasks = new TaskStore(root);
  try {
    await kernel.init();
  } catch {
    /* 无模型不影响本测 */
  }
  const ws = path.join(root, "proj");
  fs.mkdirSync(ws, { recursive: true });
  kernel.handle("project.setRoot", { root: ws });
  const envBlocked =
    "【完成有保留】报告已出。核对清单：- [过] A1（报告存在）- [未过] A2（9222 被别的进程占用，8 个功能面 7 个 BLOCKED_ENV）";
  kernel.memberChatFn = async () => ({
    content: "",
    toolCalls: [tc("1", "submit_report", { say: "开工交回", text: envBlocked, evidence: [] })],
    promptTokens: 10,
    completionTokens: 5,
  });
  const brief = "【目标】实测应用\n【完成标准】有结论\n【材料与位置】工作区\n【限制】只动工作区";
  const runOnce = async (reworkTaskId) => {
    const res = kernel.runTool("assign_task", { teamId: "t1", member: "林工", brief, deadline: "30 分钟", ...(reworkTaskId ? { reworkTaskId } : {}) });
    const id = (String(res).match(/任务 ID：(task-[a-z0-9-]+)/) || [])[1];
    if (!id) return null;
    const plan = kernel.handle("session.snapshot").board.decisions.find((d) => d.kind === "plan" && d.jobId === id);
    if (plan) kernel.handle("decision.resolve", { id: plan.id, action: "start" });
    const s2 = Date.now();
    while (Date.now() - s2 < 8000) {
      if (!kernel.memberRuns.has(id) && ["in_review", "done", "blocked", "canceled"].includes(tasks.get(id)?.status)) break;
      await new Promise((rr) => setTimeout(rr, 40));
    }
    await new Promise((rr) => setTimeout(rr, 80));
    return id;
  };
  const id = await runOnce();
  assert.ok(id, "首次派单应成功");
  await runOnce(id);
  const rec = tasks.get(id);
  assert.ok((rec?.blockerHistory?.length ?? 0) >= 2, "两次环境受阻应累计卡点：" + JSON.stringify(rec?.blockerHistory));
  await kernel.dispose();
});

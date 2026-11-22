/**
 * 巡检路径收敛（2026-11-20 打磨「多巡检路径冗余」）。
 *
 * 要证明的收敛点：成员「静默超时」只由 **supervisorTick 这一个入口**处置，
 * 秒级探针 probeTick 不再自建一套节流、也不再多发一次无效的 requestHeartbeat——
 * 它发现静默成员时，统一交给 supervisorTick。
 *
 * 为什么原来 probeTick 那条是空转：collectHeartbeatFacts 只收「不在跑」的单，
 * 正在跑但静默的成员不在任何事实集合里 → requestHeartbeat 走到 heartbeatIsEmpty 直接返回。
 * 这个测试同时守住「不再回退成两套路径」。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-conv-"));

function setup() {
  const root = tmp();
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
  const teams = new TeamStore(root);
  teams.createTeam("t1", "巡检队");
  teams.writeMember("t1", {
    name: "林工",
    role: "数据整理员",
    goal: "出结果",
    boundaries: ["只动工作区"],
    tools: ["read_file", "write_file"],
    model: "test-model",
    limits: { maxTurns: 6, budgetTokens: 100000, wallClockMin: 10 },
    outputContract: { deliverable: "r.md", evidence: ["文件"], acceptance: ["可对账"] },
    escalateWhen: "卡住",
    body: "",
  });
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false, supervisor: true, heartbeat: true });
  return { root, kernel };
}

const tc = (id, name, args) => ({ id, name, arguments: JSON.stringify(args) });

// 工单 ID 系统生成（派生单追踪改造）：taskId 参数只是标签，返回系统回报的真 ID
function start(kernel, taskId = "task-1") {
  const out = String(kernel.runTool("assign_task", { teamId: "t1", taskId, member: "林工", brief: `【目标】完成 ${taskId}\n【完成标准】产出结果\n【材料与位置】工作区\n【限制】只处理本单`, deadline: "30 分钟" }));
  const m = out.match(/任务 ID：(task-[A-Za-z0-9-]+)/);
  assert.ok(m, `派单要回报系统生成的任务 ID：${out.slice(0, 160)}`);
  const id = m[1];
  const plan = kernel.handle("session.snapshot").board.decisions.find((d) => d.kind === "plan" && d.jobId === id);
  assert.ok(plan, `应有 ${id} 的契约`);
  kernel.handle("decision.resolve", { id: plan.id, action: "start" });
  return id;
}

async function until(fn, ms = 6000, label = "条件") {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.fail(`等待超时：${label}`);
}

test("收敛：静默成员由 supervisorTick 单一入口处置，探针不再走无效的 heartbeat 唤醒", async () => {
  const { kernel } = setup();
  try {
    await kernel.init();
    // 让成员停在"在跑但静默"：本测试只验证路径收敛，不真跑模型——用一个永不 resolve 的占位 run
    let release;
    kernel.memberChatFn = () => new Promise((res) => { release = res; });
    const id1 = start(kernel);
    await until(() => kernel.runningTaskIds().includes(id1), 5000, "成员进入在跑集合");

    // 记录 supervisorTick 被调用次数（探针命中应转交给它）
    let supervisorCalls = 0;
    const realSupervisor = kernel.supervisorTick.bind(kernel);
    kernel.supervisorTick = () => { supervisorCalls += 1; realSupervisor(); };

    // 记录 requestHeartbeat（收敛后探针不应再对它发 member_silent）
    const reasons = [];
    const realHB = kernel.requestHeartbeat.bind(kernel);
    kernel.requestHeartbeat = (reason) => { reasons.push(reason); return realHB(reason); };

    // 把成员推到静默超时（stepAt 拉到 120s 之前），清掉探针 5 分钟窗口
    kernel.memberStepAt.set(id1, Date.now() - 240_000);
    kernel.silentNoted.delete(id1);
    kernel.probeTick();

    assert.ok(supervisorCalls >= 1, "静默成员应交给 supervisorTick 处置");
    assert.ok(!reasons.includes("member_silent"), "探针不应再自建一套 member_silent 心跳唤醒（那是空转）");

    release?.({
      content: "",
      toolCalls: [tc("s-1", "write_file", { path: "step.md", content: "…" })],
      promptTokens: 1,
      completionTokens: 1,
    });
  } finally {
    await kernel.dispose();
  }
});

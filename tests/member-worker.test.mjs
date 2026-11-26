/**
 * 成员执行子进程（P1-#10）真路径测试：
 *  - E2E：真 worker 跑 runMemberTask + 本地 mock SSE 模型，write_file/submit_report 全链路；
 *  - abort：模型慢响应时中止，交回 aborted 结果；
 *  - 崩溃诚实：ready 后未 done 即退出 → result 拒绝（绝不静默成功）；
 *  - ready 超时：started 拒绝（调用方可安全降级进程内）。
 * 进程内路径（测试注入 chatFn / NODE_TEST_CONTEXT）的回归由既有成员测试覆盖。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startMemberWorker } from "../dist/main/member-host.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const workerEntry = path.join(repo, "agent", "member-worker.mjs");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-mw-"));

function sse(res, obj) {
  res.write("data: " + JSON.stringify(obj) + "\n\n");
}
const toolCall = (id, name, args) => ({
  choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }],
});

/** mock 模型：按调用次序返回脚本帧（tool_calls 或纯文本） */
async function mockModel(steps, { delayMs = 0 } = {}) {
  let calls = 0;
  const server = http.createServer((req, res) => {
    const step = steps[Math.min(calls, steps.length - 1)];
    calls += 1;
    const send = () => {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      sse(res, { choices: [{ delta: { role: "assistant" } }] });
      if (step.tool) sse(res, toolCall(step.tool.id, step.tool.name, step.tool.args));
      else sse(res, { choices: [{ delta: { content: step.text ?? "完成" } }] });
      sse(res, { choices: [{ delta: {}, finish_reason: step.tool ? "tool_calls" : "stop" }] });
      sse(res, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } });
      res.write("data: [DONE]\n\n");
      res.end();
    };
    if (delayMs) setTimeout(send, delayMs);
    else send();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { baseUrl: "http://127.0.0.1:" + server.address().port + "/v1", calls: () => calls, close: () => new Promise((r) => server.close(() => r())) };
}

const profile = {
  name: "测试员", role: "勘察", goal: "查清并落盘", boundaries: ["只动工作区"],
  tools: ["read_file", "write_file", "list_dir"], model: "m",
  limits: { maxTurns: 4, budgetTokens: 50000, wallClockMin: 5 },
  outputContract: { deliverable: "report.md", evidence: ["产物"], acceptance: ["文件存在"] },
  escalateWhen: "", body: "",
};

function baseInput(workdir, baseUrl) {
  return {
    profile, brief: "【目标】写报告\n【完成标准】report.md 存在\n【材料与位置】工作区\n【限制】只读不改源",
    tools: ["read_file", "write_file", "list_dir", "submit_report"],
    workdir, taskId: "task-mw-test", dataRoot: workdir,
    model: { baseUrl, apiKey: "k", model: "m" },
    readRoots: [], writableRoots: [], outboundAllowed: false,
    sandboxVerdict: null,
    bridges: { office: false, browser: false, kb: false, apps: false },
  };
}
const noopHandlers = (events = [], rpcLog = []) => ({
  onEvent: (ev) => events.push(ev),
  onAudit: () => {}, onToolCall: () => {}, onBeforeWrite: () => {}, onDegraded: () => {},
  rpc: async (method, args) => {
    rpcLog.push({ method, args });
    if (method === "beforeCommand") return { ok: true };
    if (method === "message") return "已记录。";
    throw new Error("未装配的桥: " + method);
  },
  env: () => ({ readRoots: [], writableRoots: [], outboundAllowed: false }),
});

test("E2E：真 worker 跑完整成员循环（write_file → submit_report），事件回传、文件真落盘", async () => {
  const workdir = tmp();
  const srv = await mockModel([
    { tool: { id: "c1", name: "write_file", args: { path: "report.md", content: "# 结论\n三条" } } },
    { tool: { id: "c2", name: "submit_report", args: { say: "任务清楚了，我准备开工交回结果", text: "【完成】报告写好了", evidence: ["report.md"], deliverables: ["report.md"] } } },
    { text: "收尾" },
  ]);
  const events = [];
  try {
    const handle = startMemberWorker({ workerEntry, input: baseInput(workdir, srv.baseUrl), handlers: noopHandlers(events), readyTimeoutMs: 15000 });
    await handle.started;
    const result = await handle.result;
    assert.equal(result.status, "reported", JSON.stringify(result));
    assert.match(result.report, /报告写好了/);
    assert.ok(result.deliverables.includes("report.md"), "交付物要交回");
    assert.ok(fs.existsSync(path.join(workdir, "report.md")), "文件真落在工作区（子进程写的）");
    assert.ok(events.some((e) => e.kind === "tool"), "工具事件要回传主进程");
    assert.ok(srv.calls() >= 2, "模型真被调了至少两轮");
  } finally {
    await srv.close();
    fs.rmSync(workdir, { recursive: true, force: true });
  }
});

test("abort：模型慢响应时中止，交回 aborted 结果（不挂死）", async () => {
  const workdir = tmp();
  const srv = await mockModel([{ text: "慢" }], { delayMs: 8000 });
  try {
    const handle = startMemberWorker({ workerEntry, input: baseInput(workdir, srv.baseUrl), handlers: noopHandlers(), readyTimeoutMs: 15000 });
    await handle.started;
    setTimeout(() => handle.abort(), 300);
    const result = await handle.result;
    assert.equal(result.status, "aborted", JSON.stringify(result));
  } finally {
    await srv.close();
    fs.rmSync(workdir, { recursive: true, force: true });
  }
});

test("崩溃诚实：ready 后未交 done 即退出 → result 拒绝，不静默成功", async () => {
  const dir = tmp();
  const fake = path.join(dir, "crash-worker.mjs");
  // 换行用 fromCharCode 构造：避免测试源码→夹具文件两层转义把 \n 变成真换行（夹具语法错误）
  fs.writeFileSync(fake, 'process.stdout.write(JSON.stringify({t:"ready"})+String.fromCharCode(10));setTimeout(()=>process.exit(3),100);setInterval(()=>{},1000);');
  const handle = startMemberWorker({ workerEntry: fake, input: baseInput(dir, "http://127.0.0.1:1/v1"), handlers: noopHandlers(), readyTimeoutMs: 5000 });
  await handle.started;
  await assert.rejects(() => handle.result, /退出|exit/i);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("ready 超时：started 拒绝（未开跑，调用方可安全降级进程内）", async () => {
  const dir = tmp();
  const fake = path.join(dir, "silent-worker.mjs");
  fs.writeFileSync(fake, "process.stdin.resume();setInterval(()=>{},1000);");
  const handle = startMemberWorker({ workerEntry: fake, input: baseInput(dir, "http://127.0.0.1:1/v1"), handlers: noopHandlers(), readyTimeoutMs: 300 });
  await assert.rejects(() => handle.started, /启动超时/);
  handle.kill();
  fs.rmSync(dir, { recursive: true, force: true });
});
// 内核级集成：真派单链路走子进程（LYNN_MEMBER_INPROC=0 显式强制，CI runner 下也测得到 worker 路径）。
// mock 模型 + 真 worker + 真 Toolkit：assign → 子进程写文件 → submit_report → in_review。
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";
import { TaskStore } from "../dist/main/task-store.js";

test("内核派单走子进程：assign → worker 写文件 → 回报进 in_review（生产路径）", async () => {
  // realpath.native 取长路径：Windows 8.3 短路径（TMP-RU~1）会被沙箱/权限模型按不同字符串比对（l1-sandbox 头注同款坑）
  const root = fs.realpathSync.native(tmp());
  const workdir = fs.realpathSync.native(tmp());
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({
    model: { provider: "t", baseUrl: "http://127.0.0.1:1/v1", model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
    prefs: { autoStart: true },
  }), "utf-8");
  const teams = new TeamStore(root);
  teams.createTeam("t1", "测试队");
  teams.writeMember("t1", { ...profile, tools: ["read_file", "write_file", "list_dir"] });
  const srv = await mockModel([
    { tool: { id: "c1", name: "write_file", args: { path: "report.md", content: "# 结论\nworker 写的" } } },
    { tool: { id: "c2", name: "submit_report", args: { say: "任务清楚了，我准备开工交回结果", text: "【完成】worker 交活", evidence: ["report.md"], deliverables: ["report.md"] } } },
    { text: "收尾" },
  ]);
  // 模型端点指向 mock：派单用 activeModelConfig，改 settings 的 baseUrl
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({
    model: { provider: "t", baseUrl: srv.baseUrl, model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
    prefs: { autoStart: true },
  }), "utf-8");
  const prev = process.env.LYNN_MEMBER_INPROC;
  process.env.LYNN_MEMBER_INPROC = "0";
  const k = new Kernel(root);
  try {
    await k.init();
    const out = String(k.runTool("assign_task", {
      teamId: "t1", member: "测试员",
      brief: "【目标】写报告\n【完成标准】report.md 存在且有结论\n【材料与位置】" + workdir + "\n【限制】只动工作区",
      workspace: workdir, deadline: "10 分钟",
    }));
    const m = out.match(/任务 ID：([A-Za-z0-9_-]+)/);
    assert.ok(m, out.slice(0, 200));
    const taskId = m[1];
    const tasks = new TaskStore(root);
    // 等回报进 in_review（worker 可能几百毫秒就跑完，句柄是瞬态的——用日志锚点断言路径）
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const st = tasks.get(taskId)?.status;
      if (st === "in_review" || st === "done" || st === "blocked") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const log = fs.readFileSync(path.join(root, "logs", "agent.log"), "utf-8");
    assert.match(log, /member_worker_start/, "派单应走子进程（member_worker_start 日志锚点）");
    assert.doesNotMatch(log, /member_worker_fallback/, "不应降级进程内");
    const rec = tasks.get(taskId);
    assert.ok(rec.status === "in_review" || rec.status === "done", "回报要进待审/完成，实际 " + rec.status);
    assert.ok(fs.existsSync(path.join(workdir, "report.md")), "子进程真把文件写进工作区");
    assert.match(fs.readFileSync(path.join(workdir, "report.md"), "utf-8"), /worker 写的/);
  } finally {
    await k.dispose();
    if (prev === undefined) delete process.env.LYNN_MEMBER_INPROC;
    else process.env.LYNN_MEMBER_INPROC = prev;
    await srv.close();
    // worker 进程树收尾是异步的（taskkill）+ Windows 扫描可能短暂持文件：
    // 等一下再清，清不掉就留给 OS（tmp 目录本就是 ephemeral，不影响断言）。
    await new Promise((r) => setTimeout(r, 600));
    for (const d of [root, workdir]) {
      try {
        fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch {
        /* 留给 OS 清理 */
      }
    }
  }
});


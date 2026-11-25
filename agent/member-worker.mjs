/**
 * 成员执行子进程入口（P1-#10，2026-11-22）。
 *
 * 零逻辑移植：直接跑 dist/main/member-runner.js 的 runMemberTask——成员循环、工具集、
 * 进度四格、回报纪律全部原样。本文件只做协议适配（见 src/main/member-protocol.ts）：
 *  - 回调 → NDJSON 事件回主进程；
 *  - 审批/发言/office/browser/kb/apps 单例桥 → RPC 回主进程执行（凭据不出主进程）；
 *  - readRoots/writableRoots/outbound → 缓存值，主进程 env 推送刷新；
 *  - inbox → 主进程推送，runMemberTask 每轮 drain（催办不杀进程）；
 *  - abort → AbortController，模型流与工具轮尽快收尾。
 *
 * 运行形态：ELECTRON_RUN_AS_NODE（L1 worker 同款），由 member-host.ts spawn。
 * apiKey 只经进程内存 IPC 传入，不落盘、不进日志。
 */
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, "..", "dist", "main");
const imp = (name) => import(pathToFileURL(path.join(dist, name)).href);

const mr = await imp("member-runner.js");
const runMemberTask = mr.runMemberTask ?? mr.default?.runMemberTask;
const rl = await imp("rpc-lines.js");
const drainUtf8Lines = rl.drainUtf8Lines ?? rl.default?.drainUtf8Lines;
const sb = await imp("sandbox.js");
const runInSandbox = sb.runInSandbox ?? sb.default?.runInSandbox;

const send = (msg) => {
  process.stdout.write(JSON.stringify(msg) + "\n");
};

let buffer = Buffer.alloc(0);
let callId = 0;
const pending = new Map();
const inbox = [];
const env = { readRoots: [], writableRoots: [], outboundAllowed: false };
let controller = null;
let started = false;

const rpc = (method, args) =>
  new Promise((resolve, reject) => {
    const id = ++callId;
    pending.set(id, { resolve, reject });
    send({ t: "rpc", callId: id, method, args });
  });

async function start(input) {
  started = true;
  controller = new AbortController();
  env.readRoots = input.readRoots ?? [];
  env.writableRoots = input.writableRoots ?? [];
  env.outboundAllowed = input.outboundAllowed === true;

  // 单例桥代理：存在性由主进程声明，方法一律 RPC 回主进程（凭据/单例都在那边）
  const bridges = {};
  if (input.bridges?.office) {
    bridges.office = {
      read: (file) => rpc("office.read", [file]),
      write: (file, table) => rpc("office.write", [file, table]),
    };
  }
  if (input.bridges?.browser) {
    bridges.browser = {
      navigate: (url) => rpc("browser.navigate", [url]),
      snapshot: () => rpc("browser.snapshot", []),
      click: (target) => rpc("browser.click", [target]),
      fill: (target, value) => rpc("browser.fill", [target, value]),
      extract: (kind, selector) => rpc("browser.extract", [kind, selector]),
      close: () => rpc("browser.close", []),
    };
  }
  if (input.bridges?.kb) {
    bridges.kb = { add: (name, markdown) => rpc("kb.add", [name, markdown]) };
  }
  if (input.bridges?.apps) {
    bridges.apps = {
      request: (i) => rpc("apps.request", [i]),
      ssh: (i) => rpc("apps.ssh", [i]),
    };
  }

  const sandbox = input.sandboxVerdict
    ? {
        verdict: () => input.sandboxVerdict,
        run: (command, o) =>
          runInSandbox(command, {
            timeoutMs: o.timeoutMs,
            memoryMb: 2048,
            processes: 64,
            cwd: o.cwd,
            env: o.env,
            dataRoot: input.dataRoot,
            signal: o.signal,
            // 小 E：出站限速缓解（非断网），未授权网络的单
            throttleNetwork: input.throttleNetwork,
          }),
      }
    : undefined;

  try {
    const result = await runMemberTask({
      profile: input.profile,
      brief: input.brief,
      deadline: input.deadline,
      tools: input.tools,
      maxTurns: input.maxTurns,
      budgetMinutes: input.budgetMinutes,
      forbidden: input.forbidden,
      priority: input.priority,
      mode: input.mode,
      lessons: input.lessons,
      focus: input.focus,
      workdir: input.workdir,
      taskId: input.taskId,
      dataRoot: input.dataRoot,
      journalPath: input.journalPath,
      hardDeadline: input.hardDeadline,
      graceMs: input.graceMs,
      projectName: input.projectName,
      scratchDir: input.scratchDir,
      model: input.model,
      runStartedAt: input.runStartedAt,
      skills: input.skills,
      writingRules: input.writingRules,
      lazyTools: input.lazyTools,
      readRoots: () => env.readRoots,
      writableRoots: () => env.writableRoots,
      outboundAllowed: () => env.outboundAllowed,
      autoDeleteInWorkspace: () => false,
      onBeforeCommand: (cmd) => rpc("beforeCommand", [cmd]),
      signal: controller.signal,
      inbox,
      sandbox,
      onSandboxDegraded: (reason) => send({ t: "degraded", reason }),
      onEvent: (ev) => send({ t: "event", ev }),
      onAudit: (ev) => send({ t: "audit", ev }),
      onToolCall: (ev) => send({ t: "toolcall", ev }),
      onBeforeWrite: (rel, full, existed) => send({ t: "beforewrite", rel, full, existed }),
      onMessage: (post) => rpc("message", [post]),
      onPermissionRequest: (req) => rpc("permission.request", [req]),
      ...bridges,
    });
    send({ t: "done", result });
  } catch (e) {
    send({ t: "fatal", error: String(e?.message ?? e) });
  }
}

function handle(msg) {
  if (msg.t === "run") {
    if (!started) void start(msg.input);
    return;
  }
  if (msg.t === "reply") {
    const p = pending.get(msg.callId);
    if (!p) return;
    pending.delete(msg.callId);
    if (msg.ok) p.resolve(msg.value);
    else p.reject(new Error(msg.error ?? "RPC 失败"));
    return;
  }
  if (msg.t === "abort") {
    controller?.abort();
    return;
  }
  if (msg.t === "inbox") {
    if (Array.isArray(msg.notes)) inbox.push(...msg.notes.map(String));
    return;
  }
  if (msg.t === "env") {
    if (Array.isArray(msg.readRoots)) env.readRoots = msg.readRoots;
    if (Array.isArray(msg.writableRoots)) env.writableRoots = msg.writableRoots;
    if (typeof msg.outboundAllowed === "boolean") env.outboundAllowed = msg.outboundAllowed;
  }
}

process.stdin.on("data", (chunk) => {
  let drained;
  try {
    drained = drainUtf8Lines(buffer, chunk);
  } catch (e) {
    send({ t: "fatal", error: "stdin 半行缓冲超限：" + String(e?.message ?? e) });
    return;
  }
  buffer = drained.rest;
  for (const line of drained.lines) {
    if (!line.trim()) continue;
    try {
      handle(JSON.parse(line));
    } catch (e) {
      send({ t: "fatal", error: "帧处理失败：" + String(e?.message ?? e) });
    }
  }
});
process.stdin.resume();
process.on("uncaughtException", (e) => {
  send({ t: "fatal", error: "uncaught: " + String(e?.message ?? e) });
});
process.on("unhandledRejection", (e) => {
  send({ t: "fatal", error: "unhandled: " + String(e?.message ?? e) });
});

send({ t: "ready" });

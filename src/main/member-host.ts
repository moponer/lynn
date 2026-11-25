/**
 * 成员执行子进程宿主（P1-#10，2026-11-22）：主进程侧的传输胶水。
 *
 * 与 pi-rpc-host 同纪律：不定义业务语义——runMemberTask 原样在子进程跑，
 * 这里只管 NDJSON 帧（rpc-lines 同款 UTF-8 安全切分 + 1MB 半行闸）、RPC 配对、
 * ready 握手、进程树回收、孤儿标记。业务回调经 handlers 回到内核既有闭包。
 *
 * 降级安全网：**started 拒绝 = 还没开跑**（spawn 失败/ready 超时），调用方可安全
 * 回落进程内重跑；result 在 started 之后拒绝 = 已经跑过，**绝不重跑**（副作用可能已发生），
 * 如实报错走既有崩溃卡路径。
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { killProcessTree } from "./process-tree";
import { clearWorkerMarker, writeWorkerMarker } from "./agent-orphans";
import { drainUtf8Lines } from "./rpc-lines";
import type { MemberRunResult } from "./member-runner";
import type { MemberWorkerIn, WorkerMemberInput } from "./member-protocol";
import { buildRunJournalFallback, readRunJournalTail } from "./run-journal";

export interface MemberWorkerHandlers {
  onEvent: (ev: { kind: "tool" | "tool-start" | "note" | "turn"; text: string; progress?: number }) => void;
  onAudit: (ev: { kind: string; command: string; why?: string; cwd: string }) => void;
  onToolCall: (ev: { name: string; args: string; outcome: string; ok: boolean; ms: number }) => void;
  onBeforeWrite: (rel: string, full: string, existed: boolean) => void;
  onDegraded: (reason: string) => void;
  /** 审批/发言/单例桥：子进程 RPC 回到主进程既有实现（凭据不出主进程） */
  rpc: (method: string, args: unknown[]) => Promise<unknown>;
  /** live 授权快照（env 推送时现取） */
  env: () => { readRoots: string[]; writableRoots: string[]; outboundAllowed: boolean };
}

export interface MemberWorkerHandle {
  /** ready 握手 + run 已下发；拒绝 = 未开跑，可安全降级进程内 */
  started: Promise<void>;
  result: Promise<MemberRunResult>;
  abort: () => void;
  pushInbox: (notes: string[]) => void;
  refreshEnv: () => void;
  kill: () => void;
}

const READY_TIMEOUT_MS = 20_000;
const STDERR_CAP = 200_000;

/**
 * 崩溃兜底（P1，2026-11-26）：从 run journal 尾部组「未完成但已确认」结果。
 * status=error + report 非空 + crashed=true；没有 journal/没有本次 run 的记录 → null，
 * 调用方保持原崩溃路径（不伪造回报）。
 *
 * 同一 task 的重派会追加到同一份 run.jsonl，所以按 runStartedAt 过滤，只认本次执行。
 */
export function buildMemberCrashFallback(
  input: Pick<WorkerMemberInput, "journalPath" | "runStartedAt" | "taskId">,
  error: Error,
): MemberRunResult | null {
  if (!input.journalPath) return null;
  try {
    const startedAt = input.runStartedAt ?? 0;
    const all = readRunJournalTail(input.journalPath, 500);
    const mine = startedAt
      ? all.filter((entry) => {
          const t = Date.parse(entry.at);
          return !Number.isFinite(t) || t >= startedAt - 1_000;
        })
      : all;
    const fb = buildRunJournalFallback(mine, { reason: error.message, taskId: input.taskId });
    if (!fb) return null;
    return {
      status: "error",
      report: fb.report,
      evidence: [],
      deliverables: [],
      turns: fb.turns,
      promptTokens: fb.usage.prompt,
      completionTokens: fb.usage.completion,
      cacheReadTokens: fb.usage.cacheRead,
      cacheWriteTokens: fb.usage.cacheWrite,
      producedFiles: fb.producedFiles,
      facts: [],
      error: error.message,
      crashed: true,
    };
  } catch {
    return null;
  }
}

export function startMemberWorker(opts: {
  workerEntry: string;
  input: WorkerMemberInput;
  handlers: MemberWorkerHandlers;
  markerDir?: string;
  execPath?: string;
  /** ready 握手超时（测试可调小；默认 20s——冷启动加载 dist 模块需要时间） */
  readyTimeoutMs?: number;
}): MemberWorkerHandle {
  const { handlers, input } = opts;
  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(opts.execPath ?? process.execPath, [opts.workerEntry], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    }) as ChildProcessWithoutNullStreams;
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    return {
      started: Promise.reject(err),
      result: Promise.reject(err),
      abort: () => undefined,
      pushInbox: () => undefined,
      refreshEnv: () => undefined,
      kill: () => undefined,
    };
  }
  if (opts.markerDir && child.pid !== undefined) {
    writeWorkerMarker(opts.markerDir, { pid: child.pid, entry: opts.workerEntry, startedAt: new Date().toISOString() });
  }

  let stderr = "";
  let buffer: Buffer = Buffer.alloc(0);
  let ready = false;
  let settled = false;
  let aborted = false;
  let resolveStarted!: () => void;
  let rejectStarted!: (e: Error) => void;
  let resolveResult!: (r: MemberRunResult) => void;
  let rejectResult!: (e: Error) => void;
  const started = new Promise<void>((res, rej) => {
    resolveStarted = res;
    rejectStarted = rej;
  });
  const result = new Promise<MemberRunResult>((res, rej) => {
    resolveResult = res;
    rejectResult = rej;
  });
  // started 拒绝必须被消费方接住；result 同理。挂空 catch 防 unhandledRejection 炸壳，
  // 真实错误仍由调用方 await 时拿到（promise 拒绝状态不变）。
  started.catch(() => undefined);
  result.catch(() => undefined);

  const send = (msg: Record<string, unknown>) => {
    if (!child.stdin.destroyed) child.stdin.write(JSON.stringify(msg) + "\n");
  };
  const cleanup = () => {
    if (opts.markerDir && child.pid !== undefined) clearWorkerMarker(opts.markerDir, child.pid);
    if (child.pid !== undefined) void killProcessTree(child.pid).catch(() => undefined);
  };
  const readyTimeoutMs = opts.readyTimeoutMs ?? READY_TIMEOUT_MS;
  const readyTimer = setTimeout(() => {
    if (ready || settled) return;
    settled = true;
    const e = new Error(`成员子进程启动超时（${readyTimeoutMs}ms）${stderr ? "：" + stderr.slice(-300) : ""}`);
    rejectStarted(e);
    rejectResult(e);
    cleanup();
  }, readyTimeoutMs);

  const fail = (e: Error) => {
    if (settled) return;
    settled = true;
    clearTimeout(readyTimer);
    if (!ready) rejectStarted(e);
    rejectResult(e);
    cleanup();
  };

  /**
   * 崩溃兜底（P1，2026-11-26）：worker fatal / 异常退出时，用 run journal 尾部
   * 组「未完成但已确认」的回报（status=error + report 非空 + crashed=true）。
   * 没有 journal（没开跑 / 旧调用方 / 一开始就崩）→ null，保持原崩溃路径。
   */
  const crashFallback = (e: Error): MemberRunResult | null => buildMemberCrashFallback(input, e);

  const failOrFallback = (e: Error) => {
    if (settled) return;
    const fb = crashFallback(e);
    if (fb) {
      settled = true;
      clearTimeout(readyTimer);
      resolveResult(fb);
      cleanup();
      return;
    }
    fail(e);
  };

  child.stderr.on("data", (c: Buffer) => {
    stderr = (stderr + c.toString("utf8")).slice(-STDERR_CAP);
  });
  child.stdin.on("error", () => undefined); // EPIPE：进程已死，exit 事件会收尾
  child.once("error", (e) => failOrFallback(e instanceof Error ? e : new Error(String(e))));
  child.once("exit", (code, signal) => {
    if (settled) return;
    failOrFallback(new Error(`成员子进程退出（code ${code ?? "unknown"}${signal ? ", " + signal : ""}）${stderr ? "：" + stderr.slice(-300) : ""}`));
  });

  child.stdout.on("data", (chunk: Buffer) => {
    let drained: { rest: Buffer; lines: string[] };
    try {
      drained = drainUtf8Lines(buffer, chunk);
    } catch (e) {
      fail(e instanceof Error ? e : new Error(String(e)));
      return;
    }
    buffer = drained.rest;
    for (const line of drained.lines) {
      if (!line.trim()) continue;
      let msg: MemberWorkerIn;
      try {
        msg = JSON.parse(line) as MemberWorkerIn;
      } catch {
        continue; // 坏帧跳过（与 pi-rpc-host 同纪律）
      }
      switch (msg.t) {
        case "ready":
          ready = true;
          clearTimeout(readyTimer);
          send({ t: "run", input });
          if (aborted) send({ t: "abort" });
          resolveStarted();
          break;
        case "event":
          handlers.onEvent(msg.ev);
          break;
        case "audit":
          handlers.onAudit(msg.ev);
          break;
        case "toolcall":
          handlers.onToolCall(msg.ev);
          break;
        case "beforewrite":
          handlers.onBeforeWrite(msg.rel, msg.full, msg.existed);
          break;
        case "degraded":
          handlers.onDegraded(msg.reason);
          break;
        case "rpc": {
          const { callId, method, args } = msg;
          handlers
            .rpc(method, args)
            .then((value) => send({ t: "reply", callId, ok: true, value }))
            .catch((e) => send({ t: "reply", callId, ok: false, error: e instanceof Error ? e.message : String(e) }));
          break;
        }
        case "done":
          if (settled) break;
          settled = true;
          clearTimeout(readyTimer);
          resolveResult(msg.result as MemberRunResult);
          cleanup();
          break;
        case "fatal":
          failOrFallback(new Error(msg.error));
          break;
      }
    }
  });

  return {
    started,
    result,
    abort: () => {
      aborted = true;
      if (ready) send({ t: "abort" });
    },
    pushInbox: (notes) => {
      if (notes.length) send({ t: "inbox", notes });
    },
    refreshEnv: () => send({ t: "env", ...handlers.env() }),
    kill: () => {
      if (!settled) {
        settled = true;
        clearTimeout(readyTimer);
        rejectResult(new Error("成员子进程被内核收尾停止"));
      }
      cleanup();
    },
  };
}

/**
 * 运行台账（P0，2026-11-25）：把"在办什么、到哪一步、下一步做什么"从工单里聚合出来，
 * 每轮以一段紧凑文本注入根 agent 的当轮消息尾部（**不进 system prompt**）。
 *
 * 为什么需要它（实机复盘）：
 *  - 压缩后根 agent 只剩摘要，"目标 / 在办单 / 已否决方案"经常丢，于是反复 check_progress、重复派单；
 *  - 工单状态分散在 task.json / run / stage，模型没有"一眼看全"的入口；
 *  - check_progress 是逐单查询，压缩后连 taskId 都想不起来。
 *
 * 设计约束：
 *  - 纯函数：buildLedgerView / renderLedgerBrief 不碰 IO，可 golden 测；
 *  - 只读聚合：权威事实仍在 task/run/stage，ledger 只是视图 + 极少量决策记录；
 *  - 预算：紧凑版 ≤1200 字符（约 300 tokens），完整版 ≤4000；超出截断并提示 read_ledger；
 *  - 空群不注入：没有在办单也没有目标时返回空串，避免每轮白付。
 */

import * as fs from "node:fs";
import { renameWithRetry } from "./fs-atomic";
import * as path from "node:path";
import type { TaskStatus } from "../shared/contract";
import type { TaskRecord } from "./task-store";

export const LEDGER_VERSION = 1 as const;
const COMPACT_MAX_CHARS = 1_200;
const FULL_MAX_CHARS = 4_000;
const DECISION_CAP = 50;
const RECENT_DONE_LIMIT = 3;

export interface LedgerDecision {
  at: string;
  /** 当时要决定什么（一句话） */
  question: string;
  /** 拍板结果 */
  decision: string;
  by: "user" | "lynn";
  /** 依据（打回理由 / 用户原话 / 证据） */
  evidence?: string;
}

export interface LedgerState {
  version: typeof LEDGER_VERSION;
  threadId: string;
  /** 本群的目标（一句话）；空 = 还没记录 */
  objective: string;
  decisions: LedgerDecision[];
  updatedAt: string;
}

export interface LedgerTaskView {
  id: string;
  title: string;
  member?: string;
  status: TaskStatus;
  blockedReason?: string;
  phase?: string;
  /** 第几次执行（run.attempt；老单按 1 算） */
  attempt: number;
  rejectRounds: number;
  evidence: { verified: number; total: number };
  acceptance: string[];
  lastReport?: string;
  reportState?: string;
  /** 本轮只重做的未过项（打回清单；没有打回时用成员结构化回报的 notDone） */
  notDone: string[];
  /** 成员结构化回报里的下一步（P1 v2） */
  nextSteps?: string[];
  /** 0–100（仅内存里的实时进度） */
  progress?: number;
  /** 阶段账摘要 */
  stage?: string;
  updatedAt: string;
}

export interface LedgerView {
  objective: string;
  tasks: LedgerTaskView[];
  decisions: LedgerDecision[];
  nextAction?: string;
  generatedAt: string;
}

export function emptyLedger(threadId = ""): LedgerState {
  return {
    version: LEDGER_VERSION,
    threadId,
    objective: "",
    decisions: [],
    updatedAt: new Date().toISOString(),
  };
}

export function readLedgerState(file: string, threadId: string): LedgerState {
  try {
    if (!fs.existsSync(file)) return emptyLedger(threadId);
    const raw = JSON.parse(fs.readFileSync(file, "utf-8")) as Partial<LedgerState>;
    const decisions = Array.isArray(raw.decisions)
      ? raw.decisions
          .filter((d): d is LedgerDecision => !!d && typeof d === "object" && typeof (d as LedgerDecision).decision === "string")
          .slice(-DECISION_CAP)
      : [];
    return {
      version: LEDGER_VERSION,
      threadId,
      objective: typeof raw.objective === "string" ? raw.objective.slice(0, 500) : "",
      decisions,
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
    };
  } catch {
    // 台账坏了不能阻塞对话：当空台账继续，下轮重建
    return emptyLedger(threadId);
  }
}

export function writeLedgerState(file: string, state: LedgerState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf-8");
  renameWithRetry(tmp, file);
}

/** 追加一条决策（同文去重；超上限丢最旧） */
export function appendLedgerDecision(state: LedgerState, d: Omit<LedgerDecision, "at"> & { at?: string }): LedgerState {
  const at = d.at ?? new Date().toISOString();
  const decision = d.decision.trim();
  if (!decision) return state;
  const last = state.decisions[state.decisions.length - 1];
  if (last && last.decision === decision && last.question === d.question) return state;
  const next: LedgerDecision = {
    at,
    question: d.question.trim().slice(0, 200),
    decision: decision.slice(0, 300),
    by: d.by,
    ...(d.evidence ? { evidence: d.evidence.slice(0, 300) } : {}),
  };
  return {
    ...state,
    decisions: [...state.decisions, next].slice(-DECISION_CAP),
    updatedAt: at,
  };
}

const STATUS_LABEL: Record<TaskStatus, string> = {
  backlog: "待受理",
  todo: "待派单",
  in_progress: "执行中",
  in_review: "待验收",
  blocked: "卡住",
  done: "已归档",
  canceled: "已取消",
};

const STATUS_RANK: Record<TaskStatus, number> = {
  blocked: 0,
  in_review: 1,
  in_progress: 2,
  todo: 3,
  backlog: 4,
  done: 8,
  canceled: 9,
};

const BLOCKED_LABEL: Record<string, string> = {
  user_stop: "用户停机",
  no_report: "成员没交回报",
  reject_limit: "打回达上限",
  same_blocker: "同一卡点重复",
  reconcile: "重启对账",
  crash: "执行进程崩了",
  member_stuck: "成员报缺料/受阻",
  model_error: "模型端点故障",
  timeout: "到硬截止",
};

function clip(text: string | undefined, max: number): string {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  return s.length <= max ? s : `${s.slice(0, max)}…`;
}

function isLive(status: TaskStatus): boolean {
  return status !== "done" && status !== "canceled";
}

/**
 * 从工单聚合出视图。threadId 省略时不过滤（测试/全局视图用）。
 * 没有在办单时，附最近 3 张已归档单，保证"刚做完什么"还看得见。
 */
export function buildLedgerView(input: {
  threadId?: string;
  tasks: readonly TaskRecord[];
  objective?: string;
  decisions?: readonly LedgerDecision[];
  progressOf?: (member: string) => number | undefined;
  stageOf?: (taskId: string) => string | undefined;
  now?: number;
}): LedgerView {
  const { threadId, tasks, objective = "", decisions = [], progressOf, stageOf } = input;
  const scoped = tasks.filter((t) => (threadId ? t.threadId === threadId : true));
  const live = scoped.filter((t) => isLive(t.status));
  const recentDone = scoped
    .filter((t) => t.status === "done")
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
    .slice(0, RECENT_DONE_LIMIT);
  const picked = live.length ? live : recentDone;

  const views = picked
    .slice()
    .sort((a, b) => {
      const rank = (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9);
      if (rank !== 0) return rank;
      return a.updatedAt < b.updatedAt ? 1 : -1;
    })
    .map((t) => {
      const run = t.run;
      const lastReport = run?.lastReport;
      return {
        id: t.id,
        title: t.title,
        ...(t.member ? { member: t.member } : {}),
        status: t.status,
        ...(t.blockedReason ? { blockedReason: t.blockedReason } : {}),
        ...(run?.phase ? { phase: run.phase } : {}),
        attempt: Math.max(1, run?.attempt ?? 1),
        rejectRounds: t.rejectRounds ?? 0,
        evidence: {
          verified: t.evidence.filter((e) => e.verified).length,
          total: t.evidence.length,
        },
        acceptance: t.acceptance ?? [],
        ...(lastReport ? { lastReport: clip(lastReport, 600) } : {}),
        ...(run?.reportState ? { reportState: run.reportState } : {}),
        notDone: t.reworkFocus?.items ?? run?.structured?.notDone ?? [],
        ...(run?.structured?.nextSteps?.length ? { nextSteps: run.structured.nextSteps.slice(0, 8) } : {}),
        ...(t.member && progressOf ? (() => {
          const p = progressOf(t.member);
          return p === undefined ? {} : { progress: Math.max(0, Math.min(100, Math.round(p))) };
        })() : {}),
        ...(stageOf ? (() => {
          const s = stageOf(t.id);
          return s ? { stage: clip(s, 60) } : {};
        })() : {}),
        updatedAt: t.updatedAt,
      } satisfies LedgerTaskView;
    });

  return {
    objective: clip(objective, 200),
    tasks: views,
    decisions: [...decisions].slice(-5),
    nextAction: deriveNextAction(views),
    generatedAt: new Date(input.now ?? Date.now()).toISOString(),
  };
}

function deriveNextAction(tasks: readonly LedgerTaskView[]): string | undefined {
  const blocked = tasks.find((t) => t.status === "blocked");
  if (blocked) {
    const why = blocked.blockedReason ? BLOCKED_LABEL[blocked.blockedReason] ?? blocked.blockedReason : "卡住";
    return `${blocked.id}「${clip(blocked.title, 18)}」${why}：补料 / 换人 / 关单，三选一`;
  }
  const review = tasks.find((t) => t.status === "in_review");
  if (review) return `验收 ${review.id}「${clip(review.title, 18)}」（有未过项就带 failedChecks 打回）`;
  const running = tasks.find((t) => t.status === "in_progress");
  if (running) return `等 ${running.member ?? "成员"} 的 ${running.id}；他在等答复就先 reply_member`;
  const todo = tasks.find((t) => t.status === "todo" || t.status === "backlog");
  if (todo) return `派单 ${todo.id}「${clip(todo.title, 18)}」`;
  return undefined;
}

function renderTaskLine(t: LedgerTaskView, full: boolean): string {
  const bits = [
    `- ${t.id} ${clip(t.title, full ? 40 : 24)}`,
    t.member ?? "风铃",
    STATUS_LABEL[t.status] ?? t.status,
    `第${t.attempt}次`,
    `证据${t.evidence.verified}/${t.evidence.total}`,
  ];
  if (t.progress !== undefined) bits.push(`${t.progress}%`);
  if (t.stage) bits.push(t.stage);
  if (t.status === "blocked" && t.blockedReason) bits.push(BLOCKED_LABEL[t.blockedReason] ?? t.blockedReason);
  if (t.lastReport) bits.push(clip(t.lastReport, full ? 120 : 50));
  const line = bits.join(" · ");
  if (!full) return line;
  const extra: string[] = [];
  if (t.acceptance.length) extra.push(`验收：${t.acceptance.map((a) => clip(a, 40)).join("；")}`);
  if (t.notDone.length) extra.push(`未过项：${t.notDone.map((a) => clip(a, 40)).join("；")}`);
  if (t.nextSteps?.length) extra.push(`下一步：${t.nextSteps.map((a) => clip(a, 40)).join("；")}`);
  return extra.length ? `${line}\n  ${extra.join("\n  ")}` : line;
}

/**
 * 渲染成给模型看的简报。空台账返回空串（调用方据此决定不注入）。
 * full=true 用于 read_ledger / 压缩后重锚：带验收点与最近决策。
 */
export function renderLedgerBrief(view: LedgerView, opts: { full?: boolean } = {}): string {
  const full = opts.full === true;
  if (!view.tasks.length && !view.objective) return "";
  const lines: string[] = [];
  lines.push(`【运行台账 · 目标】${view.objective || "（未记录，以在办单为准）"}`);
  if (!view.tasks.length) {
    lines.push("【在办】无（本群没有未结单）");
  } else {
    lines.push(`【在办 ${view.tasks.length}】`);
    for (const t of view.tasks.slice(0, full ? 20 : 6)) lines.push(renderTaskLine(t, full));
    if (view.tasks.length > (full ? 20 : 6)) lines.push(`…另有 ${view.tasks.length - (full ? 20 : 6)} 张，用 read_ledger 看全`);
  }
  if (full && view.decisions.length) {
    lines.push("【最近决策】");
    for (const d of view.decisions.slice(-5)) {
      lines.push(`- ${clip(d.question, 60)} → ${clip(d.decision, 120)}（${d.by === "user" ? "用户" : "风铃"}）`);
    }
  }
  if (view.nextAction) lines.push(`【下一步】${view.nextAction}`);
  const max = full ? FULL_MAX_CHARS : COMPACT_MAX_CHARS;
  let text = lines.join("\n");
  if (text.length > max) text = `${text.slice(0, max)}\n…（台账已截断，用 read_ledger 看全文）`;
  return text;
}

/** 工单列表（list_tasks 工具用）：只给"活着"的单，字段与简报一致但可机读 */
export function ledgerTasksJson(view: LedgerView): string {
  return JSON.stringify(
    {
      objective: view.objective,
      tasks: view.tasks.map((t) => ({
        id: t.id,
        title: t.title,
        member: t.member,
        status: t.status,
        phase: t.phase,
        attempt: t.attempt,
        rejectRounds: t.rejectRounds,
        evidence: t.evidence,
        progress: t.progress,
        stage: t.stage,
        lastReport: t.lastReport ? clip(t.lastReport, 200) : undefined,
        notDone: t.notDone.length ? t.notDone : undefined,
        nextSteps: t.nextSteps?.length ? t.nextSteps : undefined,
      })),
      nextAction: view.nextAction,
    },
    null,
    2,
  );
}

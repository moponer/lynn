// 统一 run 状态机（2026-11-24）。
//
// 之前一次成员执行的状态散在五处：
//   TaskStatus（工单七态）/ MemberRunResult.status / MemberReportState（四态）
//   / blockerHistory / reworkRounds（按 assignments 数）
// 结果：重派轮次会被验收员派单一起计数、断点恢复看不出"上一轮到底停在哪"、
// 同一件事在不同代码路径上有不同说法。
//
// 这里把"一次 run 走到哪"收成一个持久化状态（task.run）：
//   phase + attempt + 最近一次回报/事实/交付物
// 工单七态仍是权威的**业务状态**，run 状态是它的执行层投影；两者由内核在
// 同一批迁移点一起写，纯函数负责合法性校验，避免各写各的。

import type { AcceptanceCheck } from "./acceptance-contract";

export type RunPhase =
  | "idle"
  | "running"
  | "reported"
  | "verifying"
  | "rework"
  | "blocked"
  | "done"
  | "canceled"
  | "error";

export type RunReportState = "done" | "reserved" | "blocked" | "missing" | "plain";

/** 一条已确认事实（与 member-runner 的 MemberFact 结构一致，避免跨层依赖） */
export interface TaskFact {
  kind: "read" | "write";
  path: string;
  detail: string;
  at: number;
}

import type { MemberReportStructured } from "../shared/member-report";

export interface TaskRunState {
  phase: RunPhase;
  /** 这是第几次执行尝试（派单/续跑 +1；回报/验收不涨） */
  attempt: number;
  /** 最近一次成员回报的口径（四态；解析不出为 plain） */
  reportState?: RunReportState;
  /** 最近一次停下的原因（人话；打回/受阻/出错） */
  reason?: string;
  /** 最近一次回报正文（截断；重派/恢复时给下一轮看） */
  lastReport?: string;
  /** 结构化回报（P1）：notDone 用于打回清单，nextSteps 用于下一次派单 */
  structured?: MemberReportStructured;
  /** 本单跨轮累积的事实账本（重启后仍可用） */
  facts?: TaskFact[];
  /** 最近一次交的交付物（重派时别丢） */
  deliverables?: string[];
  /** 独立确认者的结构化核对表（A1/A2；验收前机器校验） */
  verification?: AcceptanceCheck[];
  updatedAt: string;
}

export function initialRunState(): TaskRunState {
  return { phase: "idle", attempt: 0, updatedAt: new Date().toISOString() };
}

export type RunEvent =
  | { type: "dispatch" }
  | { type: "resume" }
  | { type: "report"; reportState: RunReportState; lastReport?: string; facts?: TaskFact[]; deliverables?: string[]; structured?: MemberReportStructured }
  | { type: "verification"; verification: AcceptanceCheck[]; lastReport?: string }
  | { type: "verify" }
  | { type: "accept" }
  | { type: "reject"; reason?: string }
  | { type: "block"; reason?: string; reportState?: RunReportState }
  | { type: "error"; reason?: string }
  | { type: "cancel" };

const TERMINAL: RunPhase[] = ["done", "canceled"];

/**
 * 纯状态迁移：非法迁移直接抛错（早暴露 > 静默写成两种说法）。
 * 事实/交付物/回报在迁移中保留，除非事件显式给了新值。
 */
export function transitionRun(prev: TaskRunState | undefined, event: RunEvent): TaskRunState {
  const cur = prev ?? initialRunState();
  const at = new Date().toISOString();
  const keep = {
    ...(cur.facts?.length ? { facts: cur.facts } : {}),
    ...(cur.deliverables?.length ? { deliverables: cur.deliverables } : {}),
    ...(cur.lastReport ? { lastReport: cur.lastReport } : {}),
    ...(cur.reportState ? { reportState: cur.reportState } : {}),
    ...(cur.verification?.length ? { verification: cur.verification } : {}),
    // 结构化回报（P1）：后续 verify/accept/reject 不能把它冲掉
    ...(cur.structured ? { structured: cur.structured } : {}),
  };
  switch (event.type) {
    case "dispatch":
    case "resume":
      if (TERMINAL.includes(cur.phase)) {
        throw new Error(`run 已结束（${cur.phase}），不能再 ${event.type}`);
      }
      return { ...keep, phase: "running", attempt: cur.attempt + 1, updatedAt: at };
    case "report": {
      if (cur.phase !== "running" && cur.phase !== "reported") {
        throw new Error(`run 当前是 ${cur.phase}，不能登记回报`);
      }
      const stuck = event.reportState === "blocked" || event.reportState === "missing";
      return {
        ...keep,
        ...(event.facts?.length ? { facts: event.facts } : {}),
        ...(event.deliverables?.length ? { deliverables: event.deliverables } : {}),
        ...(event.lastReport ? { lastReport: event.lastReport.slice(0, 8000) } : {}),
        ...(event.structured ? { structured: event.structured } : {}),
        phase: stuck ? "blocked" : "reported",
        attempt: cur.attempt,
        reportState: event.reportState,
        updatedAt: at,
      };
    }
    case "verification":
      if (cur.phase !== "reported" && cur.phase !== "verifying") {
        throw new Error(`run 当前是 ${cur.phase}，不能登记验收核对表`);
      }
      return {
        ...keep,
        phase: "verifying",
        attempt: cur.attempt,
        verification: event.verification,
        ...(event.lastReport ? { lastReport: event.lastReport.slice(0, 8000) } : {}),
        updatedAt: at,
      };
    case "verify":
      if (cur.phase !== "reported") throw new Error(`run 当前是 ${cur.phase}，不能进入验收`);
      return { ...keep, phase: "verifying", attempt: cur.attempt, updatedAt: at };
    case "accept":
      if (cur.phase !== "reported" && cur.phase !== "verifying") {
        throw new Error(`run 当前是 ${cur.phase}，不能直接验收通过`);
      }
      return { ...keep, phase: "done", attempt: cur.attempt, updatedAt: at };
    case "reject":
      if (cur.phase !== "reported" && cur.phase !== "verifying") {
        throw new Error(`run 当前是 ${cur.phase}，不能打回`);
      }
      return {
        ...keep,
        phase: "rework",
        attempt: cur.attempt,
        ...(event.reason ? { reason: event.reason.slice(0, 500) } : {}),
        updatedAt: at,
      };
    case "block":
      if (TERMINAL.includes(cur.phase)) throw new Error(`run 已结束（${cur.phase}），不能再标受阻`);
      return {
        ...keep,
        phase: "blocked",
        attempt: cur.attempt,
        ...(event.reason ? { reason: event.reason.slice(0, 500) } : {}),
        ...(event.reportState ? { reportState: event.reportState } : {}),
        updatedAt: at,
      };
    case "error":
      return {
        ...keep,
        phase: "error",
        attempt: cur.attempt,
        ...(event.reason ? { reason: event.reason.slice(0, 500) } : {}),
        updatedAt: at,
      };
    case "cancel":
      return { ...keep, phase: "canceled", attempt: cur.attempt, updatedAt: at };
    default: {
      const neverEvent: never = event;
      throw new Error(`未知 run 事件：${JSON.stringify(neverEvent)}`);
    }
  }
}

/** 老单没有 run 字段时，从工单状态推一个视图（只读，不写盘） */
export function deriveRunView(input: {
  status: string;
  attempt?: number;
  reportState?: RunReportState;
  reason?: string;
}): TaskRunState {
  const attempt = input.attempt ?? 0;
  const base: TaskRunState = {
    phase: "idle",
    attempt,
    updatedAt: new Date().toISOString(),
    ...(input.reportState ? { reportState: input.reportState } : {}),
    ...(input.reason ? { reason: input.reason } : {}),
  };
  switch (input.status) {
    case "in_progress":
      return { ...base, phase: "running" };
    case "in_review":
      return { ...base, phase: input.reportState === "blocked" || input.reportState === "missing" ? "blocked" : "verifying" };
    case "blocked":
      return { ...base, phase: "blocked" };
    case "done":
      return { ...base, phase: "done" };
    case "canceled":
      return { ...base, phase: "canceled" };
    default:
      return base;
  }
}

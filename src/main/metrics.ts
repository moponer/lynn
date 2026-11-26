/**
 * P0 度量聚合（2026-11-26）：把 agent.log / usage.jsonl / task.json 汇总成可读的一页。
 *
 * 为什么独立成纯函数：日志格式会变、指标口径要能单测；脚本只负责读文件，不负责算。
 * 目标口径（计划文档 §5）：
 *  - 单任务 check_progress ≤3；
 *  - root:work token ≤0.8:1；
 *  - turn_limit 率、重锚 pending/applied、派单新/重做/重复。
 */
export interface MetricsSummary {
  checkProgress: {
    total: number;
    perTask: Record<string, number>;
    over3: string[];
  };
  reanchor: { pending: number; applied: number };
  dispatch: { total: number; newTasks: number; rework: number; duplicate: number };
  members: {
    exits: number;
    reported: number;
    turnLimit: number;
    error: number;
    aborted: number;
    timeout: number;
    turnLimitRate: number;
  };
  tokens: {
    total: number;
    root: number;
    member: number;
    /** root / member；member 为 0 时记 0 */
    ratio: number;
    ratioTargetMet: boolean;
    cacheRead: number;
  };
  tasks: { total: number; byStatus: Record<string, number> };
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function addTokens(row: Record<string, unknown>): number {
  return num(row.in) + num(row.out);
}

export function summarizeMetrics(input: {
  logs?: readonly unknown[];
  usage?: readonly unknown[];
  tasks?: readonly Record<string, unknown>[];
}): MetricsSummary {
  const logs = (input.logs ?? []).filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object");
  const usage = (input.usage ?? []).filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object");
  const tasks = input.tasks ?? [];

  const perTask: Record<string, number> = {};
  let pending = 0;
  let applied = 0;
  let dispatchTotal = 0;
  let rework = 0;
  const dispatched = new Set<string>();
  let exits = 0;
  let reported = 0;
  let turnLimit = 0;
  let error = 0;
  let aborted = 0;
  let timeout = 0;

  for (const e of logs) {
    const kind = String(e.kind ?? "");
    if (kind === "metric_check_progress") {
      const id = String(e.taskId ?? "");
      if (id) perTask[id] = (perTask[id] ?? 0) + 1;
    } else if (kind === "metric_reanchor_pending") {
      pending += 1;
    } else if (kind === "metric_reanchor_applied") {
      applied += 1;
    } else if (kind === "metric_dispatch") {
      dispatchTotal += 1;
      if (e.rework === true) rework += 1;
      const id = String(e.taskId ?? "");
      if (id) dispatched.add(id);
    } else if (kind === "member_exit") {
      exits += 1;
      const status = String(e.status ?? "");
      if (status === "reported") reported += 1;
      else if (status === "turn_limit") turnLimit += 1;
      else if (status === "error") error += 1;
      else if (status === "aborted") aborted += 1;
      else if (status === "timeout") timeout += 1;
    }
  }

  const over3 = Object.entries(perTask)
    .filter(([, n]) => n > 3)
    .map(([id]) => id);

  let root = 0;
  let member = 0;
  let total = 0;
  let cacheRead = 0;
  for (const row of usage) {
    const t = addTokens(row);
    total += t;
    cacheRead += num(row.cacheRead);
    if (String(row.kind ?? "") === "member") member += t;
    else root += t;
  }
  const ratio = member > 0 ? root / member : 0;

  const byStatus: Record<string, number> = {};
  for (const t of tasks) {
    const s = String(t.status ?? "unknown");
    byStatus[s] = (byStatus[s] ?? 0) + 1;
  }

  return {
    checkProgress: { total: Object.values(perTask).reduce((a, b) => a + b, 0), perTask, over3 },
    reanchor: { pending, applied },
    dispatch: {
      total: dispatchTotal,
      newTasks: dispatched.size,
      rework,
      duplicate: Math.max(0, dispatchTotal - dispatched.size - rework),
    },
    members: {
      exits,
      reported,
      turnLimit,
      error,
      aborted,
      timeout,
      turnLimitRate: exits > 0 ? turnLimit / exits : 0,
    },
    tokens: { total, root, member, ratio, ratioTargetMet: ratio <= 0.8, cacheRead },
    tasks: { total: tasks.length, byStatus },
  };
}

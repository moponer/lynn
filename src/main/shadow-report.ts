/**
 * 影子模式聚合（纯函数，2026-11-26）：把 agent.log 的 policy_shadow 事件汇总。
 *
 * 为什么独立成模块：脚本 IO 与口径分开，口径能单测；这个环境也不允许测试里 spawn 子进程。
 * 上层 scripts/shadow-report.mjs 只读文件 + 打印。
 */
export interface ShadowSummary {
  shadowEvents: number;
  wouldDeny: number;
  wouldAllow: number;
  enforcedEvents: number;
  policyErrors: number;
  byDecision: Record<string, number>;
  byKind: Record<string, number>;
  samples: Array<{
    at: string;
    kind: string;
    taskId: string;
    decision: string;
    wouldDeny: boolean;
  }>;
  /** 切 enforce 前的人工检查清单（不替人下结论） */
  checklist: string[];
}

export function summarizeShadow(events: readonly Record<string, unknown>[]): ShadowSummary {
  const shadows = events.filter((e) => e.kind === "policy_shadow");
  const enforced = events.filter((e) => e.kind === "policy_enforced");
  const errors = events.filter((e) => e.kind === "policy_error");

  const byDecision: Record<string, number> = {};
  const byKind: Record<string, number> = {};
  const samples: ShadowSummary["samples"] = [];
  for (const e of shadows) {
    const code = String(e.decision ?? "unknown");
    // gateIntent 记的是 intentKind（kind 被 log() 的事件类型覆盖，见 kernel.ts 注释）
    const intentKind = String(e.intentKind ?? "?");
    byDecision[code] = (byDecision[code] ?? 0) + 1;
    byKind[intentKind] = (byKind[intentKind] ?? 0) + 1;
    if (samples.length < 15) {
      samples.push({
        at: String(e.at ?? ""),
        kind: intentKind,
        taskId: String(e.taskId ?? ""),
        decision: code,
        wouldDeny: e.wouldDeny === true,
      });
    }
  }

  const wouldDeny = shadows.filter((e) => e.wouldDeny === true).length;
  return {
    shadowEvents: shadows.length,
    wouldDeny,
    wouldAllow: shadows.length - wouldDeny,
    enforcedEvents: enforced.length,
    policyErrors: errors.length,
    byDecision,
    byKind,
    samples,
    checklist: [
      "看 byDecision：哪条规则最常想拦，是否和已知问题吻合（dispatch_goal_busy 多 = 旧病）",
      "抽 wouldDeny 的 samples 逐条看：有没有本该放行却想拦的（误伤）",
      "shadow 至少 1–2 天且有真实用户轮次后再切 enforce",
      "enforce 后盯 policy_enforced 与用户反馈，异常立刻把 prefs.orchestratorGate 切回 shadow",
    ],
  };
}

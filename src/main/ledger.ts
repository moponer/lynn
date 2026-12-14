// 进度账本（Progress Ledger，2026-12-13）。
//
// 目标（用户口径）：风铃（Lynn）要自主把目标做完，不能动不动停下来问用户。
// 轮次用尽要跟风铃要，真正需要用户拍板的，必须是"风铃穷尽所有方法、确认任务确实做不了"。
//
// 对标 Microsoft Magentic-One Orchestrator 的 Progress Ledger / stall→replan：
//   - 每轮强制产出一次结构化判决，而不是靠提示词自觉；
//   - "继续"是默认路径，"停"必须由账本证明（目标达成 / 牌面穷尽 / 外部条件缺失）。
//
// 本文件是**纯函数**：不读盘、不碰内核、无副作用，可脱离内核单测（tests/ledger.test.mjs）。
// 接入点见 kernel.ts 的 handleMemberOutcome；落盘字段见 run-state.ts 的 TaskRunState.ledger。
//
// 三级责任链：成员 → 风铃（穷尽方法）→ 用户（最后兜底）。
// 判决三去向：satisfied（进验收）/ to_lynn（风铃出牌）/ to_user（牌尽或外部条件才问用户）。

import type { MemberRunResult } from "./member-runner";

/** 风铃手里的"穷尽方法"牌面——全部在风铃这一层用尽，才允许升级用户 */
export type LynnMove =
  | "research" // 去查：派 web-research 成员搜开源/网络/文档，先找最优解再动手
  | "continue" // 原单续跑（调高 maxTurns，接着做）
  | "swap_member" // 换更能干的成员
  | "replan" // 换做法、拆小、重写计划（stagePlan）
  | "raise_budget" // 加轮次/预算额度
  | "change_tools"; // 换工具集 / 补授权范围内能力

/**
 * 允许问用户（to_user）的唯一事由。
 * - A 类只有一项：风铃穷尽牌面后确认"技术上做不了"（不是没时间/没轮次，是方法真用尽）。
 * - B 类是只有用户能给的外部条件（风铃再能干也变不出来）。
 */
export type UserEscalationCause =
  | "exhausted_true_infeasible" // A：牌尽 + 确认做不了
  | "need_authorization" // B：缺读/写授权
  | "need_material" // B：缺关键材料/文件
  | "need_decision" // B：口径冲突/目标歧义，代码与风铃都无法自定
  | "spend_money" // B：涉及花钱
  | "delete_data" // B：涉及删用户数据
  | "external_send"; // B：对外发送

/** B 类外部条件（这些可以 to_user，但仍要风铃先确认自己无牌可绕） */
const EXTERNAL_CAUSES: ReadonlySet<UserEscalationCause> = new Set([
  "need_authorization",
  "need_material",
  "need_decision",
  "spend_money",
  "delete_data",
  "external_send",
]);

/** 这张单"风铃已用尽牌面"的客观记账（落盘，不靠模型自说自话） */
export interface ExhaustionLedger {
  /** 已用过的牌及次数 */
  used: Partial<Record<LynnMove, number>>;
  /** 总自动续跑/换策略次数（现有 autoExtends + strategySwitch 归并口径） */
  totalAttempts: number;
  /** 是否还有未用过的牌 */
  hasUntriedMove: boolean;
  /** research 牌查到的"最优解"摘要（供后续 replan 引用；空=没查或没查到头绪） */
  researchNote?: string;
}

export type LedgerAction = "satisfied" | "to_lynn" | "to_user";

/** 账本判决 */
export interface LedgerVerdict {
  action: LedgerAction;
  /** 人话一句，进卡片与日志 */
  reason: string;
  /** to_lynn 时：风铃该打的那张牌 */
  move?: LynnMove;
  /** to_user 时的机读事由 */
  escalationCause?: UserEscalationCause;
}

/** 每张牌的出牌上限（超过即视为该牌用尽） */
export const MOVE_CAPS: Readonly<Record<LynnMove, number>> = {
  research: 2,
  continue: 3,
  swap_member: 2,
  replan: 2,
  raise_budget: 3,
  change_tools: 1,
};

/** 出牌优先级：先查最优解，再暴力续跑/加预算，再换做法/换人/换工具 */
const MOVE_ORDER: readonly LynnMove[] = [
  "research",
  "raise_budget",
  "replan",
  "swap_member",
  "change_tools",
  "continue",
];

/** 判决输入（只依赖这些事实，不依赖上下文/模型自由裁量） */
export interface LedgerInput {
  result: Pick<
    MemberRunResult,
    "status" | "producedFiles" | "deliverables" | "checks" | "crashed" | "error" | "structured"
  >;
  /** 本单业务口径 */
  rec: {
    /** execute 要有产物；explore 有结论即算交付 */
    mode?: "execute" | "explore";
    /** 账本已记录的牌面计数（内核从 rec.autoExtends 等归并而来） */
    exhaustion: ExhaustionLedger;
    /** 是否还有可换的成员（池里另有人） */
    poolHasAlternative: boolean;
  };
  /** 这单是否是验收员（验收员跑完不续跑，直接进复核） */
  isAcceptor: boolean;
  /**
   * 作战计划方向上下文（2026-12-13）：有则做"方向核对"——成员交付是否还在目标步骤上。
   * 只在有明确证据时判偏离（保守，防误判抖动）；缺省不做方向核对。
   */
  objective?: {
    /** 总目标（一句话） */
    objective: string;
    /** 当前应做的步（id + 目标 + 期望产出关键词），供判"交付是否指向这步" */
    currentStepId?: string;
    stepOutput?: string;
  };
}

/** 判断回报正文是否报了外部受阻（缺授权/缺材料等） */
function detectExternalCause(result: LedgerInput["result"]): UserEscalationCause | null {
  const text = `${result.error ?? ""} ${result.structured?.notDone?.join(" ") ?? ""}`;
  if (/需要授权|缺授权|授权[:：]|permission|forbidden|eacces|access denied/i.test(text)) return "need_authorization";
  if (/缺.{0,4}材料|找不到.{0,4}文件|文件不存在|材料.{0,4}缺|missing file|no such file/i.test(text)) return "need_material";
  if (/需要你.{0,4}(决定|确认|拍板)|口径.{0,4}冲突|目标.{0,4}不明|歧义/i.test(text)) return "need_decision";
  if (/花钱|付费|收费|采购|spend|pay/i.test(text)) return "spend_money";
  if (/删除.{0,6}数据|删库|清空.{0,4}数据|drop table|rm -rf/i.test(text)) return "delete_data";
  if (/对外发送|发邮件|发消息给|webhook|外发|post to/i.test(text)) return "external_send";
  return null;
}

/** 是否有真实交付物（execute 看交付/产物，explore 有结论即可） */
function hasDeliverable(input: LedgerInput): boolean {
  const r = input.result;
  if ((r.deliverables?.length ?? 0) > 0) return true;
  // explore：有结构化结论即算交付（不要求产出文件）
  if (input.rec.mode === "explore" && r.structured && (r.structured.notDone?.length ?? 0) === 0) {
    return true;
  }
  // execute：producedFiles 里有文件且成员自己按"完成"回报（producedFiles 是防御性判据）
  if (input.rec.mode !== "explore" && (r.producedFiles?.length ?? 0) > 0) return true;
  return false;
}

/**
 * 方向核对（2026-12-13）：成员这一次的交付是否还指向作战计划的当前步骤。
 *
 * **保守策略（防误判抖动）**：只在有【明确证据】时判偏离——
 *  - 有作战计划的 stepOutput 关键词，且成员交付物/产物文件名与其中【一个都对不上】且
 *    回报正文也没有任何 output 关键词 → 判偏离；
 *  - 证据不足（关键词太少/太泛/没计划）→ 不判（返回 false，交给验收层）。
 * 真正"连续两次偏离才 replan"由内核层计数（这里只给单次信号）。
 */
export function objectiveDrift(input: LedgerInput): { drift: boolean; why?: string } {
  const o = input.objective;
  if (!o || !o.stepOutput) return { drift: false };
  // 抽 output 关键词：中英文/数字，去掉常见无意义词，长度≥2
  const kw = o.stepOutput
    .toLowerCase()
    .split(/[\s,，、;；/|:：()（）[\]{}<>"'`]+/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 2 && !/^(the|and|for|with|out|output|de|to|of)$/.test(x));
  if (kw.length < 2) return { drift: false }; // 关键词太少，不判
  const hay = [
    ...(input.result.deliverables ?? []),
    ...(input.result.producedFiles ?? []),
    String(input.result.structured?.files ?? []),
    String(input.result.structured?.actions ?? []),
  ]
    .join(" ")
    .toLowerCase();
  if (!hay) return { drift: false };
  // 保守豁免（2026-12-13 真跑调优）：交付物是"报告/审计/清单/结论/日志/记录/文档/说明"这类通用
  // 产出形态时，文件名关键词很难与步骤 output 的长描述字面命中——此时证据不足，不判偏离
  // （否则"项目审计复现报告.md"对得上"审计复现"却因字面不匹配被误判，正是真跑发现的问题）。
  if (/(报告|审计|复现|清单|结论|记录|日志|文档|说明|验证|测试|分析|readme|report|log|doc)/i.test(hay)) {
    return { drift: false };
  }
  const hit = kw.some((k) => hay.includes(k));
  if (hit) return { drift: false };
  return {
    drift: true,
    why: `交付物看不出指向当前步骤「${o.currentStepId ?? ""}」（期望产出关键词：${kw.slice(0, 4).join("/")}）`,
  };
}

/**
 * 出牌：按优先级挑一张"还没用尽"的牌。
 * 返回 null = 所有牌都打光了（hasUntriedMove=false）。
 *
 * research 只在"方法性卡住"时优先——由调用方通过 allowResearch 表达；
 * 活多没做完（单纯不够轮次）不查，直接走 raise_budget/continue（见 §5 注）。
 */
export function pickMove(input: LedgerInput, opts?: { allowResearch?: boolean }): LynnMove | null {
  const { exhaustion } = input.rec;
  const used = exhaustion.used ?? {};
  for (const move of MOVE_ORDER) {
    if (move === "research" && opts?.allowResearch === false) continue;
    // raise_budget 与 continue 都走 autoExtendRun（加轮次续跑），共用 continue 的计数：
    // 否则 raise_budget 因无独立计数会永远"未用过"，把 continue/swap 永远挤在后面。
    const key: LynnMove = move === "raise_budget" ? "continue" : move;
    const n = used[key] ?? 0;
    if (n < MOVE_CAPS[move]) return move;
  }
  return null;
}

/** 重算 hasUntriedMove（调用方回写 exhaustion 时用，保证口径一致） */
export function recomputeHasUntriedMove(input: LedgerInput, opts?: { allowResearch?: boolean }): boolean {
  return pickMove(input, opts) !== null;
}

/**
 * 账本判决主函数（纯函数）。
 *
 * 不变量：
 * - turn_limit / no_deliverable / timeout / crashed 一律 to_lynn，永远不到用户；
 * - to_user 只有两条真门：B 类外部条件，或牌尽后的 exhausted_true_infeasible；
 * - satisfied 仍需真交付物（read_artifact 验收层照旧，账本不放水）。
 */
export function evaluate(input: LedgerInput): LedgerVerdict {
  const r = input.result;

  // 0. 验收员跑完：不接管验收，有核对表全过→交给复核层；否则也算轮到风铃处理（不当执行成员续跑）
  if (input.isAcceptor) {
    return { action: "to_lynn", reason: "验收员已交回，交复核/归档流程", move: "continue" };
  }

  // 1. reported：有交付 →（先核对方向）→ satisfied；无交付按成因分流
  if (r.status === "reported") {
    if (hasDeliverable(input)) {
      // 方向核对：有作战计划且交付明显偏离当前步骤 → 交风铃 replan（不硬判 satisfied）
      const drift = objectiveDrift(input);
      if (drift.drift) {
        const move = pickMove(input, { allowResearch: false }) ?? "replan";
        return { action: "to_lynn", reason: `可能偏离目标：${drift.why}`, move };
      }
      return { action: "satisfied", reason: "已交出交付物/结论，进验收" };
    }
    // 无交付但成员明确报外部受阻 → 先看风铃能否绕（有牌就 to_lynn 试绕过，没牌才 to_user）
    const ext = detectExternalCause(r);
    if (ext) {
      const move = pickMove(input, { allowResearch: true });
      if (move) {
        // 还有牌：让风铃先试绕过（例如换目录/换人/降级交付），而不是直接问用户
        return {
          action: "to_lynn",
          reason: `成员报外部受阻（${ext}），风铃先尝试绕过`,
          move,
        };
      }
      return { action: "to_user", reason: `外部受阻（${ext}），风铃已无牌可绕`, escalationCause: ext };
    }
    // 无交付、无明显受阻：空回报/占位稿 → 继续出牌
    const move = pickMove(input, { allowResearch: true });
    if (move) return { action: "to_lynn", reason: "回报无交付物，继续出牌", move };
    // 牌尽：真做不了
    return { action: "to_user", reason: "已尝试所有方法仍无交付，确认做不了", escalationCause: "exhausted_true_infeasible" };
  }

  // 2. turn_limit（轮次用尽）★核心：跟风铃要，绝不直接问用户
  if (r.status === "turn_limit") {
    // 轮次用尽但已有产物 → 视为"活多没做完"，不查，直接加预算/续跑
    const produced = (r.producedFiles?.length ?? 0) > 0;
    const move = pickMove(input, { allowResearch: !produced });
    if (move) return { action: "to_lynn", reason: `轮次用尽${produced ? "（已有产物）" : ""}，交风铃出牌`, move };
    return { action: "to_user", reason: "所有牌打光仍无进展，确认做不了", escalationCause: "exhausted_true_infeasible" };
  }

  // 3. timeout
  if (r.status === "timeout") {
    const produced = (r.producedFiles?.length ?? 0) > 0;
    const move = pickMove(input, { allowResearch: !produced });
    if (move) return { action: "to_lynn", reason: `到硬截止${produced ? "（已有产物）" : ""}，交风铃续做`, move };
    return { action: "to_user", reason: "超时且牌面用尽，确认做不了", escalationCause: "exhausted_true_infeasible" };
  }

  // 4. error / crashed
  if (r.status === "error" || r.crashed) {
    // 崩溃不是失败：续跑（成员会读上一轮已写文件）
    if (r.crashed) {
      const move = pickMove(input, { allowResearch: false }) ?? "continue";
      return { action: "to_lynn", reason: "执行崩溃非失败，续跑接着做", move };
    }
    // 模型端点故障：不换人不打回，交风铃等端点/换端点
    if (/426|429|401|402|insufficient|rate.?limit|端点|endpoint/i.test(r.error ?? "")) {
      return { action: "to_lynn", reason: "模型端点故障，等待端点恢复后再跑（非成员能力问题）", move: "continue" };
    }
    // 报错看不懂/疑似方法不对 → 先查（research）
    const move = pickMove(input, { allowResearch: true });
    if (move) return { action: "to_lynn", reason: "执行出错，风铃出牌处置（疑似方法问题可先查）", move };
    return { action: "to_user", reason: "出错且牌面用尽，确认做不了", escalationCause: "exhausted_true_infeasible" };
  }

  // 5. aborted（用户中止）：合法停止，不动
  if (r.status === "aborted") {
    return { action: "satisfied", reason: "用户主动中止，合法停止" };
  }

  // 兜底：未知状态交风铃判断（不吞掉）
  return { action: "to_lynn", reason: `未知状态 ${r.status}，交风铃处置`, move: "continue" };
}

/** 判断某张牌是否属于"外部条件类"事由（供内核记日志/卡片用） */
export function isExternalCause(c: UserEscalationCause): boolean {
  return EXTERNAL_CAUSES.has(c);
}

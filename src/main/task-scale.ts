// 任务规模与证据策略（2026-11-11）。
//
// 实机问题：小任务也按 15 轮 / 300K 预算跑，证据缺失直接把工单卡在执行中；
// 而关键任务（审计/对账/安全）又确实需要证据兜底。这里把两件事拆开：
//  - 规模 → 轮次/预算/时限（小任务不该拿大任务的配置）
//  - 证据 → 默认可选，只有关键任务强制；推荐由 assign_task 自动判定，也允许显式覆盖
//
// 纯函数，不读盘、不碰状态，便于单测与被内核/管理工具共用。

export type TaskScale = "small" | "medium" | "large";
export type EvidencePolicy = "required" | "optional";

/**
 * 关键任务信号：这些活没有证据就没法判断对错，强制证据。
 *
 * 2026-11-22 补：审计类任务在实机里常写成「评估 / 核查 / 审查 / 链路能否跑通」，
 * 只认「审计」两个字会漏掉一半——而漏掉的正是最需要证据的那种活。
 */
const EVIDENCE_HINT = /证据|核实|复核|可验证|复跑|复现|对账|审计|评估|核查|审查|安全|合规|留痕|可追溯/;

/**
 * 规模判定（P2-C，2026-11-22 复盘 task-mwqheotm-5）——**看难度信号，不看简报字数**。
 *
 * 上一版用 `text.length >= 1200` 直接判 large：一次"抄报错原文 + 发一个最小请求"的
 * 单点诊断活，因为简报把限制/禁区/材料位置写得很细（3173 字）就被套上 4 段 18 轮预算，
 * 结果风铃空转 29 轮、token 是干活的 2.5 倍。**简报写得细 ≠ 活难**——长简报常是"约束多"，
 * 难度仍是单点。所以：
 *   - 真难 = 多产物 / 跨阶段依赖 / 大量写作 / 多子任务并行（难度信号）；
 *   - 真易 = 单点诊断·定位·复现·抄录·查一个值·回答一个问题·发一个请求（简单信号）；
 *   - 字数只作**弱**兜底：极长（≥3000）且没有"简单信号"才算 medium 偏上，绝不单独判 large。
 *
 * 纯函数、可单测。
 */
const HARD_SIGNAL = /多个文件|多份|整套|端到端|全流程|流水线|并行|分别|各自|同时完成|多个子任务|各自独立|批量|逐个|建工程|搭框架|完整实现|从零/;
const DEP_SIGNAL = /先[^。]{0,14}再|拿到[^。]{0,10}后|基于上一步|在上一步|前者[^。]{0,10}后者|依赖[^。]{0,8}产出/;
const WRITE_HEAVY = /写一篇|写一整套|撰写全文|长文|报告全文|成稿|剧本|小说|方案全文/;
/** 简单信号：单点诊断/抄录/查值/回答——命中就强烈倾向 small。 */
const EASY_SIGNAL = /定到一个|定位|排查|根因|复现|抄出|抄下来|逐字|核对一个|查一个|一个值|回答一个|发一个|最小请求|确认一下|看一眼|读一下|解释一下|判断是|三选一|给一句结论/;
/**
 * 体量信号（2026-11-23）：机械简单但**量大**的活也是大预算。
 * 实机 task-mwt8pdq5-3：brief 里明写 12624 行 / 695.9KB、"全量组名、不许省略"，
 * 因为命中"抄出/逐字"被 EASY_SIGNAL 判成 small（8 轮 / 120K），读到第 2 轮就撞上限。
 * 体量是客观的：只要出现四位数行数、几百 KB、全量/逐条/不许省略，就至少给 medium。
 */
const BULK_SIGNAL = /全量|逐条|完整清单|完整名单|不许省略|不得省略|逐字抄|全文抄|每段\s*\d+\s*行|\d{4,}\s*行|\d{3,}(?:\.\d+)?\s*KB/i;

export function estimateTaskScale(brief: string, acceptance: readonly string[] = []): TaskScale {
  const text = String(brief ?? "");
  const acc = acceptance.filter((a) => String(a ?? "").trim());

  // 1) 真正的难度信号（"大"只来自这些：多产物 / 跨阶段 / 大量写作）
  let hard = 0;
  const hardHit = HARD_SIGNAL.test(text);
  const depHit = DEP_SIGNAL.test(text);
  const writeHit = WRITE_HEAVY.test(text);
  if (hardHit) hard += 2;
  if (depHit) hard += 1;
  if (writeHit) hard += 2;
  const multiStep = hardHit || depHit || writeHit;

  // 2) 简单信号：单点诊断/抄录/查值/回答（命中且没有真难度信号 → 稳判 small）
  const easy = EASY_SIGNAL.test(text);
  // 体量信号：机械简单但量大（12624 行 / 695.9KB / 全量逐条）不能按 small 给预算
  const bulk = BULK_SIGNAL.test(text);

  // 3) 判定
  if (hard >= 2) return "large";
  // 体量优先于"简单信号"：读 1 万行抄 100 条不是 8 轮能收的活。
  if (bulk) return "medium";
  // 单点活：即便验收项分成很多条（"抄原文/找配置/发请求"其实是同一目标的细步），也是 small
  if (easy && !multiStep) return "small";
  if (hard === 1) return "medium";
  // 没有难度信号、也不是明确单点活：验收项多说明面散（≥4 才升中档），否则按长度弱兜底
  if (acc.length >= 4) return "medium";
  return text.length >= 3000 ? "medium" : "small";
}

export interface ScaleLimits {
  maxTurns: number;
  budgetTokens: number;
  wallClockMin: number;
  /** 建议并行成员上限（只作提示，不替代 maxParallelMembers 的全局闸） */
  suggestMembers: number;
}

/**
 * 按规模给执行预算（2026-11-26 证据审计后调整）。
 *
 * 审计：41 次成员退出里 **7 次 turn_limit（17%）**，成功单轮次 p90 已 16；
 * 原 medium 12 轮会把"正常偏长"的单提前掐断（实机 12 轮耗尽 3 单、large 18 轮也不够）。
 * 所以 medium 12→16、large 18→24；预算/墙钟同步上调——否则会出现"轮次够了但预算先到"。
 * 小任务保持 8 轮 / 120K，不把固定成本抬上去。
 */
export function scaleLimits(scale: TaskScale): ScaleLimits {
  /**
   * 2026-12-07 用户口径：「一切以任务目标完成为标准，轮次上限和 token 不该被限制，
   * 第一次就应该最大程度保证充足的用量。」
   *
   * 所以首次配额直接给足（宁可给多：轮次给少不会省钱，只会多跑几遍）：
   *   small  8→30 轮 / 120K→600K / 15→90 分钟
   *   medium 16→60 轮 / 240K→1.5M / 25→180 分钟
   *   large  24→120 轮 / 360K→4M / 40→360 分钟
   * 这些数字只是**起点**，不是天花板：用尽后由内核自动延长（见 kernel 的 auto-extend），
   * 连续延长仍走不完才转「换人/换策略」，不需要用户拍板。
   */
  switch (scale) {
    case "small":
      return { maxTurns: 30, budgetTokens: 600_000, wallClockMin: 90, suggestMembers: 1 };
    case "large":
      return { maxTurns: 120, budgetTokens: 4_000_000, wallClockMin: 360, suggestMembers: 3 };
    default:
      return { maxTurns: 60, budgetTokens: 1_500_000, wallClockMin: 180, suggestMembers: 2 };
  }
}

/** 证据是否强制：显式优先；否则看简报/验收里有没有关键任务信号。 */
export function requiresEvidence(
  brief: string,
  acceptance: readonly string[] = [],
  explicit?: EvidencePolicy,
): boolean {
  if (explicit) return explicit === "required";
  return EVIDENCE_HINT.test(`${brief ?? ""}\n${acceptance.join("\n")}`);
}

export function resolveEvidencePolicy(
  brief: string,
  acceptance: readonly string[] = [],
  explicit?: EvidencePolicy,
): EvidencePolicy {
  return requiresEvidence(brief, acceptance, explicit) ? "required" : "optional";
}

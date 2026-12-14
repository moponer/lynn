// 作战计划（Battle Plan，2026-12-13）。
//
// 目标（用户口径）：收到一个多步目标时，先规划成外置账本（Facts+Plan）→ 再按账本派活 →
// 每轮核对方向 → 偏了就重写计划。解决"执行编排有问题 / 中间任务偏离 / 人员排错"。
//
// 对标：
//  - CrewAI CrewPlanner：独立规划 agent 产出结构化 plan；
//  - Magentic-One Task Ledger：Facts（已知/待查/猜测）→ Plan（分步）→ 全文广播；
//  - Anthropic Research：规划先外置落地、任务自足、effort 分档、产物直传防 telephone。
//
// 与《进度账本》的分工：进度账本判"停不停"（事后续跑）；本模块判"偏不偏"（事前规划+方向核对）。
//
// 本文件是**纯函数**：不读盘、不碰内核、无副作用，可脱离内核单测（tests/battle-plan.test.mjs）。

/** 计划的事实栏（照 Magentic-One Task Ledger 的 Facts） */
export interface PlanFacts {
  /** 已知/已确认（来自简报/记忆） */
  given: string[];
  /** 需要先查清（派 research 或 read 确认） */
  toVerify: string[];
  /** 猜测/假设（没证实前不能当结论） */
  assumptions: string[];
}

/** 作战计划的一步 */
export interface PlanStep {
  /** 稳定标识 S1/S2…（派单锚定它，别用数组下标） */
  id: string;
  /** 这一步要达成什么（一句话） */
  goal: string;
  /** 产出形态 + 格式（文件/结论/命令输出） */
  output: string;
  /** 谁做（成员名，或"待招"） */
  owner: string;
  /** 依赖哪几步（串并行判断依据） */
  dependsOn: string[];
  /** 这步的判据（可逐条核对） */
  acceptance: string[];
  /** 可与其它步并行（可选提示；真正并行由 schedule 按依赖算） */
  parallelizable?: boolean;
}

export interface BattlePlan {
  id: string;
  /** 一句话总目标（= 用户要的结果） */
  objective: string;
  facts: PlanFacts;
  steps: PlanStep[];
  /** 版本（重规划 +1，历史保留可回放） */
  version: number;
  status: "draft" | "active" | "replanning" | "done";
  createdAt: string;
  updatedAt: string;
}

const STEP_ID_RE = /^S\d+$/;

/**
 * 校验计划完整性（纯函数）。返回 null = 合法；否则返回一句人话原因。
 * 覆盖：步骤非空、id 唯一且形如 S1、每步有 owner/output/acceptance、
 *       dependsOn 指向存在的步、无自依赖、无不存在的依赖、无环。
 */
export function validateBattlePlan(plan: BattlePlan): string | null {
  if (!plan.objective || !plan.objective.trim()) return "计划缺 objective（一句话总目标）";
  if (!Array.isArray(plan.steps) || plan.steps.length === 0) return "计划至少要有一步（steps 为空）";
  const ids = new Set<string>();
  for (const s of plan.steps) {
    if (!s.id || !STEP_ID_RE.test(s.id)) return `步骤 id 非法（${s.id || "空"}），应为 S1/S2…`;
    if (ids.has(s.id)) return `步骤 id 重复：${s.id}`;
    ids.add(s.id);
    if (!s.goal || !s.goal.trim()) return `步骤 ${s.id} 缺 goal`;
    if (!s.output || !s.output.trim()) return `步骤 ${s.id} 缺 output（产出形态）`;
    if (!s.owner || !s.owner.trim()) return `步骤 ${s.id} 缺 owner（谁做）`;
    if (!Array.isArray(s.acceptance) || s.acceptance.filter((a) => String(a ?? "").trim()).length === 0) {
      return `步骤 ${s.id} 缺 acceptance（判据，至少一条）`;
    }
  }
  for (const s of plan.steps) {
    for (const d of s.dependsOn ?? []) {
      if (d === s.id) return `步骤 ${s.id} 依赖了自己`;
      if (!ids.has(d)) return `步骤 ${s.id} 依赖了不存在的步骤 ${d}`;
    }
  }
  const cycle = findCycle(plan.steps);
  if (cycle) return `计划存在循环依赖：${cycle.join(" → ")}`;
  return null;
}

/** 找依赖环；返回环路径，无环返回 null（DFS 三色） */
function findCycle(steps: PlanStep[]): string[] | null {
  const grp = new Map<string, string[]>();
  for (const s of steps) grp.set(s.id, (s.dependsOn ?? []).slice());
  const WHITE = 0, GRAY = 1, BLACK = 2;
  const color = new Map<string, number>();
  for (const s of steps) color.set(s.id, WHITE);
  const stack: string[] = [];
  const dfs = (id: string): string[] | null => {
    color.set(id, GRAY);
    stack.push(id);
    for (const dep of grp.get(id) ?? []) {
      const c = color.get(dep) ?? WHITE;
      if (c === GRAY) {
        const at = stack.indexOf(dep);
        return [...stack.slice(at), dep];
      }
      if (c === WHITE) {
        const r = dfs(dep);
        if (r) return r;
      }
    }
    stack.pop();
    color.set(id, BLACK);
    return null;
  };
  for (const s of steps) {
    if ((color.get(s.id) ?? WHITE) === WHITE) {
      const r = dfs(s.id);
      if (r) return r;
    }
  }
  return null;
}

/**
 * 拓扑分层：算出"起手能并行派哪几步、哪些必须等"。
 * 返回 waves（每波可并行的步骤 id 列表）+ 若有环给 cycle。
 * 波内按入度=0 的步骤；同波多步 = 可并行。
 */
export function schedulePlan(plan: BattlePlan): { waves: string[][]; cycle?: string[] } {
  const ids = plan.steps.map((s) => s.id);
  const indeg = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const id of ids) {
    indeg.set(id, 0);
    dependents.set(id, []);
  }
  for (const s of plan.steps) {
    for (const d of s.dependsOn ?? []) {
      indeg.set(s.id, (indeg.get(s.id) ?? 0) + 1);
      dependents.get(d)?.push(s.id);
    }
  }
  const waves: string[][] = [];
  const done = new Set<string>();
  let frontier = ids.filter((id) => (indeg.get(id) ?? 0) === 0);
  while (frontier.length) {
    waves.push(frontier);
    const next: string[] = [];
    for (const id of frontier) {
      done.add(id);
      for (const dep of dependents.get(id) ?? []) {
        indeg.set(dep, (indeg.get(dep) ?? 0) - 1);
        if ((indeg.get(dep) ?? 0) === 0 && !done.has(dep) && !next.includes(dep)) next.push(dep);
      }
    }
    frontier = next;
  }
  if (done.size < ids.length) {
    return { waves, cycle: findCycle(plan.steps) ?? ids.filter((id) => !done.has(id)) };
  }
  return { waves };
}

/**
 * 某一步在计划里的上下文（派单简报用它：这步要做什么 + 相邻步 + 依赖是否就绪）。
 * 防重复/防漏：让成员知道"我只做这步、前后是谁、我要交给谁什么"。
 */
export function stepBrief(plan: BattlePlan, stepId: string): {
  step: PlanStep;
  depsReady: boolean;
  prev: string[];
  next: string[];
} | null {
  const step = plan.steps.find((s) => s.id === stepId);
  if (!step) return null;
  const prev = (step.dependsOn ?? []).slice();
  const next = plan.steps.filter((s) => (s.dependsOn ?? []).includes(stepId)).map((s) => s.id);
  // depsReady：依赖的步都"存在且已被前序完成"——纯函数这里只判"依赖存在且非本步"，
  // 真正"完成没"由调用方结合运行时进度判定（传 completed 由外部决定）。
  const depsReady = prev.every((d) => plan.steps.some((s) => s.id === d));
  return { step, depsReady, prev, next };
}

/**
 * 重规划：事实更新 + 哪些步保留/作废/新增（不推翻已通过的）。
 * - factUpdates 合并进 facts；
 * - dropSteps 作废（连同依赖它的步一起作废，避免悬空依赖）；
 * - addSteps 追加（id 不能撞已有）；
 * - version +1，status 回 active。
 */
export function replanBattle(
  plan: BattlePlan,
  input: {
    factUpdates?: Partial<PlanFacts>;
    dropSteps?: string[];
    addSteps?: PlanStep[];
    failReason?: string;
    now?: string;
  },
): BattlePlan {
  const now = input.now ?? new Date().toISOString();
  const facts: PlanFacts = {
    given: [...(plan.facts?.given ?? [])],
    toVerify: [...(plan.facts?.toVerify ?? [])],
    assumptions: [...(plan.facts?.assumptions ?? [])],
  };
  if (input.factUpdates) {
    if (input.factUpdates.given) facts.given = uniq([...facts.given, ...input.factUpdates.given]);
    if (input.factUpdates.toVerify) facts.toVerify = uniq([...facts.toVerify, ...input.factUpdates.toVerify]);
    if (input.factUpdates.assumptions) facts.assumptions = uniq([...facts.assumptions, ...input.factUpdates.assumptions]);
  }
  // 计算要作废的闭包：被 drop 的步 + 传递依赖它的步，一起去掉（避免悬空依赖）
  const drop = new Set<string>(input.dropSteps ?? []);
  let changed = true;
  while (changed) {
    changed = false;
    for (const s of plan.steps) {
      if (drop.has(s.id)) continue;
      if ((s.dependsOn ?? []).some((d) => drop.has(d))) {
        drop.add(s.id);
        changed = true;
      }
    }
  }
  let steps = plan.steps.filter((s) => !drop.has(s.id));
  const existing = new Set(steps.map((s) => s.id));
  for (const s of input.addSteps ?? []) {
    if (!existing.has(s.id)) {
      steps.push(s);
      existing.add(s.id);
    }
  }
  // 新增步若依赖了被作废的步，剪掉那些悬空依赖（保留其余）
  steps = steps.map((s) => ({
    ...s,
    dependsOn: (s.dependsOn ?? []).filter((d) => existing.has(d)),
  }));
  return {
    ...plan,
    facts,
    steps,
    version: plan.version + 1,
    status: "active",
    updatedAt: now,
  };
}

/** 计划进度（给看板/账本读）；只算存在且未被作废的步 */
export function planProgress(plan: BattlePlan): { total: number; waves: number; parallelPeak: number } {
  const { waves } = schedulePlan(plan);
  const parallelPeak = waves.reduce((m, w) => Math.max(m, w.length), 0);
  return { total: plan.steps.length, waves: waves.length, parallelPeak };
}

/**
 * 人数建议（Anthropic effort 分档的硬映射，反对凑人数）：
 * - 起手人数 = 第一波可并行的步数（封顶 2 起手，避免一开始就爆并发）；
 * - 全计划封顶 = 可并行峰值（依赖链上串行的步由同一人接着做，不拆人）；
 * - **ownerConflicts**（2026-12-14 真跑补）：同一并行波里多个步 owner 相同 → 实际无法并行
 *   （一个人不能同时干两件事），调度层据此提示"这波要并行需额外人手，否则会排队串行"。
 */
export function suggestMembers(plan: BattlePlan): {
  kickoff: number;
  cap: number;
  ownerConflicts: { wave: number; owner: string; stepIds: string[] }[];
} {
  const { waves } = schedulePlan(plan);
  const peak = waves.reduce((m, w) => Math.max(m, w.length), 0);
  const kickoff = Math.min(2, Math.max(1, waves[0]?.length ?? 1));
  const byId = new Map(plan.steps.map((s) => [s.id, s]));
  const ownerConflicts: { wave: number; owner: string; stepIds: string[] }[] = [];
  waves.forEach((w, wi) => {
    const byOwner = new Map<string, string[]>();
    for (const id of w) {
      const owner = byId.get(id)?.owner ?? "";
      byOwner.set(owner, [...(byOwner.get(owner) ?? []), id]);
    }
    for (const [owner, ids] of byOwner) {
      if (ids.length > 1) ownerConflicts.push({ wave: wi, owner, stepIds: ids });
    }
  });
  return { kickoff, cap: Math.max(1, peak), ownerConflicts };
}

function uniq(list: string[]): string[] {
  const out: string[] = [];
  for (const x of list) {
    const s = String(x ?? "").trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

// ---------- 是否需要作战计划（多步判定） ----------

/** 多步信号：依赖、多产物、多阶段、并行——命中就值得规划（与"规模档"分开判） */
const MULTI_STEP_SIGNAL =
  /先[^。]{0,20}再|拿到[^。]{0,12}后|基于[^。]{0,12}(再|然后)|前者[^。]{0,12}后者|依赖[^。]{0,10}产出|多个(文件|产物|部分)|分别|各自|同时(完成|做)|并行|分批|逐步|一[二三四五]步|整个流程|端到端|全流程|流水线/;
/** 单步信号：明确单点、一个值、一句话——命中则倾向不规划 */
const SINGLE_STEP_SIGNAL =
  /一个值|查一个|改一个|回答一个|发一个|看一眼|读一下|解释一下|给一句|判断是|定位|复现|抄出|逐字/;

/**
 * 是否需要作战计划（2026-12-13，独立于 task-scale 的"轮次档"）。
 *
 * 为什么不能只看 scale：实机里"把桌面客户端打成能装能跑的安装包（核对→建包→实测）"
 * 因 brief 没有硬信号词被判成 small，但它是典型的多步目标，必须规划。规模档管"预算"，
 * 规划闸该管"是否多步"。判据：
 *  - 验收项 ≥3 → 规划；
 *  - brief 命中多步信号（依赖/多产物/并行/端到端）且未命中单步信号 → 规划；
 *  - 平台打包/重装/实测这类有明确阶段的活 → 规划；
 *  - 其余 → 不规划（单点小活强行规划是浪费）。
 */
export function needsPlan(brief: string, acceptance: readonly string[] | undefined): boolean {
  const acc = (acceptance ?? []).filter((a) => String(a ?? "").trim());
  const text = String(brief ?? "");
  // brief 散文里的完成标准也算：抓【完成标准】到下一个【段】之间的内容，按逗号/顿号/分号/换行数条目
  const section = text.match(/【完成标准】([\s\S]*?)(?=【|$)/);
  const briefAcc = section
    ? section[1]
        .split(/[、，,；;\n]+/)
        .map((x) => x.trim())
        .filter((x) => x.length >= 2)
    : [];
  const accCount = Math.max(acc.length, briefAcc.length);
  if (accCount >= 3) return true;
  if (SINGLE_STEP_SIGNAL.test(text) && !MULTI_STEP_SIGNAL.test(text)) return false;
  if (MULTI_STEP_SIGNAL.test(text)) return true;
  // 打包/重装/编译/实测/发布这类天然分阶段的工程活
  if (/(打包|安装包|构建|编译|重装|重构建|实测|启动验证|发布|部署)/.test(text) && accCount >= 2) return true;
  return false;
}

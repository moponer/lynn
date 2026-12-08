/**
 * 编排意图闸（Stage 1，2026-11-26）。
 *
 * 为什么要有这个模块（本机 3 小时实测）：
 *  - 同一目标开了 5 张单（换成员 / 换措辞就绕过去重闸，闸只比「同成员+标题相似度」）；
 *  - 4 分钟内对同一张单 rework 重派 3 次（没有冷却，也不要求"这次改了什么"）；
 *  - 打回发生在成员还在跑时（`run 当前是 running，不能打回`）；
 *  - turn_limit 占 17%（规模靠"简报像不像大活"猜，不按验收项/产物/依赖算）。
 *
 * 共同形态：**模型先自由产生动作 → 代码事后拦住 → 模型换个花样再试**。
 * 这个模块把顺序倒过来：模型输出「意图」，代码按状态裁定「允许 / 驳回 / 改写」。
 *
 * 设计约束（为什么不写成 if 散落在 kernel 里）：
 *  - 纯函数：只读入参、无 IO、无时间副作用（now 由调用方传），可单测、可 golden、可回放历史日志；
 *  - 只出裁决，不动状态：真正执行仍在 kernel，开关（shadow→enforce）由调用方决定；
 *  - 每条规则有稳定 code，便于统计「拦了多少次、误伤多少」。
 *
 * 回放：scripts/replay-policy.mjs 用历史 agent.log 跑本模块，先看影子效果再接管。
 */

import { assignmentSimilarity } from "./assignment-guard";

/** 模型想做的事 */
export type IntentKind = "dispatch" | "rework" | "accept" | "reject" | "wait" | "ask_user" | "close";

export interface Intent {
  kind: IntentKind;
  taskId?: string;
  member?: string;
  title?: string;
  /** 重派时：本轮改了什么（必填，空 = 盲重试） */
  changes?: string[];
  failedChecks?: string[];
  /** 规模信号：由代码数出来，不靠措辞猜 */
  scale?: { acceptance: number; deliverables: number; deps: number };
}

/** 本群当前事实（只读快照） */
export interface OrchestratorState {
  /** 本群非终态工单 */
  liveTasks: Array<{
    taskId: string;
    title: string;
    member: string;
    status: string;
    runPhase?: string;
    attempt: number;
    updatedAt: string;
    /** 此刻是否真有成员在跑 */
    memberRunning: boolean;
  }>;
  /** 台账目标（一句话）；空 = 还没记录 */
  objective?: string;
  now: number;
}

export type Verdict =
  | { action: "allow"; code: "ok"; reason?: string }
  | { action: "deny"; code: string; reason: string; alternatives?: string[] }
  | { action: "transform"; to: Intent; code: string; reason: string };

/** 规则编号：统计与回放按它分桶，改动规则必须改版本号 */
export const POLICY_VERSION = 1;

/** rework 冷却窗口：同一张单两次重派的最小间隔 */
export const REWORK_COOLDOWN_MS = 10 * 60_000;

/** 拆单阈值：超过就该拆，而不是原地加轮次 */
export const SPLIT_THRESHOLD = { acceptance: 8, deliverables: 4, deps: 2 };

/**
 * 判「新单与在办单是不是同一件事」的标题相似度阈值。
 *
 * 0.72 与 assignment-guard 的派单去重同口径——那边已经在生产里用了一年多，
 * 误报/漏报都验过。这里只是把同一把尺子接到编排闸上。
 */
export const SIMILAR_GOAL = 0.72;

/** 可以打回的 run 阶段（成员必须已经交回） */
const REJECTABLE_PHASES = new Set(["reported", "verifying"]);

function shortTitle(t: string): string {
  return String(t ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
}

/**
 * 裁定一条意图。返回 allow / deny / transform，调用方据此执行或回话。
 * 规则顺序刻意从"最硬的事实"到"最软的判断"，先拦明显不该发生的。
 */
export function decideIntent(intent: Intent, state: OrchestratorState): Verdict {
  // ---------- 规则 R1：打回前置（成员还在跑就不能判） ----------
  if (intent.kind === "reject") {
    const target = state.liveTasks.find((t) => t.taskId === intent.taskId);
    if (!target) {
      return {
        action: "deny",
        code: "reject_no_target",
        reason: `找不到工单 ${intent.taskId ?? "（未指定）"}，没有可打回的对象。`,
        alternatives: ["用 list_tasks 确认工单 ID", "先派单再谈验收"],
      };
    }
    if (target.memberRunning) {
      return {
        action: "deny",
        code: "reject_member_running",
        reason: `${target.taskId} 的成员还在执行（${target.runPhase ?? "running"}），现在打回没有对象，也会打断正在产出的活。`,
        alternatives: ["等它交回回报再判", "确实要停就 stop_task"],
      };
    }
    if (!REJECTABLE_PHASES.has(target.runPhase ?? "")) {
      return {
        action: "deny",
        code: "reject_not_reported",
        reason: `${target.taskId} 当前 run=${target.runPhase ?? "未知"}，还没进入"已交回报"阶段，打回无效。`,
        alternatives: ["等它回报", "用 nudge_member 补一句"],
      };
    }
    if (target.status !== "in_review") {
      return {
        action: "deny",
        code: "reject_wrong_status",
        reason: `${target.taskId} 当前状态是 ${target.status}，只有待审查（in_review）才能打回。`,
        alternatives: ["用 check_progress 看状态", "终态单直接重新派单"],
      };
    }
    return { action: "allow", code: "ok" };
  }

  // ---------- 规则 R2：rework 必须带变更 + 冷却 ----------
  // 兼容两种表达：显式 kind=rework，或 dispatch 里带 reworkTaskId（历史写法）
  const isRework = intent.kind === "rework" || (intent.kind === "dispatch" && Boolean(intent.taskId));
  if (isRework) {
    const target = state.liveTasks.find((t) => t.taskId === intent.taskId);
    if (!target) {
      return {
        action: "deny",
        code: "rework_no_target",
        reason: `重派目标 ${intent.taskId} 不在本群的在办单里（可能已结案/已删）。`,
        alternatives: ["用 list_tasks 看还有哪些单", "确实是新任务就新建单"],
      };
    }
    if (target.memberRunning) {
      return {
        action: "deny",
        code: "rework_member_running",
        reason: `${target.taskId} 的成员还在跑：用 nudge_member 补话，不要重复开工。`,
        alternatives: ["nudge_member 补指示", "等它交回报"],
      };
    }
    const changes = (intent.changes ?? []).map((c) => String(c).trim()).filter(Boolean);
    if (!changes.length) {
      return {
        action: "deny",
        code: "rework_no_changes",
        reason:
          `重派 ${target.taskId} 必须说明「这次改了什么」（换模型/补材料/改口径/拆范围）：` +
          "不改变任何条件的重试只是把同一堵墙再撞一次，实机就是这样 4 分钟烧了 3 轮。",
        alternatives: ["补 changes 再说清楚", "换人/换方法/升级用户", "确实做不了就 stop_task"],
      };
    }
    const lastAt = Date.parse(target.updatedAt);
    if (Number.isFinite(lastAt) && state.now - lastAt < REWORK_COOLDOWN_MS) {
      const waitMin = Math.ceil((REWORK_COOLDOWN_MS - (state.now - lastAt)) / 60_000);
      return {
        action: "deny",
        code: "rework_cooldown",
        reason: `${target.taskId} 刚在 ${Math.max(1, Math.round((state.now - lastAt) / 60_000))} 分钟前动过，` +
          `冷却还要 ${waitMin} 分钟：连续重派只会烧轮次，不会更快。`,
        alternatives: ["等冷却", "先 nudge_member 补一句", "确实卡死就 stop_task 换法"],
      };
    }
    return { action: "allow", code: "ok" };
  }

  // ---------- 规则 R3：Goal 唯一（新单必须挂在现有目标上） ----------
  if (intent.kind === "dispatch") {
    // 3a. 拆单阈值：活太大就该拆，而不是靠加轮次硬扛
    const s = intent.scale;
    if (s && (s.acceptance > SPLIT_THRESHOLD.acceptance || s.deliverables > SPLIT_THRESHOLD.deliverables || s.deps > SPLIT_THRESHOLD.deps)) {
      const over: string[] = [];
      if (s.acceptance > SPLIT_THRESHOLD.acceptance) over.push(`验收点 ${s.acceptance}>${SPLIT_THRESHOLD.acceptance}`);
      if (s.deliverables > SPLIT_THRESHOLD.deliverables) over.push(`产物 ${s.deliverables}>${SPLIT_THRESHOLD.deliverables}`);
      if (s.deps > SPLIT_THRESHOLD.deps) over.push(`依赖 ${s.deps}>${SPLIT_THRESHOLD.deps}`);
      return {
        action: "deny",
        code: "dispatch_too_big",
        reason: `这一单超出单张工单的合理体量（${over.join("、")}）：继续加轮次只会撞 turn_limit，应该拆。`,
        alternatives: [
          "拆成 2–3 张子单，用 parentTaskId 挂到同一父单",
          "第一张只做「把范围摸清 + 列出子单」",
        ],
      };
    }
    // 3b. 与某张在办单**确实是同一件事** → 不允许再开新单
    //
    // 2026-11-26 修正（影子模式抓到误伤）：原判据是"本群只要有在办单就拦"，
    // 实机把风铃**合理并行**的两张审计单也判成 dispatch_goal_busy——
    // 一张查桌面端现状、一张查 mihomo 内核，八竿子打不着。
    // 现在要求标题相似度 ≥0.72（复用 assignment-guard 的 bigram 口径）才拦，
    // 相似度不够就放行：并行做两件不同的事是正常的，不该被"本群有活单"一刀切。
    if (state.liveTasks.length > 0 && intent.title) {
      const dup = state.liveTasks.find(
        (t) => assignmentSimilarity(t.title, intent.title ?? "") >= SIMILAR_GOAL,
      );
      if (dup) {
        return {
          action: "transform",
          to: { ...intent, kind: "rework", taskId: dup.taskId },
          code: "dispatch_goal_busy",
          reason:
            `本群已有在办工单 ${dup.taskId}「${shortTitle(dup.title)}」，与这张新单是同一件事。` +
            "同一件事不该再开新单（实机 5 张单说的是同一件事）——请改成在原单上重派。",
        };
      }
    }
    return { action: "allow", code: "ok" };
  }

  // ---------- 其余意图：不拦（wait/ask_user/close/accept 由各自前置闸负责） ----------
  return { action: "allow", code: "ok" };
}

/** 从裁决里取一句给模型看的回话（deny/transform 时用） */
export function verdictMessage(v: Verdict): string | null {
  if (v.action === "allow") return null;
  const alt = "alternatives" in v && v.alternatives?.length ? `\n可选：${v.alternatives.join("；")}` : "";
  return `【编排闸 ${v.code}】${v.reason}${alt}`;
}

/**
 * 数一张简报里点名了几个**目标产物**（2026-11-27 真机）。
 *
 * 旧口径数的是「产出/交付/生成/写出」这几个词——实机那张单写的是
 * 「新建 Word → 周报-新版.docx / 编辑旧文档 → 周报-旧版.docx / …」共 5 个文件，
 * 一个关键词都没有，于是判成 0 个产物、没触发拆单；成员串行做五个文件，
 * 12 轮耗尽 turn_limit 没交回报（文件其实都写出来了）。
 *
 * 文件名是客观信号：把简报里出现的文档类扩展名去重计数。
 *
 * 2026-12-08 修「输入当产物」：原来只要出现文件名就算产物，于是
 * 「对比 package.json、tsconfig.json、… 这五个文件的差异」这种**只读**任务
 * 被数成 4 个产物（实测差一个就撞阈值），好端端一张分析单被自动拆成 2–3 张。
 * 这与 Makefile / GitHub Actions 的做法一致：**输入与产物分开声明**，
 * 只有"要交出去的东西"才算产物。判据是文件名**前面最近的动词**：
 *  - 读/看/分析/对比/审计… → 这是输入，不计；
 *  - 新建/产出/生成/写出/编辑… → 这是产物，计；
 *  - 都没有（如纯列表、只有文件名）→ 按产物计（保守，维持旧行为）。
 * 列表会继承列表头部的动词（"对比 a.json、b.json、c.json" 三个都算输入）。
 */
const INPUT_VERB = /(读取|读一下|读|查看|看下|看一下|分析|对比|比较|审计|检查|核对|参考|依据|基于|梳理|评估|排查|定位|统计|汇总|read|inspect|analy[sz]e|compare|check|audit|review)/gi;
const OUTPUT_VERB = /(产出|交付|生成|写出|写一份|写个|写入|新建|创建|编辑|修改|做一份|做一个|做成|输出|保存|导出|归档|produce|generate|write|create|edit|save|export|build)/gi;

/**
 * 把简报切成「一段一动作」的小段，并给每段标上极性：
 *  - "对比 a.json、b.json、c.json" 里三个文件都跟着「对比」→ 输入；
 *  - "读 x.json、y.json，然后产出 报告.md" 里逗号/然后切开，后者才是产物。
 * 段内没有动词时**继承上一段的极性**（"新建 Word → 周报-新版.docx" 的箭头后面
 * 只有文件名，它仍然属于前面那个"新建"）。
 */
function segmentPolarity(brief: string): { start: number; end: number; output: boolean }[] {
  const parts: { start: number; end: number; output: boolean }[] = [];
  const sep = /[。；;\n，,→]/g;
  let cursor = 0;
  const cuts: [number, number][] = [];
  for (const m of brief.matchAll(sep)) {
    cuts.push([cursor, m.index ?? 0]);
    cursor = (m.index ?? 0) + m[0].length;
  }
  cuts.push([cursor, brief.length]);
  let inherited: boolean | null = null;
  for (const [s, e] of cuts) {
    const seg = brief.slice(s, e);
    let li = -1;
    let lo = -1;
    for (const m of seg.matchAll(INPUT_VERB)) li = m.index ?? -1;
    for (const m of seg.matchAll(OUTPUT_VERB)) lo = m.index ?? -1;
    let output: boolean;
    if (li < 0 && lo < 0) {
      if (inherited === null) {
        parts.push({ start: s, end: e, output: true }); // 全文没有动词线索：按产物计（旧行为）
        continue;
      }
      output = inherited;
    } else {
      output = lo >= li;
    }
    inherited = output;
    parts.push({ start: s, end: e, output });
  }
  return parts;
}

export function countBriefDeliverables(brief: string): number {
  const text = String(brief ?? "");
  const re = /[^\s，。；、"'（）()：:]+\.(?:docx|docm|xlsx|xlsm|pptx|md|pdf|csv|txt|html|json)/gi;
  const segments = segmentPolarity(text);
  const out = new Set<string>();
  for (const m of text.matchAll(re)) {
    const name = m[0].toLowerCase();
    if (out.has(name)) continue;
    const at = m.index ?? 0;
    const seg = segments.find((s) => at >= s.start && at <= s.end);
    if (seg && !seg.output) continue; // 输入文件不计
    out.add(name);
  }
  return out.size;
}

/**
 * 数一张简报里有几段**串行依赖**（"先…再…" / "拿到…后" / "基于上一步"）。
 *
 * 2026-12-08 修：原来的正则 `先[^。]{0,14}再` 在 `String.match(g)` 下**最多只能命中 1 次**
 * ——它会把"先 A 再 B 再 C 再 D"整段当成一个匹配吃掉（实测 4 步的简报也只数出 1），
 * 而阈值是 `deps > 2`，等于这个信号**从来没触发过**。它不是"偏激进"，是**失灵**。
 *
 * 现在按"连接词出现次数"数：先/再/然后/接着/之后 这些词出现的次数减 1 就是步骤衔接数，
 * 再与"先…再…"结构命中数取大。宁可保守（不虚高），因为拆单本身有成本。
 */
export function countBriefDeps(brief: string): number {
  const text = String(brief ?? "");
  // ① 显式串行结构：先…再… / 拿到…后 / 基于上一步
  const structural = (text.match(/先[^。；\n]{0,20}?再|拿到[^。；\n]{0,16}?后|基于上一步/gu) ?? []).length;
  // ② 连接词计数：把一句里的多步拆开数（先 A 再 B 再 C = 3 个连接词 → 2 段衔接）
  const connectors = (text.match(/(先|再|然后|接着|之后|随后|最后)/gu) ?? []).length;
  const chained = connectors > 1 ? connectors - 1 : 0;
  return Math.max(structural, chained);
}

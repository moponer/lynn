// 规划员（Planner，2026-12-13）。
//
// 目标（用户口径）：独立规划员产出结构化作战计划（BattlePlan），风铃不自己又规划又指挥又验收。
// 对标 CrewAI CrewPlanner：用一个**独立的、只规划不执行**的便宜模型跑规划，产出结构化 plan。
//
// 设计约束（与 advisor 同款纪律）：
//  - 一次独立模型调用（复用 llm.streamChat），不给工具、不碰状态；
//  - 只认严格 JSON；解析不了/校验不过 → 重试 ≤2 → 仍不行**降级为单步计划**（不阻断主流程）；
//  - 模型连接由调用方用 modelForRole("worker") 传入（缺省回落默认），本模块不碰设置。
//
// 本文件把"调模型"抽象成 PlannerChatFn，方便脱离内核单测（mock）。

import { validateBattlePlan, type BattlePlan, type PlanStep } from "./battle-plan";

/** 一次聊天调用的最小接口（streamChat 的裁剪；测试可 mock） */
export type PlannerChatFn = (input: { system: string; user: string }) => Promise<string>;

export interface PlanRequest {
  /** 用户给的目标（原话或提炼） */
  objective: string;
  /** 材料摘要（工作区里看到的东西、简报要点） */
  materialSummary: string;
  /** 可用成员与能力（"阿计：能写能跑命令；调研员：能上网"—让规划员按能力分派） */
  roster: string;
  /** 规模提示（small/medium/large；影响步数与人数） */
  scale?: "small" | "medium" | "large";
}

export const PLANNER_SYSTEM_PROMPT = [
  "你是任务规划员，只做规划，不执行、不评价、不闲聊。",
  "给你一个目标和可用成员，你要产出一份**可执行的作战计划**：先列事实，再分步。",
  "",
  "规则：",
  "- 事实三栏：given（已知/已确认）、toVerify（要先查清）、assumptions（假设，未证实不能当结论）；",
  "- 分步：每步一个明确目标、一个可交付产出、一个负责人、依赖哪几步、逐条判据；",
  "- 依赖决定串并行：能并行的步 dependsOn 互不指向；有先后就写依赖；",
  "- **不必用光所有成员；按验收项与依赖定步数，别为凑人数加步**；",
  "- 步骤 id 用 S1/S2…；owner 填 roster 里的成员名（没有合适的填「待招」）。",
  "",
  "输出严格 JSON（不要代码块、不要解释）：",
  '{"objective":"一句话","facts":{"given":[],"toVerify":[],"assumptions":[]},',
  ' "steps":[{"id":"S1","goal":"","output":"","owner":"","dependsOn":[],"acceptance":[""]}]}',
].join("\n");

/** 从模型输出里抽出 JSON 对象（容忍代码块围栏/前后废话），抽不出返回 null */
export function extractPlanJson(raw: string): unknown | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  // 去掉 ```json ... ``` 围栏
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** 把模型吐的原始对象规整成 BattlePlan（补 id/version/时间；字段缺失留空交校验兜底） */
export function normalizePlan(raw: unknown, id: string, now: string): BattlePlan | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const factsRaw = (o.facts ?? {}) as Record<string, unknown>;
  const strArr = (v: unknown): string[] =>
    Array.isArray(v) ? v.map((x) => String(x ?? "").trim()).filter(Boolean) : [];
  const stepsRaw = Array.isArray(o.steps) ? o.steps : [];
  const steps: PlanStep[] = stepsRaw.map((s, i) => {
    const r = (s ?? {}) as Record<string, unknown>;
    return {
      id: String(r.id ?? `S${i + 1}`).trim(),
      goal: String(r.goal ?? "").trim(),
      output: String(r.output ?? "").trim(),
      owner: String(r.owner ?? "待招").trim() || "待招",
      dependsOn: strArr(r.dependsOn),
      acceptance: strArr(r.acceptance),
    };
  });
  return {
    id,
    objective: String(o.objective ?? "").trim(),
    facts: {
      given: strArr(factsRaw.given),
      toVerify: strArr(factsRaw.toVerify),
      assumptions: strArr(factsRaw.assumptions),
    },
    steps,
    version: 1,
    status: "active",
    createdAt: now,
    updatedAt: now,
  };
}

/** 降级单步计划：规划员彻底失败时，用"一步做完"兜底（风铃可手派，不阻断） */
export function fallbackSingleStepPlan(req: PlanRequest, id: string, now: string): BattlePlan {
  return {
    id,
    objective: req.objective || "完成用户目标",
    facts: { given: [], toVerify: [], assumptions: [] },
    steps: [
      {
        id: "S1",
        goal: req.objective || "完成用户目标",
        output: "按用户要求交付",
        owner: "待招",
        dependsOn: [],
        acceptance: ["目标达成且有可核对产出"],
      },
    ],
    version: 1,
    status: "active",
    createdAt: now,
    updatedAt: now,
  };
}

export interface ProducePlanResult {
  /** 永不为 null：最差也是降级单步计划 */
  plan: BattlePlan;
  /** 是否降级（规划员失败，用了单步兜底） */
  degraded: boolean;
  /** 尝试了几次（诊断用） */
  attempts: number;
  /** 每次失败原因（诊断用） */
  errors: string[];
}

/**
 * 产出作战计划：调规划员（注入的 chat）→ 解析 → 规整 → 校验；不合格重试 ≤2；仍不行降级单步。
 * 纯逻辑（chat 注入），可单测。返回 plan 永不为 null（最差也是降级单步）。
 */
export async function produceBattlePlan(
  req: PlanRequest,
  chat: PlannerChatFn,
  opts: { id?: string; now?: string; maxAttempts?: number } = {},
): Promise<ProducePlanResult> {
  const id = opts.id ?? `bp-${Date.now().toString(36)}`;
  const now = opts.now ?? new Date().toISOString();
  const maxAttempts = opts.maxAttempts ?? 3;
  const errors: string[] = [];
  const user = [
    `目标：${req.objective}`,
    `可用成员：${req.roster || "（未知）"}`,
    req.scale ? `规模：${req.scale}` : "",
    `材料摘要：\n${req.materialSummary || "（无）"}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let raw = "";
    try {
      raw = await chat({ system: PLANNER_SYSTEM_PROMPT, user });
    } catch (err) {
      errors.push(`调用失败：${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    const parsed = extractPlanJson(raw);
    if (!parsed) {
      errors.push("输出不是合法 JSON");
      continue;
    }
    const plan = normalizePlan(parsed, id, now);
    if (!plan) {
      errors.push("规整失败");
      continue;
    }
    const invalid = validateBattlePlan(plan);
    if (invalid) {
      errors.push(invalid);
      continue;
    }
    return { plan, degraded: false, attempts: attempt, errors };
  }
  // 全部失败 → 降级单步（不阻断主流程）
  return {
    plan: fallbackSingleStepPlan(req, id, now),
    degraded: true,
    attempts: maxAttempts,
    errors,
  };
}

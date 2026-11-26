/**
 * L2 编排复盘（P3，2026-11-26）：结案/打回/卡住时由**代码**汇总事实，规则产出一条
 * ≤80 字的编排教训，落 `<dataRoot>/projects/<projectId>/orchestration-lessons.jsonl`。
 *
 * 为什么代码写、不靠模型记：模型在收尾时最容易省掉"复盘"这一步；而打回几轮、卡在哪个
 * 成因、证据核了几条，全是内核已有的结构化事实。规则先产出候选，省一次模型调用；
 * 质量不够时再考虑便宜模型润色（本节先不做，避免给收尾加一次网络请求）。
 *
 * 读取侧：派单时把最近 3 条（≤300 字）拼进成员首条 user——只影响这一次派单的简报，
 * 不进 system、不常驻，不破坏前缀缓存。
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import { renameWithRetry } from "./fs-atomic";
import * as path from "node:path";

export type OrchestrationLessonKind = "split" | "dispatch" | "accept" | "blocked" | "rework";

export interface OrchestrationLesson {
  id: string;
  taskId: string;
  kind: OrchestrationLessonKind;
  /** 什么情况下该想起这条（人话） */
  when: string;
  /** 一句话教训（≤80 字） */
  lesson: string;
  /** 依据（任务/轮次/成因/证据计数） */
  evidence: string;
  at: string;
}

export interface LessonFacts {
  taskId: string;
  kind: OrchestrationLessonKind;
  status: string;
  rejectRounds: number;
  blockedReason?: string;
  reportState?: string;
  reworkItems: string[];
  evidence: { verified: number; total: number };
  member?: string;
  scale?: string;
}

export const MAX_ORCHESTRATION_LESSONS = 100;
export const MAX_LESSONS_IN_BRIEF = 3;
export const MAX_LESSONS_BRIEF_CHARS = 300;

export function orchestrationLessonsFile(dataRoot: string, projectId?: string): string {
  return path.join(dataRoot, "projects", projectId || "_global", "orchestration-lessons.jsonl");
}

function clip(text: string, max: number): string {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

export function readOrchestrationLessons(
  dataRoot: string,
  projectId: string | undefined,
  limit = MAX_ORCHESTRATION_LESSONS,
): OrchestrationLesson[] {
  try {
    const file = orchestrationLessonsFile(dataRoot, projectId);
    if (!fs.existsSync(file)) return [];
    const rows: OrchestrationLesson[] = [];
    for (const line of fs.readFileSync(file, "utf-8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as OrchestrationLesson;
        if (row && typeof row.lesson === "string" && row.kind) rows.push(row);
      } catch {
        /* 坏行跳过 */
      }
    }
    return rows.slice(-limit);
  } catch {
    return [];
  }
}

/** 追加（去重 + 上限）。返回新增条数；写失败不抛（复盘不能反过来影响收尾）。 */
export function appendOrchestrationLessons(
  dataRoot: string,
  projectId: string | undefined,
  lessons: readonly Omit<OrchestrationLesson, "id" | "at">[],
): number {
  if (!lessons.length) return 0;
  const existing = readOrchestrationLessons(dataRoot, projectId);
  const seen = new Set(existing.map((l) => `${l.kind}|${clip(l.lesson, 120)}`));
  const now = new Date().toISOString();
  const added: OrchestrationLesson[] = [];
  for (const l of lessons) {
    const key = `${l.kind}|${clip(l.lesson, 120)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    added.push({
      ...l,
      id: `ol-${Date.now().toString(36)}-${crypto.randomBytes(2).toString("hex")}`,
      at: now,
      lesson: clip(l.lesson, 80),
      when: clip(l.when, 80),
      evidence: clip(l.evidence, 160),
    });
  }
  if (!added.length) return 0;
  const next = [...existing, ...added].slice(-MAX_ORCHESTRATION_LESSONS);
  try {
    const file = orchestrationLessonsFile(dataRoot, projectId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, next.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf-8");
    renameWithRetry(tmp, file);
  } catch {
    return 0;
  }
  return added.length;
}

/** 规则候选：每个事实最多产出 1–2 条；干净的成功（0 打回、证据齐）不产出。 */
export function deriveOrchestrationLessons(facts: LessonFacts): Omit<OrchestrationLesson, "id" | "at">[] {
  const out: Omit<OrchestrationLesson, "id" | "at">[] = [];
  const ev = `${facts.taskId} · ${facts.status}${facts.rejectRounds ? ` · 打回 ${facts.rejectRounds} 轮` : ""}${
    facts.blockedReason ? ` · ${facts.blockedReason}` : ""
  } · 证据 ${facts.evidence.verified}/${facts.evidence.total}`;
  const push = (kind: OrchestrationLessonKind, when: string, lesson: string) =>
    out.push({ taskId: facts.taskId, kind, when, lesson, evidence: ev });

  if (facts.blockedReason === "model_error") {
    push(
      "blocked",
      "成员没跑起来 / 端点报 426·429·401",
      "模型端点故障先换端点或等恢复，别把「没交回报」归因给成员，更别立刻打回重派。",
    );
  }
  if (facts.blockedReason === "crash") {
    push("blocked", "成员进程崩溃", "进程崩溃先看 journal 已确认的产出，接着补做；别从零勘察，也别当成没干活。");
  }
  if (facts.blockedReason === "timeout") {
    push("blocked", "到硬截止仍未收尾", "长任务/长命令要分片，先把已确认的写进文件；别把唯一产出押在最后一轮。");
  }
  if (facts.blockedReason === "no_report") {
    push(
      "dispatch",
      "成员跑完没交回报",
      "简报里把 submit_report 的交付格式写死（结论+证据+未完成），并点名「最后一轮必须交」。",
    );
  }
  if (facts.blockedReason === "member_stuck") {
    push(
      "dispatch",
      "成员报缺料 / 受阻",
      "派单前先 probe_path 或补只读授权；简报写清材料完整路径与「缺料就立刻回报，别猜」。",
    );
  }
  if (facts.blockedReason === "same_blocker") {
    push("rework", "同一卡点连续两次", "同一卡点连续两次就停止返工：换方法/补能力/升级用户，不要原样再派。");
  }
  if (facts.kind === "rework") {
    if (facts.rejectRounds >= 2) {
      push(
        "rework",
        "同一单打回 ≥2 轮",
        "同一单打回 2 轮以上：派单时把未过项直接写进【完成标准】，验收只按这几条判，别整段重做。",
      );
    }
    if (facts.reworkItems.some((x) => /证据|路径|文件|引用|出处/.test(x))) {
      push(
        "rework",
        "打回原因是证据/路径问题",
        "证据类打回反复出现：简报要求每条完成标准配 checkId + 可核验证据（文件+行号/命令输出）。",
      );
    }
    if (!facts.reworkItems.length) {
      push(
        "rework",
        "打回但没填未过项",
        "打回时把 failedChecks/notDone 填上（只改这几条）；不填成员只能整段重做，燃轮次也难收敛。",
      );
    }
  }
  if (facts.kind === "accept") {
    if (facts.evidence.total > 0 && facts.evidence.verified < facts.evidence.total) {
      push(
        "accept",
        "验收时证据未全核验",
        "accept 前逐条核证据（文件存在 ≠ 内容对）；未核验的证据不算数，别让骨架稿混过验收。",
      );
    }
    if (facts.reportState === "reserved") {
      push(
        "accept",
        "收下的是【完成有保留】",
        "收下【完成有保留】前先读 notDone：遗留项要么本轮补，要么明确写进下一次派单，别默默归档。",
      );
    }
  }
  return out;
}

/** 派单简报里的经验块：最近 3 条，≤300 字；空则返回空串。 */
export function lessonsForBrief(lessons: readonly OrchestrationLesson[]): string {
  const picked = lessons.slice(-MAX_LESSONS_IN_BRIEF);
  if (!picked.length) return "";
  const header = "【同项目编排经验（最近 3 条；派单/验收时参考）】";
  const lines = picked.map((l) => `- ${clip(l.lesson, 80)}`);
  let text = [header, ...lines].join("\n");
  if (text.length > MAX_LESSONS_BRIEF_CHARS) {
    text = `${text.slice(0, MAX_LESSONS_BRIEF_CHARS - 1)}…`;
  }
  return text;
}

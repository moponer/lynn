/**
 * 运行 journal（P1，2026-11-26）：成员执行**每轮**追加一条到 `tasks/<id>/run.jsonl`，
 * 崩溃/被宿主判死时用尾部记录组「未完成但已确认」的回报——不再"跑了很久，一崩全丢"。
 *
 * 设计：
 *  - append-only，单行一个 JSON；2MB 轮转（`run.1.jsonl`，只留一份备份）；
 *  - 纯 IO 与纯函数分层：append/read 碰磁盘，buildRunJournalFallback 不碰；
 *  - 写失败绝不阻塞成员执行（调用方 best-effort），journal 是兜底不是主链路。
 *
 * 与 task 卷宗的关系：journal 是"这次执行走到哪"的过程流水，权威状态仍在 task/run；
 * 它只回答"崩溃前最后确认了什么、写了哪些文件"。
 */
import * as fs from "node:fs";
import * as path from "node:path";

export const RUN_JOURNAL_MAX_BYTES = 2 * 1024 * 1024;

export interface RunJournalToolCall {
  name: string;
  ok: boolean;
  ms: number;
}

export interface RunJournalUsage {
  prompt: number;
  completion: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface RunJournalEntry {
  /** 本单第几轮（从 1 开始） */
  turn: number;
  at: string;
  /** 执行成员（验收员/确认者同单时用来区分） */
  member?: string;
  assistantText: string;
  toolCalls: RunJournalToolCall[];
  usage: RunJournalUsage;
  /** 截至本轮已写出的文件（崩溃兜底用；只在末尾快照，不逐文件记） */
  producedFiles?: string[];
}

function backupOf(file: string): string {
  return `${file.replace(/\.jsonl$/i, "")}.1.jsonl`;
}

/** 追加一条；写失败抛给调用方（调用方会吞掉，不影响主流程） */
export function appendRunJournal(
  file: string,
  entry: RunJournalEntry,
  opts: { maxBytes?: number } = {},
): void {
  const maxBytes = opts.maxBytes ?? RUN_JOURNAL_MAX_BYTES;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > maxBytes) {
      const backup = backupOf(file);
      try {
        fs.unlinkSync(backup);
      } catch {
        /* 没有旧备份 */
      }
      try {
        fs.renameSync(file, backup);
      } catch {
        /* 轮转失败就继续追加，别丢记录 */
      }
    }
  } catch {
    /* stat 失败按不轮转处理 */
  }
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, "utf-8");
}

/** 读最近 limit 条（含轮转前的备份；坏行跳过） */
export function readRunJournalTail(file: string, limit = 200): RunJournalEntry[] {
  const out: RunJournalEntry[] = [];
  for (const f of [backupOf(file), file]) {
    try {
      const text = fs.readFileSync(f, "utf-8");
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as RunJournalEntry;
          if (parsed && typeof parsed.turn === "number") out.push(parsed);
        } catch {
          /* 坏行跳过 */
        }
      }
    } catch {
      /* 文件不存在 */
    }
  }
  return out.slice(-limit);
}

export interface RunJournalFallback {
  report: string;
  turns: number;
  producedFiles: string[];
  usage: RunJournalUsage;
}

/**
 * 从 journal 尾部组「未完成但已确认」回报。
 *
 * 取最后一条有文本或有工具动作的记录作为"最后进展"；已写文件取全程并集
 * （最后一轮可能还没写文件，但前面几轮写过，不能丢）。没有任何有效记录 → null，
 * 调用方保持原有崩溃路径（不伪造回报）。
 */
export function buildRunJournalFallback(
  entries: readonly RunJournalEntry[],
  opts: { reason: string; taskId?: string },
): RunJournalFallback | null {
  if (!entries.length) return null;
  const last = [...entries].reverse().find((e) => (e.assistantText ?? "").trim() !== "" || (e.toolCalls?.length ?? 0) > 0);
  if (!last) return null;
  const usage = entries.reduce<RunJournalUsage>(
    (acc, e) => ({
      prompt: acc.prompt + (e.usage?.prompt ?? 0),
      completion: acc.completion + (e.usage?.completion ?? 0),
      cacheRead: acc.cacheRead + (e.usage?.cacheRead ?? 0),
      cacheWrite: acc.cacheWrite + (e.usage?.cacheWrite ?? 0),
    }),
    { prompt: 0, completion: 0, cacheRead: 0, cacheWrite: 0 },
  );
  const producedFiles = [...new Set(entries.flatMap((e) => e.producedFiles ?? []))];
  const lastTools = (last.toolCalls ?? [])
    .slice(-5)
    .map((t) => `- ${t.name}${t.ok ? "" : "（失败）"}`)
    .join("\n");
  const report = [
    `【未完成但已确认】执行进程异常退出（${opts.reason}）。以下是 journal 记录的最后进展：`,
    `第 ${last.turn} 轮${last.member ? ` · ${last.member}` : ""} · ${last.at}`,
    (last.assistantText ?? "").trim() ? `最后说明：${(last.assistantText ?? "").trim().slice(0, 800)}` : "",
    lastTools ? `最后动作：\n${lastTools}` : "",
    producedFiles.length
      ? `已写出文件（${producedFiles.length}）：\n${producedFiles.map((f) => `- ${f}`).join("\n")}`
      : "已写出文件：无",
    "以上是崩溃前 journal 记录的已确认产出；工单未完成，可据此决定补做/重派。",
  ]
    .filter(Boolean)
    .join("\n\n");
  return { report, turns: last.turn, producedFiles, usage };
}

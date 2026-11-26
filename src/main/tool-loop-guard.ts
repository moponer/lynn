/**
 * 工具循环闸（P2，2026-11-26）：成员反复用同一工具、同一参数、得到同一结果时，
 * 提示它换做法；连续第 5 次直接中止该调用并强制收尾（只许 submit_report）。
 *
 * 与 repetition.ts 分工：
 *  - repetition.ts 管"输出文本复读"（模型话术打转）；
 *  - 本模块管"动作打转"（read_file 同一个文件 8 次、run_command 同一条失败命令反复跑）。
 *
 * 判定口径刻意是 **工具 + 参数 + 结果** 三者都相同：参数相同但结果变了（文件被改过）
 * 不算循环；参数变了（换 offset / 换路径）也不算。
 */
import * as crypto from "node:crypto";

export interface LoopGuardDecision {
  /** 连续同工具+同参+同结果的次数（before 时是"本次将是第几次"） */
  count: number;
  action: "ok" | "warn" | "abort";
}

/** 递归排序对象键，保证 {a,b} 与 {b,a} 归一化一致 */
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => stable(v));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      out[k] = stable((value as Record<string, unknown>)[k]);
    }
    return out;
  }
  return value;
}

/**
 * 归一化工具参数：字符串 trim；command 折叠空白（同一条命令换行/多空格不算新做法）；
 * 键序稳定。导出给测试与日志用。
 */
export function normalizeToolArgs(args: Record<string, unknown>): string {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args ?? {})) {
    out[k] = typeof v === "string" ? v.trim() : v;
  }
  if (typeof out.command === "string") {
    out.command = (out.command as string).replace(/\s+/g, " ").trim();
  }
  return JSON.stringify(stable(out));
}

function outcomeHash(text: string): string {
  // 只取前 4000 字：大文件/长输出尾部差异不应把"同一结果"判成新结果。
  // 时间戳归一化：list_dir 的输出带 mtime，跨分钟重看同一目录仍是"同一个结果"。
  const normalized = String(text ?? "")
    .slice(0, 4000)
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?/g, "[time]");
  return crypto.createHash("sha1").update(normalized).digest("hex");
}

/** 每个成员执行实例一份；不同单/不同轮互不影响 */
export class ToolLoopGuard {
  private tool = "";
  private argsKey = "";
  private outcomeKey = "";
  private count = 0;

  /**
   * 执行前：上一轮已连续 4 次同工具+同参+同结果 → 本次（第 5 次）直接中止，
   * 不再把时间花在同一次调用上。
   */
  before(tool: string, argsKey: string): LoopGuardDecision {
    if (tool === this.tool && argsKey === this.argsKey && this.count >= 4) {
      return { count: this.count + 1, action: "abort" };
    }
    return { count: this.count, action: "ok" };
  }

  /** 执行后：累计连续次数；第 3 次返回 warn（让调用方把"换个做法"塞回工具结果） */
  after(tool: string, argsKey: string, outcome: string): LoopGuardDecision {
    const key = outcomeHash(outcome);
    if (tool === this.tool && argsKey === this.argsKey && key === this.outcomeKey) {
      this.count += 1;
    } else {
      this.tool = tool;
      this.argsKey = argsKey;
      this.outcomeKey = key;
      this.count = 1;
    }
    return { count: this.count, action: this.count === 3 ? "warn" : this.count >= 5 ? "abort" : "ok" };
  }
}

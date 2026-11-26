/**
 * 预派发（P2，2026-11-26）：派单前把"材料在哪、里面有什么"先读出来，塞进成员简报。
 *
 * 实机痛点：成员每单前 1–2 轮常花在 `list_dir` / `read_file` 找材料上（一单 12 轮里 3–4 轮），
 * 而这些是**只读且便宜**的动作，内核在 spawn 前做掉即可。
 *
 * 安全边界（不扩大）：
 *  - 只允许 list_dir / read_file / probe_path 三类只读动作，**绝不写、绝不跑命令**；
 *  - list_dir / read_file 走成员同一套 resolveReadable（工作区 ∪ 只读根），越界直接拒绝；
 *  - probe_path 只 stat（存在/类型/大小），不读内容；
 *  - 输出总预算 6000 字符，避免把简报本身变成大文件。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { resolveReadable } from "./toolkit";

export const PRE_DISPATCH_TOOLS = ["list_dir", "read_file", "probe_path"] as const;
export const PRE_DISPATCH_MAX_ITEMS = 4;
const MAX_READ_CHARS = 6000;
const MAX_LIST_ENTRIES = 200;
const MAX_TOTAL_CHARS = 6000;
/** 超过这个大小只读开头一段（预派发是"先看一眼"，不是搬运） */
const BIG_FILE_BYTES = 512 * 1024;

export interface PreDispatchContext {
  /** 成员工作区（读的边界之一） */
  workdir: string;
  /** 本单只读根（工作区外的材料） */
  readRoots?: string[];
  /** 总字符预算（测试可调小） */
  maxChars?: number;
}

interface PreDispatchItem {
  tool?: unknown;
  args?: unknown;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…（已截断）`;
}

function readHead(file: string, bytes: number): Buffer {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

/** 执行一条只读探路；返回人话结果（失败也如实写，不抛） */
function runOne(item: PreDispatchItem, ctx: PreDispatchContext): string {
  const tool = String(item.tool ?? "").trim();
  if (!(PRE_DISPATCH_TOOLS as readonly string[]).includes(tool)) {
    return `- ${tool || "（空）"}：不允许（只允许 ${PRE_DISPATCH_TOOLS.join(" / ")}）`;
  }
  const args = item.args && typeof item.args === "object" && !Array.isArray(item.args)
    ? (item.args as Record<string, unknown>)
    : {};
  const target = String(args.path ?? "").trim();
  if (!target) return `- ${tool}：args.path 必填`;

  if (tool === "probe_path") {
    if (!target.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(target)) {
      return `- probe_path ${target}：要绝对路径（相对路径先由成员在工作区里找）`;
    }
    try {
      const st = fs.statSync(target);
      return `- probe_path ${target}：存在，${st.isDirectory() ? "目录" : `文件 ${st.size} 字节`}`;
    } catch {
      return `- probe_path ${target}：不存在或没权限 stat`;
    }
  }

  let full: string;
  try {
    full = resolveReadable(ctx.workdir, ctx.readRoots ?? [], target).full;
  } catch (err) {
    return `- ${tool} ${target}：路径不在工作区/只读根（${err instanceof Error ? err.message : String(err)}）`;
  }

  if (tool === "list_dir") {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(full, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch (err) {
      return `- list_dir ${target}：读不了（${err instanceof Error ? err.message : String(err)}）`;
    }
    const shown = entries.slice(0, MAX_LIST_ENTRIES).map((d) => {
      if (d.isDirectory()) return `  - ${d.name}/（目录）`;
      let size = "";
      try {
        size = `（${fs.statSync(path.join(full, d.name)).size} 字节）`;
      } catch {
        /* 大小读不到就不写 */
      }
      return `  - ${d.name}${size}`;
    });
    return [
      `- list_dir ${target}：${entries.length} 项`,
      ...shown,
      ...(entries.length > MAX_LIST_ENTRIES ? [`  …另有 ${entries.length - MAX_LIST_ENTRIES} 项未列`] : []),
    ].join("\n");
  }

  // read_file
  let st: fs.Stats;
  try {
    st = fs.statSync(full);
  } catch (err) {
    return `- read_file ${target}：读不了（${err instanceof Error ? err.message : String(err)}）`;
  }
  if (!st.isFile()) return `- read_file ${target}：不是文件`;
  let buf: Buffer;
  try {
    buf = readHead(full, st.size > BIG_FILE_BYTES ? MAX_READ_CHARS : Math.min(st.size, MAX_READ_CHARS));
  } catch (err) {
    return `- read_file ${target}：读不了（${err instanceof Error ? err.message : String(err)}）`;
  }
  if (buf.includes(0)) return `- read_file ${target}：二进制文件，不预读（${st.size} 字节）`;
  const text = clip(buf.toString("utf-8"), MAX_READ_CHARS);
  return `- read_file ${target}${st.size > BIG_FILE_BYTES ? "（大文件，只读开头）" : ""}：\n\`\`\`\n${text}\n\`\`\``;
}

/** 执行预派发。没有有效条目返回空串（调用方据此不追加简报）。 */
export function runPreDispatch(items: unknown, ctx: PreDispatchContext): string {
  if (!Array.isArray(items) || items.length === 0) return "";
  const max = Math.max(200, ctx.maxChars ?? MAX_TOTAL_CHARS);
  const lines: string[] = ["【预派发 · 只读探路（spawn 前已执行，直接引用；不要重复勘察同一批路径）】"];
  let used = lines[0].length;
  for (const raw of items.slice(0, PRE_DISPATCH_MAX_ITEMS)) {
    if (!raw || typeof raw !== "object") continue;
    const text = runOne(raw as PreDispatchItem, ctx);
    if (used + text.length + 1 > max) {
      lines.push("…（预派发输出已达预算上限，剩余条目未执行）");
      break;
    }
    lines.push(text);
    used += text.length + 1;
  }
  return lines.join("\n").slice(0, max);
}

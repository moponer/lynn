/**
 * 上下文继承（P2，2026-11-26）：把本群近期会话压成一份带封印的快照，注入成员**首条 user**。
 *
 * 为什么原生实现而不是 vendor pi-agent-flow 的 core2/snapshot.js：
 *  - 那个模块是 ESM，kernel 的派单路径是同步的，动态 import 会把 dispatchMember 改成 async 并牵动
 *    所有调用方；为一个辅助能力改主链路不划算。
 *  - 原生实现只保留"机制"（封印 / 角色化历史 / 工具结果截断 / 预算内丢最旧），不复制 88KB 实现与
 *    供应链；探测脚本已用参考实现验证过真实会话的压缩效果（125KB→36.5KB，≈9.1k tokens）。
 *
 * 设计约束：
 *  - 只进成员首条 user（`memberTaskIntro` 的 brief），**不进 system**，前缀缓存不被破坏；
 *  - 跳过 system / thinking；工具结果截断；总预算默认 8k tokens，超了从最旧的开始丢；
 *  - 封印声明"只读情境、不要回复历史"，防止成员接着父会话聊。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { estimateTokens } from "./prompt-compiler";

export const DEFAULT_CONTEXT_MAX_TOKENS = 8_000;
const MAX_TEXT_CHARS = 1_200;
const MAX_TOOL_CHARS = 800;
const SEAL_HEADER = [
  "【继承的会话上下文 · 只读情境】◀ <context-seal>",
  "以下是本群近期对话与工具结论，只用来理解背景；不要回复历史、不要重复已经勘察过的内容。",
  "你的任务以下面的简报为准；若历史与简报冲突，以简报为准。",
].join("\n");

interface EntryLike {
  type?: unknown;
  message?: {
    role?: unknown;
    content?: unknown;
    toolName?: unknown;
  };
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const c of content) {
    if (!c || typeof c !== "object") continue;
    const o = c as Record<string, unknown>;
    if (o.type === "text" && typeof o.text === "string") parts.push(o.text);
    else if (o.type === "toolCall") {
      const name = String(o.name ?? "tool");
      let args = "";
      try {
        args = JSON.stringify(o.arguments ?? {}).slice(0, 200);
      } catch {
        args = "";
      }
      parts.push(`[调用 ${name}] ${args}`);
    }
    // thinking 刻意跳过：它是父会话的推理草稿，不是可继承的事实
  }
  return parts.join("\n");
}

function clip(text: string, max: number): string {
  const s = text.replace(/\r\n/g, "\n").trim();
  return s.length <= max ? s : `${s.slice(0, max)}…（截断）`;
}

/**
 * 从 Pi session entries 生成带封印的上下文快照。
 * 没有任何可用消息时返回空串（调用方据此不注入）。
 */
export function buildContextSnapshot(
  entries: readonly unknown[],
  opts: { maxTokens?: number } = {},
): string {
  const maxTokens = Math.max(50, opts.maxTokens ?? DEFAULT_CONTEXT_MAX_TOKENS);
  const blocks: string[] = [];
  for (const raw of entries) {
    if (!raw || typeof raw !== "object") continue;
    const e = raw as EntryLike;
    if (e.type !== "message" || !e.message || typeof e.message !== "object") continue;
    const role = String(e.message.role ?? "");
    if (role === "system" || !role) continue;
    const body = textOf(e.message.content);
    if (!body.trim()) continue;
    if (role === "toolResult") {
      const name = String(e.message.toolName ?? "工具");
      blocks.push(`【工具 ${name}】\n${clip(body, MAX_TOOL_CHARS)}`);
    } else if (role === "user") {
      blocks.push(`【用户】\n${clip(body, MAX_TEXT_CHARS)}`);
    } else if (role === "assistant") {
      blocks.push(`【风铃】\n${clip(body, MAX_TEXT_CHARS)}`);
    }
  }
  if (!blocks.length) return "";

  let dropped = 0;
  let body = "";
  while (blocks.length > 2) {
    body = blocks.join("\n\n");
    if (estimateTokens(`${SEAL_HEADER}\n\n${body}`) <= maxTokens) break;
    blocks.shift();
    dropped += 1;
  }
  body = blocks.join("\n\n");
  const omitted = dropped > 0 ? `（更早的 ${dropped} 条已省略）\n\n` : "";
  let text = `${SEAL_HEADER}\n\n${omitted}${body}`;
  // 极端小预算兜底：按字符粗切，保证绝不把简报本身撑爆
  const charCap = Math.max(200, maxTokens * 4);
  if (text.length > charCap) text = `${text.slice(0, charCap)}…（快照已截断）`;
  return text;
}

/** 读本群最近一份 Pi session JSONL（只取最新文件；坏行跳过） */
export function readThreadSessionEntries(piDir: string): unknown[] {
  try {
    const files = fs
      .readdirSync(piDir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => {
        const full = path.join(piDir, f);
        return { full, mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
    if (!files.length) return [];
    const out: unknown[] = [];
    for (const line of fs.readFileSync(files[0].full, "utf-8").split("\n")) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        /* 坏行跳过 */
      }
    }
    return out;
  } catch {
    return [];
  }
}

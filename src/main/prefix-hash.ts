/**
 * 前缀指纹（2026-11-17 / P1-5）。
 *
 * 用途：判断"这次请求的前缀与上次是否一致"。命中率掉下来时，
 * 光看 usage 的 hitRate 只能知道"掉了"，不知道"从哪条开始掉的"。
 * 有了指纹 + 变动原因，日志里能直接回答：
 *   cache_prefix_changed{ from:"a1b2", to:"c3d4", reason:"fold" }
 *
 * 只做轻量哈希（djb2），不上 crypto：每次请求都要算，同步开销必须可忽略。
 *
 * 2026-11-23 架构审查 #19 / L12③：工具部分从「只取 name」改为
 * name + djb2(description + JSON.stringify(parameters))。描述/参数变化同样改变
 * 请求前缀，只取名字时这类变化对指纹不可见——命中率掉了归因不到。
 * schema 摘要仍走 djb2，每请求开销可忽略。
 */

import type { ChatMessage, ToolSchema } from "./llm";

function djb2(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) {
    h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  }
  // 转无符号 + 36 进制，取 10 位，够区分且短
  return (h >>> 0).toString(36).padStart(7, "0").slice(-10);
}

/**
 * 前缀指纹：system + 工具面（name + schema 内容摘要）+ 消息（role:content 拼接）。
 * 不包含 usage 之类不影响前缀的字段；工具的 description/parameters 变化必须可见，
 * 否则命中率掉了归因不到（见头注 L12③）。
 */
export function prefixFingerprint(input: {
  messages: ChatMessage[];
  tools?: ToolSchema[];
  messageLimit?: number;
}): string {
  const limit = Math.max(1, input.messageLimit ?? input.messages.length);
  const parts: string[] = [];
  for (let i = 0; i < input.messages.length && i < limit; i += 1) {
    const m = input.messages[i];
    const content = typeof m.content === "string" ? m.content : "";
    parts.push(`${m.role}:${content.length}:${djb2(content)}`);
    const calls = (m as { tool_calls?: { function?: { name?: string } }[] }).tool_calls;
    if (calls?.length) parts.push(`calls:${calls.map((c) => c.function?.name ?? "").join(",")}`);
    if (m.role === "tool") parts.push(`tool:${(m as { tool_call_id?: string }).tool_call_id ?? ""}`);
  }
  const tools = (input.tools ?? [])
    .map((t) => {
      const schema = djb2(`${t.function.description ?? ""}${JSON.stringify(t.function.parameters ?? {})}`);
      return `${t.function.name}:${schema}`;
    })
    .join(",");
  return djb2(`${tools}|${parts.join("|")}`);
}

/**
 * 判断"前缀到底有没有真的断"（2026-11-26）。
 *
 * 纯追加对缓存是友好的：前缀没变，只是又长了。把追加记成 `cache_prefix_changed`
 * 是假警报（实机 13 条全 unknown），真断点（压缩/折叠/换系统提示）反而被淹没。
 *
 * 调用方负责算出：
 *  - prevFp / currentFp：上一轮与本轮整段指纹；
 *  - overlapFp：把本轮 messages 截到「上一轮长度」再算的指纹。
 *
 * 返回：
 *  - "none"      指纹没变
 *  - "append"    只有追加（前缀保持，缓存友好）→ 不该记断点
 *  - "rewritten" 前半段被改写（真断点）→ 必须记，并带原因
 */
export function prefixChangeKind(input: {
  prevFp: string;
  currentFp: string;
  overlapFp: string;
}): "none" | "append" | "rewritten" {
  if (!input.prevFp || input.prevFp === input.currentFp) return "none";
  return input.overlapFp === input.prevFp ? "append" : "rewritten";
}

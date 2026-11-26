/**
 * 卡片人话化（2026-11-26，原型 B 强制分流）。
 *
 * 用户要求（原话）："风铃和成员创建时必须明确说人话，总结关键信息，不输出技术细节；
 * 详细信息可通过引用方式输出在正文下方，默认折叠。用户看到的就是清洗的对话。"
 *
 * 这是**纯字符串归一**，不碰业务状态、不改原文（原文存进 detail 供展开）。
 * 输入是卡片的 body/text，输出一句能听懂的人话；识别不了就保守截断，不猜。
 */

/** 机器痕迹：状态标记 / 路径 / 轮次 / token / 工具名 —— 从人话里剔除 */
const NOISE: RegExp[] = [
  /^【[^】]{1,8}】\s*/u, // 【完成】【完成有保留】【受阻】【缺上下文】
  /[A-Za-z]:[\\/][^\s，。；、"']+/g, // Windows 路径
  /\/[^\s，。；、"']+\//g, // Unix 路径
  /第\s*\d+\s*轮[^\s，。；]*/g,
  /\d+\s*(?:轮|tokens?|字|KB|MB)/gi,
  /(?:read_file|write_file|edit_file|list_dir|run_command|grep|glob|verify|bash)\b[^\s，。；]*/g,
  /https?:\/\/\S+/g,
];

/**
 * 从正文抽一句人话（≤80 字）。
 * 优先取第一个完整句（到句号/分号/换行），去掉机器痕迹；
 * 清洗后太短（<6 字）就退回原句截断，宁可略长也不丢信息。
 */
export function toHumanLine(text: string | undefined, maxChars = 80): string {
  let raw = String(text ?? "").trim();
  if (!raw) return "";
  // 取第一句（中英文句号/分号/换行），但别把"只有一句"的长文切没
  const first = raw.split(/(?<=[。！？；\n])/).find((s) => s.trim())?.trim() ?? raw;
  raw = first;

  // 状态标记总是去掉（它是最典型的"机器话"），且去完不再回退
  const withoutMarker = raw.replace(/^【[^】]{1,8}】\s*/u, "").trim();
  raw = withoutMarker || raw;

  // 其余机器痕迹（路径/轮次/token/工具）清洗；过短时回退到"已去标记"的原文，不丢信息
  let clean = raw;
  for (const re of NOISE.slice(1)) clean = clean.replace(re, "");
  clean = clean
    .replace(/^[·\-—:：\s]+/, "")
    .replace(/\s+/g, " ")
    .trim();

  if (clean.length < 6) clean = raw.replace(/\s+/g, " ").trim();
  return clean.length > maxChars ? `${clean.slice(0, maxChars)}…` : clean;
}

/**
 * 判断一段文本是否已经是"干净人话"（无需再洗）。
 * 用于：有 speak 的卡直接用，不重复加工。
 */
export function isCleanHumanLine(text: string | undefined): boolean {
  const s = String(text ?? "").trim();
  if (!s || s.length > 120) return false;
  return !NOISE.some((re) => {
    re.lastIndex = 0;
    return re.test(s);
  });
}

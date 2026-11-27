/**
 * 补话/回话的人话（2026-11-27 真机）。
 *
 * 实机风铃给成员补了一句指示，群里显示的是：
 *   「@办公文档工程师 补了一句（下一轮生效）：$z=[System.IO.Compression.ZipFile]::Open(...)」
 * ——两处都不该出现在界面上：
 *   1. 「补了一句（下一轮生效）」是系统腔，用户不该看系统怎么记账；
 *   2. 给成员的指示里常带命令/脚本原文，那是**执行细节**，不是人话。
 *
 * 定调（用户原话）：不该有长篇大论、不该有未格式化的渲染；
 * 头像归头像、内容归内容，像微信那样分层。
 *
 * 所以这里只产出**一句**给眼睛看的话；原始指示由调用方放进 detail 折叠。
 */

/** 一眼看得出是命令/脚本/代码：这类内容不进气泡正文 */
function looksTechnical(text: string): boolean {
  return (
    /```/.test(text) ||
    /\[System\.|\[Reflection\.|\$[A-Za-z_]\w*\s*=/.test(text) ||
    /(?:^|\s)(?:powershell|pwsh|node\s+-e|python\s+-c|cmd\s+\/c|npm\s+run)\b/i.test(text) ||
    /(?:^|\s)-{1,2}[A-Za-z][\w-]*\s/.test(text)
  );
}

/** 取第一句人话，截断到 60 字 */
function firstSentence(text: string): string {
  const s = String(text ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const one = s.split(/(?<=[。！？；\n])/).find((x) => x.trim())?.trim() ?? s;
  return one.length > 60 ? `${one.slice(0, 60)}…` : one;
}

export type NudgeMode = "nudge" | "reply";

/**
 * 把"给成员的指示"压成一句群里能看的话。
 * 技术原文不进来——它去 detail，需要时点开。
 */
export function nudgeLine(input: { member: string; text: string; mode: NudgeMode; byUser: boolean }): string {
  const who = String(input.member ?? "").trim() || "成员";
  const raw = String(input.text ?? "").trim();
  if (looksTechnical(raw)) {
    if (input.byUser) return `你的话我转达给 ${who} 了（具体指令是段技术细节，点开看）。`;
    if (input.mode === "reply") return `我回了 ${who}：给了具体做法（技术细节点开看）。`;
    return `我跟 ${who} 说清楚了该怎么做（技术细节点开看）。`;
  }
  const line = firstSentence(raw);
  if (!line) return `我跟 ${who} 说了一句。`;
  if (input.byUser) return `你的话我转达给 ${who} 了：「${line}」`;
  return input.mode === "reply" ? `我回 ${who}：「${line}」` : `我跟 ${who} 说：「${line}」`;
}

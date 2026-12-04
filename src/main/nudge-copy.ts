/**
 * 补话/回话的人话（2026-11-27 真机；2026-12-04 用户修正）。
 *
 * 实机风铃给成员补了一句指示，群里显示的是：
 *   「@办公文档工程师 补了一句（下一轮生效）：$z=[System.IO.Compression.ZipFile]::Open(...)」
 * ——两处都不该出现在界面上：
 *   1. 「补了一句（下一轮生效）」是系统腔，用户不该看系统怎么记账；
 *   2. 给成员的指示里常带命令/脚本原文，那是**执行细节**，不是人话。
 *
 * 2026-12-04 用户追加修正：**@ 已经指明了对象，正文里不许再重复"我跟 X 说"**。
 * 实机截图里一条气泡读作「@修复工 我跟 修复工 说：……」，同一个人名出现两次，很蠢。
 * 所以这里只产出"对这个人说的话"本身；对象由卡片上的 @提及 表达。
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
 *
 * 不再带成员姓名：卡片上的 @提及 已经指明对象，重复一遍就是噪音。
 * 技术原文也不进来——它去 detail，需要时点开。
 */
export function nudgeLine(input: { member: string; text: string; mode: NudgeMode; byUser: boolean }): string {
  const raw = String(input.text ?? "").trim();
  if (looksTechnical(raw)) {
    if (input.byUser) return "你的话已转达（具体指令是技术细节，点开看）。";
    if (input.mode === "reply") return "回了具体做法（技术细节点开看）。";
    return "说清楚了该怎么做（技术细节点开看）。";
  }
  const line = firstSentence(raw);
  if (!line) return "说了一句（内容为空）。";
  if (input.byUser) return `转达你的话：「${line}」`;
  return input.mode === "reply" ? `回复：「${line}」` : `「${line}」`;
}

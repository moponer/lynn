/**
 * 成员回报「收尾四态」的**唯一来源**（2026-11-20 打磨：状态词表三套不一致）。
 *
 * 背景（polish-checklist「剩余」第 1 项）：仓库里同时存在三套说法——
 *  1. 成员被要求在 submit_report 正文**首行标的状态**（【完成】/【完成有保留】/【受阻】/【缺上下文】），
 *     这是成员真正会写出来的东西；
 *  2. adapter 模板（prompts/adapters/*.md）里那张表写的是英文 reported/partial/blocked/question——
 *     这是**死词表**：没有任何代码生产它、也没有任何代码解析它，纯粹误导模型与维护者；
 *  3. voice-policy.ts 播报时用中文正则就地解析一遍（完成/有保留/受阻/缺上下文）。
 *
 * 本模块把这三套收敛成一套：
 *  - 定义规范枚举 MemberReportState（done / reserved / blocked / missing）；
 *  - 给出成员该写的**中文首行标记** MEMBER_REPORT_MARKERS，并拼成给成员看的一句话；
 *  - 提供唯一解析器 parseMemberReportState，生产端与播报端都调它。
 *
 * 为什么规范枚举用英文而非中文：类型名与既有 MemberRunResult.status（reported/turn_limit/…）
 * 同为 ASCII，跨模块引用不依赖中文字面量；中文只是**成员书写面**的标记。
 *
 * 注意：这与权威工单状态 TaskStatus（backlog/todo/in_progress/in_review/blocked/done/canceled）
 * 是**两个不同层级**的东西——四态是「这一次回报说得怎么样」，工单状态是「这张单走到哪一步」。
 * 四态经风铃判断后才可能驱动工单状态迁移，二者不合并。
 */

/**
 * 成员这一次回报的收尾口径。
 * - done：做完且核对过
 * - reserved：做完但有保留（有疑虑/未全验证，写明）
 * - blocked：卡在具体障碍（做不下去）
 * - missing：简报/材料不够（缺上下文）
 */
export type MemberReportState = "done" | "reserved" | "blocked" | "missing";

/** 成员的书写面：每个状态对应的中文字面标记 + 一句定义（供 schema 描述与提示词共用） */
export const MEMBER_REPORT_MARKERS: Record<MemberReportState, { marker: string; hint: string }> = {
  done: { marker: "【完成】", hint: "做好且核对过" },
  reserved: { marker: "【完成有保留】", hint: "做完但有疑虑（写明）" },
  blocked: { marker: "【受阻】", hint: "卡住（卡在哪、缺什么）" },
  missing: { marker: "【缺上下文】", hint: "简报不够（缺什么）" },
};

/** 全部规范状态，顺序即展示顺序（done → reserved → blocked → missing） */
export const MEMBER_REPORT_STATES: readonly MemberReportState[] = ["done", "reserved", "blocked", "missing"];

/**
 * 给成员看的「首行标状态」说明，所有提示词与工具描述都从这里取，不再各写一份。
 * 例：开头标状态：【完成】做好且核对过；【完成有保留】做完但有疑虑（写明）；…
 */
export const MEMBER_REPORT_HEAD_LINE = `开头标状态：${MEMBER_REPORT_STATES.map(
  (s) => `${MEMBER_REPORT_MARKERS[s].marker}${MEMBER_REPORT_MARKERS[s].hint}`,
).join("；")}。`;

/**
 * schema description 里那句紧凑的枚举串：【完成】/【完成有保留】/【受阻】/【缺上下文】。
 * submit_report 的 description 用它，保证与提示词同一来源。
 */
export const MEMBER_REPORT_MARKER_SLASH = MEMBER_REPORT_STATES.map((s) => MEMBER_REPORT_MARKERS[s].marker).join("/");

/**
 * 唯一解析器：从回报正文开头解析出规范状态。
 *
 * 只读开头一段（默认 240 字），避免正文中间偶然出现「完成」二字导致误判——
 * 成员的约定是**首行标状态**，命中区越窄越可靠。
 *
 * 判定顺序刻意从「最具体」到「最泛」：先 reserved/missing/blocked 这类带附加词的，
 * 最后才是裸「完成」——否则「完成有保留」会被「完成」抢先命中。
 *
 * 解析不出（成员没按约定标）返回 "plain"，与四态并列但不属于四态，供调用方决定如何兜底。
 */
export function parseMemberReportState(text: string | undefined | null, headChars = 240): MemberReportState | "plain" {
  const head = String(text ?? "").slice(0, Math.max(1, headChars));
  if (!head) return "plain";
  // 从最具体到最泛，避免「完成有保留」被「完成」抢先
  if (/完成有保留|有保留/.test(head)) return "reserved";
  if (/缺上下文|材料不够|没拿到材料/.test(head)) return "missing";
  if (/受阻|卡住做不下去|无法完成|做不了/.test(head)) return "blocked";
  if (/完成|做完了|已交付|已核完/.test(head)) return "done";
  return "plain";
}

/** 该状态是否表示「没正常交付」（受阻/缺上下文）——风铃据此优先处置 */
export function isMemberReportStateStuck(state: MemberReportState | "plain"): boolean {
  return state === "blocked" || state === "missing";
}

/**
 * 结构化回报（P1，2026-11-26）：submit_report 的可选字段。
 *
 * 为什么不复刻 pi-agent-flow 的 20 个字段：Lynn 的验收契约已经是
 * acceptance/checks 那套，这里只补 4 个"验收与续派真正会读"的：
 *  - notDone：验收直接拿它生成打回清单（风铃不再手抄）；
 *  - nextSteps：下一轮/下一次派单的直接输入；
 *  - files / actions：回报卡上给人看的证据索引（不替代 evidence/deliverables）。
 */
export interface MemberReportStructured {
  files: string[];
  actions: string[];
  notDone: string[];
  nextSteps: string[];
}

/** 截断/去重/去空：结构化字段是"控制回路"，不是自由文本，先规整再落库 */
export function normalizeReportList(value: unknown, maxItems = 20, maxChars = 200): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const s = item.replace(/\s+/g, " ").trim().slice(0, maxChars);
    if (!s || out.includes(s)) continue;
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

/** 四个字段是否全空（全空就不落库，避免给旧单凭空加一个空结构） */
export function isEmptyReportStructured(s: MemberReportStructured | undefined): boolean {
  return (
    !s ||
    (s.files.length === 0 && s.actions.length === 0 && s.notDone.length === 0 && s.nextSteps.length === 0)
  );
}

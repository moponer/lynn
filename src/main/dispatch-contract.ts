/**
 * 派单契约校验（2026-11-26，任务推进慢复盘的第一优先项）。
 *
 * ## 实机事故（2026-11-26 20:32–20:40，零交付物）
 *
 * 风铃给两张「只读审计单」写的验收标准是「报告写入本单 sandbox 卷宗，文件名为
 * kernel-audit.md」，但其中一名成员的工具集里没有 write_file / edit_file。
 * 成员干了 105 秒，只能回报「报告全文因无写文件工具未能落盘，需风铃代存」——
 * 它的判断完全正确。风铃却把它**打回**，重派后又跑 410 秒、耗尽 14 轮 →
 * turn_limit → blocked。同一张自相矛盾的契约，重试多少次都一样。
 *
 * 根因不是成员慢，是**派单契约要求一个成员物理上做不到的产物**。
 *
 * ## 为什么原来的守卫没拦住
 *
 * `write-tool-guard`（2026-11-25）只拿简报去匹配 `/落文件|写文件|写入文件|落盘/`
 * 这类窄词。「报告写入本单 sandbox 卷宗」不含「写入文件」，于是闸放过去了。
 *
 * 这里把判据从「简报关键词」换成「**契约是否要求文件产物**」：
 *  - 简报 + 验收标准 + 显式产物清单合起来看，任一要求落盘即算；
 *  - 成员没有写工具就当场拒派，并给两条真实可走的出路；
 *  - explore 模式的勘察单不吃这条闸（它本就只读，产出在回报正文里）。
 *
 * 纯函数、无 IO，便于单测钉住判据。
 */

/** 要求"产出文件"的说法。宁可漏判也不要误判——误判会让正常单派不出去。 */
const FILE_ARTIFACT_PATTERNS: readonly RegExp[] = [
  // 直接说落盘
  /落盘/,
  /落文件/,
  /写入文件/,
  /写出文件/,
  /存成文件/,
  /保存为文件/,
  /生成文件/,
  /产出文件/,
  /新建文件/,
  // 写到哪里（实机事故的原话形态：「写入本单 sandbox 卷宗」）
  /(写入|写到|写进|写回|补进|保存到|保存至|存到|存至|导出到|导出为|输出到|输出至)[^。；\n]{0,40}(卷宗|目录|文件夹|工作区|workspace|deliverables)/i,
  // 写 + 具体路径（实机补话原话：「写进 F:\proxy\facts\现状盘点.md」）
  /(写入|写到|写进|写回|补进|保存到|保存至|存到|导出到|输出到)[^。；\n]{0,40}([A-Za-z]:[\\/]|\/[\w.-]+\/)/,
  // 点名文件名（「文件名为 kernel-audit.md」）
  /文件名(为|是|叫)/,
  // 明确的写动作 + 文档类扩展名（「产出 deliverables/report.md」）
  /(产出|交付|生成|写入|写进|写到|保存|导出|输出|补进)[^。；\n]{0,24}\.(md|markdown|docx|xlsx|pptx|json|csv|txt|html|pdf)\b/i,
];

/**
 * 判定一段契约文本是否要求"产出一个文件"。
 *
 * 刻意**不**用「出现 .md/.js 就算」这种宽判据：验收标准里常写
 * 「renderer 与 main.js 结构清单完整」「有文件路径+行号佐证」，
 * 那些是在描述**要读的代码**，不是要写的产物。误判会拦死正常的只读审计单。
 */
export function requiresFileArtifact(text: string | undefined): boolean {
  const s = String(text ?? "").trim();
  if (!s) return false;
  return FILE_ARTIFACT_PATTERNS.some((re) => re.test(s));
}

/**
 * 按简报点名的文件类型，算出**必须要有的办公工具**（2026-11-27 真机）。
 *
 * 实机：风铃把"产出 docx/xlsx/pptx 五个文件"派给了一名工具集里没有 office_* 的成员，
 * 成员只能如实回报「当前工具集不含 office_*，无法生成」，整单 5 个文件一个没做。
 * 和"验收要落盘却没给写工具"是同一类错：契约要求一个它够不着的产物。
 * 调用方据此**自动补齐**（成员本来就能写文件时）或**当场拒派**（只读岗）。
 */
export function officeToolsFor(input: { brief: string; acceptance?: readonly string[] }): string[] {
  const text = [input.brief, ...(input.acceptance ?? [])].join("\n").toLowerCase();
  const need: string[] = [];
  if (/\.docx\b/.test(text)) need.push("office_write_docx");
  if (/\.xlsx\b/.test(text)) need.push("office_write_table");
  if (/\.pptx\b/.test(text)) need.push("office_write_pptx");
  // 有 docx/pptx 产出时把读工具也给上：改完能自己看一眼，是第 0 道自验
  if (need.includes("office_write_docx") || need.includes("office_write_pptx")) need.push("office_read_doc");
  return need;
}

export interface DispatchContractInput {
  /** 简报全文（【目标】【完成标准】【材料与位置】【限制】） */
  brief: string;
  /** 结构化验收标准（assign_task 的 acceptance 参数） */
  acceptance?: readonly string[];
  /** 显式产物清单（如有） */
  deliverables?: readonly string[];
  /** 本次实际给成员的可执行工具 */
  tools: readonly string[];
  /** 任务形态：explore 不吃这条闸 */
  mode?: "execute" | "explore" | string;
}

export type DispatchContractVerdict =
  | { ok: true }
  | { ok: false; code: "contract_needs_write_tool"; message: string };

/**
 * 派单前校验契约能否被这名成员完成。
 *
 * 只拦「验收要文件、成员无写工具」这一种**必然失败**的组合；
 * 其余情况一律放行——闸只该掐确定性矛盾，不该替风铃判断怎么做。
 */
export function checkDispatchContract(input: DispatchContractInput): DispatchContractVerdict {
  if (input.mode === "explore") return { ok: true };

  const hasWrite = input.tools.includes("write_file") || input.tools.includes("edit_file");
  if (hasWrite) return { ok: true };

  const texts = [input.brief, ...(input.acceptance ?? []), ...(input.deliverables ?? [])];
  const offending = texts.find((t) => requiresFileArtifact(t));
  if (offending === undefined) return { ok: true };

  // 摘一句原话来指路，别让风铃去猜是哪条验收卡住了
  const quote = String(offending).replace(/\s+/g, " ").trim().slice(0, 60);

  return {
    ok: false,
    code: "contract_needs_write_tool",
    message:
      `拒派：这张单的验收要求产出文件（「${quote}…」），但成员没有写工具（write_file/edit_file）。` +
      "它跑完只会回报「无写文件工具未能落盘」，打回重派也一样——契约本身矛盾。两条出路，选一条：" +
      "(1) 把这张单派给有写工具的成员（implementer），或给该成员的工具集补 write_file/edit_file；" +
      "(2) 改验收口径：不要文件，要求结论写在回报正文里（say 说清结论与依据），产物由你按回报正文整理后另派一张落盘单。" +
      "别让成员用 run_command 写文件——多行/中文穿过 shell 几乎必坏。",
  };
}

/**
 * 成员步骤「人话化」（2026-11-22 打磨：对话流内容要对）。
 *
 * 实机问题：成员每步进度卡正文是原始工具动作——"list_dir：."、"read_file：C:\\Users\\...\\a.ts"、
 * "执行：powershell -NoProfile -Command \"try {…"——用户看对话流像看日志，不知道"它在干嘛、到哪了"。
 * 用户要求："不要输出命令结果/文件全文，成员只回报进度"。
 *
 * 这里只做**纯字符串归一**（不改成员执行、不影响审计日志原文）：
 * 把 `<tool>：<arg>` 转成"读取 a.ts / 查看目录 / 检索 TODO / 运行命令"这类一眼能懂的一句。
 * 原始明细仍留在审计日志与卷宗，界面只给人话。
 */

/** 工具 → 中文动词（缺省用"执行"）。 */
const TOOL_VERB: Record<string, string> = {
  read_file: "读取",
  read_symbol: "读取符号",
  write_file: "写入",
  edit_file: "修改",
  list_dir: "查看目录",
  glob: "查找文件",
  grep: "检索",
  repo_map: "梳理代码结构",
  find_symbol: "查找符号",
  find_references: "查引用",
  run_command: "运行命令",
  browser_navigate: "打开网页",
  browser_snapshot: "读取网页",
  browser_click: "点击网页",
  browser_fill: "填写网页",
  browser_extract: "提取网页内容",
  browser_close: "关闭网页",
  office_read_table: "读取表格",
  office_write_table: "写表格",
  office_write_docx: "写文档",
  kb_add: "写入知识库",
  app_api: "调用应用",
  ssh_run: "远程执行",
  gui_windows: "定位窗口",
  gui_screenshot: "截图",
  gui_click: "点击界面",
  gui_type: "输入文字",
  gui_keys: "按键",
  gui_wait: "等待界面",
  gui_uia: "识别界面元素",
  gui_ocr: "识别屏幕文字",
};

/** 取路径最后一段（不露完整路径） */
function base(p: string): string {
  const s = String(p ?? "").trim().replace(/^["']|["']$/g, "");
  if (!s || s === "." || s === "./") return "";
  const parts = s.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : s;
}

/** 命令的可读摘要：只取程序名 + 前若干字，绝不整段贴出 */
function commandBrief(cmd: string): string {
  const s = String(cmd ?? "").trim().replace(/\s+/g, " ");
  const m = /^\s*(?:&\s*)?["']?([\w.\-\\/]+?)["']?(?:\s|$)/.exec(s);
  const prog = m ? base(m[1]) : "";
  return prog ? `运行命令（${prog}）` : "运行命令";
}

/**
 * 把一步进度文本转人话。输入是 member-runner 的 ev.text 形态：
 *   "list_dir：." / "read_file：a/b.ts" / "执行：<command>" / "写入 x（+3/-1）" / "修改 x"
 * 其它无法识别的原样返回（不猜、不乱改）。
 */
export function humanizeStep(text: string): string {
  const raw = String(text ?? "").trim();
  if (!raw) return raw;

  // 1) 已人话的（写/改）
  if (/^(写入|修改)\s/.test(raw)) return raw.slice(0, 80);

  // 2) 命令
  if (raw.startsWith("执行：")) return commandBrief(raw.slice("执行：".length));

  // 3) <tool>：<arg>
  const idx = raw.search(/[：:]/);
  if (idx > 0) {
    const nameRaw = raw.slice(0, idx).trim();
    const arg = raw.slice(idx + 1).trim();
    const verb = TOOL_VERB[nameRaw];
    if (verb) {
      // 目录/命令类不展示参数；文件/检索类展示 basename 或关键词
      if (nameRaw === "list_dir") return arg && arg !== "." ? `查看目录 ${base(arg)}` : "查看目录";
      if (nameRaw === "run_command") return commandBrief(arg);
      if (nameRaw === "grep") {
        const kw = arg.split(/\s+/)[0];
        return kw ? `检索 ${kw.slice(0, 24)}` : "检索";
      }
      const b = base(arg);
      return b ? `${verb} ${b.slice(0, 40)}` : verb;
    }
    // 未知工具名（snake_case 标识符）：只给名字，不贴长参数——
    // 用户要求对话流不出现原始明细（测试「未知工具只给名字」钉住这条）。
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(nameRaw)) return `执行 ${nameRaw}`;
    // 其余可能是 note 文本（"提醒：…""收到补充指示：…"）：保留一句人话，超长截断。
    return raw.slice(0, 60);
  }

  // 4) note 类兜底：截断到一句（不贴超长）
  return raw.slice(0, 80);
}

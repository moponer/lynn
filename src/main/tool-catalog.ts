/**
 * 成员可用工具的**目录**（2026-11-28 用户：「最好不是也给个工具清单，让他自己选吗？」）。
 *
 * ## 为什么不再自动补浏览器/GUI
 *
 * 上一版按简报关键词自动补授权，把"前端工程师"补成 17 标配 + 12 browser/gui = **29 件**。
 * 工具面越大，每次调用的固定成本越高，模型也更容易挑错——而且这三类对外部世界有副作用
 * （联网、操作桌面），本就不该由关键词替她拍板。
 *
 * ## 现在的口径
 *
 * 给她**一份带用途的清单**（挂在 check_roster 里，不新增工具、不占固定预算），
 * 需要什么由她按任务勾：create_member 的 tools 追加、dropTools 拿掉；assign_task 的 tools 是本次清单。
 * 系统只做一件事：看简报像是要用界面/浏览器时，**提醒她可以加**，不替她加。
 */
import type { Capability } from "./member-capabilities";

/** 每件工具一句话用途（≤12 字，够她判断就行） */
const TOOL_PURPOSE: Record<string, string> = {
  read_file: "读文件",
  list_dir: "列目录",
  glob: "按通配找文件",
  grep: "搜文件内容",
  write_file: "写整份文件",
  edit_file: "改文件片段",
  run_command: "跑命令",
  verify: "跑类型/测试自验",
  repo_map: "看仓库结构",
  find_symbol: "按符号定位",
  read_symbol: "读符号定义",
  find_references: "找引用",
  office_read_doc: "读 Word/PPT 正文",
  office_read_table: "读表格",
  office_write_docx: "产出 Word",
  office_write_table: "产出 Excel",
  office_write_pptx: "产出 PPT",
  browser_navigate: "打开网址",
  browser_snapshot: "网页快照",
  browser_click: "点网页元素",
  browser_fill: "填表单",
  browser_extract: "抓网页文本",
  browser_close: "关浏览器",
  gui_windows: "列/绑窗口",
  gui_screenshot: "截图",
  gui_click: "点界面",
  gui_type: "输入文字",
  gui_keys: "按键",
  gui_wait: "等界面变化",
  gui_uia: "读控件树",
  gui_ocr: "截图识字",
  app_api: "连外部应用",
  ssh_run: "连远程执行",
};

interface Group {
  label: string;
  capability: Capability | "external";
  tools: readonly string[];
}

const GROUPS: readonly Group[] = [
  { label: "读", capability: "read", tools: ["read_file", "list_dir", "glob", "grep"] },
  { label: "写", capability: "write", tools: ["write_file", "edit_file"] },
  { label: "跑", capability: "exec", tools: ["run_command"] },
  { label: "代码自验", capability: "code", tools: ["verify", "repo_map", "find_symbol", "read_symbol", "find_references"] },
  { label: "办公", capability: "office", tools: ["office_read_doc", "office_read_table", "office_write_docx", "office_write_table", "office_write_pptx"] },
  { label: "网页（有副作用）", capability: "web", tools: ["browser_navigate", "browser_snapshot", "browser_click", "browser_fill", "browser_extract", "browser_close"] },
  { label: "界面（有副作用）", capability: "gui", tools: ["gui_windows", "gui_screenshot", "gui_click", "gui_type", "gui_keys", "gui_wait", "gui_uia", "gui_ocr"] },
];

/** 渲染成给模型看的一段文字（挂在 check_roster 结果后面） */
export function renderToolCatalog(baseline: readonly string[]): string {
  const lines: string[] = [
    "",
    "【成员可用工具（按类；用于 create_member.tools 追加 / dropTools 拿掉 / assign_task.tools 本次清单）】",
  ];
  for (const g of GROUPS) {
    const items = g.tools.map((name) => {
      const mark = baseline.includes(name) ? "" : "（需显式给）";
      return `${name}(${TOOL_PURPOSE[name] ?? ""})${mark}`;
    });
    lines.push(`- ${g.label}：${items.join(" ")}`);
  }
  lines.push("标注「需显式给」的都是对外部世界有副作用的工具：按任务勾，别一股脑全给。");
  return lines.join("\n");
}

/**
 * 简报像要用界面/浏览器时，给她的**建议**（不自动授予）。
 * 返回 null 表示没这方向的话要说。
 */
export function suggestExtraTools(input: {
  brief?: string;
  acceptance?: readonly string[];
  title?: string;
}): string | null {
  const text = [input.title ?? "", input.brief ?? "", ...(input.acceptance ?? [])].join("\n").toLowerCase();
  const wantsGui = /界面|ui|窗口|点击|按钮|桌面|截图对比|功能验收/.test(text);
  const wantsWeb = /网页|网站|浏览器|抓取|爬|url|http|登录/.test(text);
  if (!wantsGui && !wantsWeb) return null;
  const picks: string[] = [];
  if (wantsGui) picks.push("gui_windows", "gui_screenshot", "gui_uia", "gui_click", "gui_type");
  if (wantsWeb) picks.push("browser_navigate", "browser_snapshot", "browser_extract");
  return (
    `\n提醒：这张单像要用到${wantsGui ? "界面操作" : ""}${wantsGui && wantsWeb ? "和" : ""}${wantsWeb ? "网页" : ""}，` +
    `但这类工具默认**不自动授予**。需要就重派时带上 tools=[${picks.join(", ")}]（check_roster 里有带用途的全表）。`
  );
}

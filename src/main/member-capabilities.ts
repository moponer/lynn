/**
 * 成员工具箱的**一次给齐**（2026-11-27 用户：「工具给齐啊，成员不知道使用工具？？」）
 *
 * ## 之前是怎么坏的
 *
 * 工具箱 = 风铃手写的清单（偶尔加角色默认）。于是每次"这件活需要的能力没在清单里"，
 * 就变成一次真机事故：
 *   · 交代码前要 verify → 没发 verify → 提交被连拒 8 次、两轮耗尽；
 *   · 要产出 docx/xlsx/pptx → 没发 office_* → 成员说"无法生成"，整单作废；
 *   · 要改 pptx 后自验 → 没有 office_read_doc → 它临时写 python 脚本去解包。
 * 这些都不是"模型不会用工具"，是**根本没给**。逐案补（我前两轮干的事）只能追着事故跑。
 *
 * ## 现在的口径
 *
 * 从**简报**反推这张单需要哪些能力，再按能力一次补齐工具；风铃手写的清单仍是输入，
 * 但不再是唯一来源。安全边界不松：
 *   · 成员本来就没有写工具（只读评审/审计）→ 永远不补写、执行、办公写入；
 *   · 补进来的每一件都记 `assign_tools_autogrant`，可回查。
 */

/** 能力标签：一个能力 = 一组工具 */
export type Capability = "read" | "write" | "exec" | "code" | "office" | "officeWrite" | "web" | "gui";

const TOOLS_BY_CAPABILITY: Record<Capability, readonly string[]> = {
  // 读：任何岗位都该有——"看不见文件"连自查都做不到
  read: ["read_file", "list_dir", "glob", "grep"],
  write: ["write_file", "edit_file"],
  exec: ["run_command"],
  // 代码活：改完要能自己验（verify），还要能按符号定位
  code: ["verify", "repo_map", "find_symbol", "read_symbol", "find_references"],
  // 办公读：docx / pptx 文本 + 表格读取
  office: ["office_read_doc", "office_read_table"],
  // 办公写：产出三件套
  officeWrite: ["office_write_docx", "office_write_table", "office_write_pptx"],
  web: ["browser_navigate", "browser_snapshot", "browser_click", "browser_fill", "browser_extract", "browser_close"],
  gui: ["gui_windows", "gui_screenshot", "gui_click", "gui_type", "gui_keys", "gui_wait", "gui_uia", "gui_ocr"],
};

/** 从文字里判断需要哪些能力（纯函数，可单测） */
export function requiredCapabilities(input: {
  brief?: string;
  acceptance?: readonly string[];
  title?: string;
  mode?: string;
}): Capability[] {
  const text = [input.title ?? "", input.brief ?? "", ...(input.acceptance ?? [])].join("\n").toLowerCase();
  const caps = new Set<Capability>(["read"]);
  const has = (re: RegExp) => re.test(text);

  // 办公产出（扩展名是硬信号）
  const docx = has(/\.docx?\b/);
  const xlsx = has(/\.xlsx?\b/);
  const pptx = has(/\.pptx?\b/);
  if (docx || pptx) caps.add("office"); // 产 docx/pptx 的必须能读回来自验
  if (docx || xlsx || pptx) {
    caps.add("officeWrite");
    caps.add("write");
  }
  // 代码/工程活
  if (has(/代码|实现|重构|修复|补丁|单元测试|typecheck|lint|npm |build|编译|脚本|api|接口|函数|类\b|\.ts\b|\.js\b|\.py\b|\.go\b|\.rs\b/))
    {
    caps.add("write");
    caps.add("exec");
    caps.add("code");
  }
  // 落文件（不一定办公格式）
  if (has(/写入|写到|落盘|落文件|保存为|生成文件|导出|产出|交付/)) {
    caps.add("write");
  }
  // 跑命令
  if (has(/运行|执行命令|跑一遍|测试|命令|shell|powershell/)) caps.add("exec");
  // 网页
  if (has(/网页|网站|浏览器|抓取|爬|url|http|截图网页|登录/)) caps.add("web");
  // 界面/桌面
  if (has(/界面|ui|窗口|点击|按钮|桌面|截图对比|功能验收/)) caps.add("gui");
  // 探索型：只看结论，不要写
  if (input.mode === "explore") caps.delete("write");

  return [...caps];
}

/**
 * 能力 → 工具清单。
 * `canWrite=false`（**真·只读岗位**：既没有写工具也没有 run_command）时，写/执行/办公写入一律不给，办公只给读。
 */
export function toolsForCapabilities(caps: readonly Capability[], opts: { canWrite: boolean }): string[] {
  const out: string[] = [];
  for (const cap of caps) {
    if (!opts.canWrite && (cap === "write" || cap === "exec" || cap === "officeWrite")) continue;
    for (const t of TOOLS_BY_CAPABILITY[cap]) if (!out.includes(t)) out.push(t);
  }
  return out;
}

/**
 * 一次算出"这张单该补哪些工具"。
 * @param assigned 风铃手写的清单（决定这名成员是不是产出型岗位）
 */
export function deriveMemberTools(input: {
  brief?: string;
  acceptance?: readonly string[];
  title?: string;
  mode?: string;
  assigned: readonly string[];
}): string[] {
  /**
   * 谁会写文件：只看**岗位白名单里有没有写工具**（2026-11-28 复核后回到这条）。
   *
   * 曾试过"有 run_command 也算能写"，理由是"跑命令本来就能 echo 落盘"。
   * 但那样会让只读调查员**悄悄获得写权限**——它能改自己正在核查的对象，
   * "不自查自改"的边界就没了。所以守死这条：没写工具就是没写工具。
   * 「契约要落盘、成员却写不了」这种矛盾，改在**派单前**就拦下并给出改派建议
   * （见 kernel.assign_task 的前置检查），不放宽这里。
   */
  const canWrite =
    input.assigned.includes("write_file") ||
    input.assigned.includes("edit_file") ||
    input.assigned.includes("office_write_table");
  const caps = requiredCapabilities(input);
  return toolsForCapabilities(caps, { canWrite });
}

/**
 * 一句话说清"这个人能干什么"（2026-11-28 用户：她必须掌握全局，派单不知道工具权限肯定不行）。
 *
 * 用在**每轮尾部的事实段**（turnFacts 的班底清单）——不进 system prompt，
 * 所以改它不会作废前缀缓存。靠 check_roster 去查等于赌她会记得查，实机她没查。
 *
 * 措辞只保留派单时真正要判断的几件事：
 *   能不能落盘 / 能不能跑命令 / 会不会出办公件 / 能不能上网 / 能不能操作界面
 */
export function capabilityLabel(tools: readonly string[]): string {
  const has = (pred: (x: string) => boolean) => (tools ?? []).some(pred);
  const canWrite = has((x) => ["write_file", "edit_file"].includes(x) || x.startsWith("office_write_"));
  const canExec = has((x) => x === "run_command");
  const canOffice = has((x) => x.startsWith("office_"));
  const canWeb = has((x) => x.startsWith("browser_"));
  const canGui = has((x) => x.startsWith("gui_"));

  const marks: string[] = [];
  if (canExec) marks.push("能跑命令");
  if (canOffice) marks.push("能出办公件");
  if (canWeb) marks.push("能上网");
  if (canGui) marks.push("能操作界面");

  // 能不能落盘是派单时最容易犯错的一条，单独放在最前面
  if (canWrite) return ["能落盘", ...marks].join("·");
  return marks.length ? `**不能落盘**（只读）·${marks.join("·")}` : "**不能落盘**（只读）";
}

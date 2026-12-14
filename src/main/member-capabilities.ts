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

/**
 * 成员**基础能力标配**（2026-11-28 用户口径）。
 *
 * 用户原话：「我要她招募时就应该给足权限和工具，或者默认哪些工具和权限，风铃可以授权增减。
 * 也就是基础能力是标配。」
 *
 * 之前的口径是"岗位白名单 = 天花板，只能收窄"，于是每招一个人都可能天生缺一块能力：
 * 只读岗没有 write_file、办公岗没有 run_command……然后靠一次事故一次补丁去追。
 * 现在反过来：**招募就发全套基础能力**，岗位只影响"额外特长"，风铃可以按单增减。
 *
 * 不进标配的三类是**对外部世界有副作用**的：浏览器（联网）、GUI（操作桌面）、
 * 外部应用/SSH（连别的系统）。它们仍按任务或岗位显式授予。
 */
export const BASELINE_MEMBER_TOOLS: readonly string[] = [
  // 读
  "read_file",
  "list_dir",
  "glob",
  "grep",
  // 写
  "write_file",
  "edit_file",
  // 跑
  "run_command",
  // 代码活的自验与定位
  "verify",
  "repo_map",
  "find_symbol",
  "read_symbol",
  "find_references",
  // 办公三件套（含读回自验）
  "office_read_table",
  "office_read_doc",
  "office_write_table",
  "office_write_docx",
  "office_write_pptx",
];

/** 把"标配 + 岗位特长 + 显式追加 − 显式拿掉"合成一份工具清单（顺序稳定、去重） */
export function composeMemberTools(input: {
  baseline?: readonly string[];
  roleDefaults?: readonly string[];
  extra?: readonly string[];
  drop?: readonly string[];
}): string[] {
  const drop = new Set(input.drop ?? []);
  const out: string[] = [];
  for (const list of [input.baseline ?? BASELINE_MEMBER_TOOLS, input.roleDefaults ?? [], input.extra ?? []]) {
    for (const tool of list) {
      if (drop.has(tool)) continue;
      if (!out.includes(tool)) out.push(tool);
    }
  }
  return out;
}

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
  web: ["web_search", "browser_navigate", "browser_snapshot", "browser_click", "browser_fill", "browser_extract", "browser_close"],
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
  // 网页（含搜索/调研/查资料：给 web_search + 浏览器）
  if (has(/网页|网站|浏览器|抓取|爬|url|http|截图网页|登录|搜索|联网|调研|查.{0,4}(资料|最优|方案|开源|怎么|为什么)|开源项目/)) caps.add("web");
  // 界面/桌面
  if (has(/界面|ui|窗口|点击|按钮|桌面|截图对比|功能验收/)) caps.add("gui");
  // 探索型：只看结论，不要写
  if (input.mode === "explore") caps.delete("write");

  return [...caps];
}

/**
 * 能力 → 工具清单。
 *
 * 2026-11-28 用户否掉了"只读岗位不给写"的硬限制：「不该限制只读不给写这种苛刻要求」。
 * 判断依据回到**任务本身**：简报要落盘就给写工具，要跑测试就给 run_command。
 * 岗位白名单不再是天花板——它只是默认起点；临时授权由这里按需补齐，并记
 * `assign_tools_autogrant` 留痕（谁、哪张单、补了什么，都能回查）。
 */
export function toolsForCapabilities(caps: readonly Capability[]): string[] {
  const out: string[] = [];
  for (const cap of caps) {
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
   * 一次算出"这张单该给哪些工具"。
   *
   * `assigned` 只是**起点**，不再是天花板（2026-11-28 用户口径：「不该限制只读不给写这种苛刻要求」）。
   * 只读岗位被派了要落盘的单时，这里按任务补上 write_file / edit_file 并留痕
   * （kernel 记 `assign_tools_autogrant`）——比让系统拦下来白费一轮、或让她揣摩岗位边界更实在。
   */
  const caps = requiredCapabilities(input);
  return toolsForCapabilities(caps);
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

  /**
   * 措辞（2026-11-28 用户口径调整）：岗位定位只陈述**默认能力**，不再是禁令。
   * 只读岗被派了要落盘的单时，系统会按任务补授权——所以这里不再写"不能落盘"。
   */
  if (canWrite) return ["默认能落盘", ...marks].join("·");
  return marks.length ? `只读岗（任务需要时会临时授权写）·${marks.join("·")}` : "只读岗（任务需要时会临时授权写）";
}

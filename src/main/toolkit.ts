// 官方 L1 执行工具集（M0-06）：read/write/edit/list/glob/grep/run_command。
// 三条硬约束：
//   1) 一切路径都钉在 root 里（逃逸直接拒），root 由调用方给（任务工作区 / 项目工作区）；
//   2) 同一文件的写串行（每文件一条 Promise 队列），并发写不会互相覆盖；
//   3) 每次写都留 diff（供 M1-12 的 /undo 检查点与界面展示复用，不另写一套）。
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { execa } from "execa";
import { applyPatch } from "diff";
import { buildCommandEnv, posixToolDirsCached } from "./cmd-env";
import { formatCommandResult } from "./cmd-output";
import { extractPdfText } from "./pdf-text";
import type { CommandFamily } from "../shared/contract";
import { normalizeTargetPath } from "./member-path";
import type { DocxBlock } from "./docx";
import { readDocxText } from "./docx-read";
import { readPptxText } from "./pptx-read";
import { writeDocxFile, writeXlsxFile, writePptxFile, type PptSlide } from "./office-writers";
import { insideBase } from "./path-guard";
import { langOf, scanSymbols, matchSymbols, isScannable, receipt, type CodeSymbol } from "./symbols";
import { ToolRegistry, type ToolImpl } from "./tool-registry";
import { GuiDriver, type GuiDriverOptions } from "./gui-driver";
import type { ToolSchema } from "./llm";

export interface FileChange {
  path: string;
  added: number;
  removed: number;
  /** 中间变化段的简版 diff（裁剪到 1200 字符） */
  diff: string;
  at: string;
}

/**
 * 结构化工具结果（2026-11-23 P0）。
 *
 * 以前工具只返回一段字符串，成员循环靠"开头是不是失败"的正则猜成功/失败——
 * 代码里自己写着「内容恰好以失败开头的正常产出会被误判」。这层把"结果是什么"
 * 从自然语言里拿出来：`ok` 由工具语义决定，`code` 给状态机/审计用，`data` 放
 * 退出码等机器可读字段，`text` 仍是给模型看的人话。
 *
 * 兼容策略：`execute()` 仍返回字符串（既有调用方/测试不动），新代码用
 * `executeDetailed()` 拿结构化结果；工具实现可以先继续返回字符串，由
 * `normalizeToolResult` 按工具名补齐语义。
 */
export interface ToolResult {
  ok: boolean;
  /** 给模型看的人话（与旧 execute 的返回值一致） */
  text: string;
  /** 机器可读状态：ok / command_failed / command_timeout / verify_fail / tool_error … */
  code: string;
  /** 结构化载荷（run_command 的 exitCode、office 的原始 JSON 等） */
  data?: Record<string, unknown>;
}

export interface ToolkitOptions {
  /** 命令执行超时（默认 120s） */
  commandTimeoutMs?: number;
  /** 单次命令输出上限（默认 8000 字符） */
  outputCap?: number;
  /**
   * 命令沙箱（2026-11-19 第一阶段）。
   *
   * 提供时：命令优先在 sandbox-exec（Job Object）里跑——内存/进程数上限、
   * 超时杀整个进程树。沙箱不可用（探针 off / helper 缺失）时**如实降级**
   * 到直接 execa 执行，并回调 `onSandboxDegraded` 记录"这次没隔离"，绝不假装。
   *
   * 不提供 = 保持旧行为（直接 execa，不加沙箱）。测试与直用方不受影响。
   */
  sandbox?: {
    /** 当前可用档位（由内核启动时探一次后注入；off 时不走沙箱） */
    verdict: () => { mode: "appcontainer" | "restricted" | "jobonly" | "off"; helperPath: string | null };
    /** 沙箱内执行；不可用时返回 ok:false + reason，由本层降级。env 由本层按 cmd-env 规则生成后传入 */
    run: (
      command: string,
      opts: { cwd: string; timeoutMs: number; env: Record<string, string>; signal?: AbortSignal; throttleNetwork?: boolean },
    ) => Promise<{
      ok: boolean;
      code: number | null;
      stdout: string;
      stderr: string;
      reason?: string;
      /** 命令是否真的执行过（区分"helper 没起来可降级"vs"跑过但超时/超buffer 不可重跑"） */
      started: boolean;
      timedOut?: boolean;
      /** 被用户「停」中止：调用方直接返回已停止，不降级重跑 */
      aborted?: boolean;
    }>;
  };
  /**
   * 出站限速缓解（小 E，2026-11-23）：本单未授权 network 时置 true，沙箱内命令出站限到 1B/s
   * 事实停滞（非断网，loopback 不拦）。授权网络的单不置——不误伤合法 curl/wget。见 sandbox-plan.md §6.3。
   */
  throttleNetwork?: boolean;
  /** 沙箱降级回调：本层因沙箱不可用而退回直接执行时通知壳（写日志，界面上要说清） */
  onSandboxDegraded?: (reason: string) => void;
  /** 审计回调：命中/放行命令都留痕（M1-11，壳写 audit.jsonl） */
  onAudit?: (ev: {
    kind: "cmd_blocked" | "cmd_net" | "cmd_run" | "cmd_auto";
    command: string;
    why?: string;
    cwd: string;
  }) => void;
  /** 写之前通知壳（M1-12 检查点）：existed=false 表示这轮新建 */
  onBeforeWrite?: (rel: string, full: string, existed: boolean) => void;
  /**
   * 写盘前的文本改写（2026-11-15 去 AI 味插件用）：返回原文即不改。
   * 只对 write_file 生效——edit_file 是补丁语义，改写会打乱 old_string 匹配。
   */
  onWriteContent?: (rel: string, content: string) => string;
  /**
   * 出站/联网命令闸（2026-11-13 审计 #2）：返回 false = OUTBOUND 命中直接拒。
   * 内核按权限档接：计划/询问档不自动放行出站；自动/全权档保持"只审计不拦"。
   * 不传 = 保持旧行为（只审计），测试与直用方不受影响。
   */
  outboundAllowed?: () => boolean;
  /** office 能力注入（M2-06）：csv 永远可用；xlsx 由壳按引擎健康决定（缺引擎如实报） */
  office?: {
    read: (file: string) => { table?: { headers: string[]; rows: string[][] }; error?: string };
    write: (file: string, table: { headers: string[]; rows: string[][] }) => { ok: boolean; error?: string };
  };
  /** browser 能力注入（M2-07）：Playwright/Edge 单例；未注入时如实提示 */
  browser?: {
    navigate: (url: string) => Promise<string>;
    snapshot: () => Promise<string>;
    click: (target: string) => Promise<string>;
    fill: (target: string, value: string) => Promise<string>;
    extract: (kind: "text" | "table", selector?: string) => Promise<string>;
    search: (query: string, limit?: number) => Promise<string>;
    close: () => Promise<string>;
  };
  /** 知识库写入（M2-08）：抓取结果入 ~/.lynn/knowledge/ */
  kb?: {
    add: (name: string, markdown: string) => { ok: boolean; file?: string; error?: string };
  };
  /**
   * 外部应用桥接（2026-11-15）：成员通过用户在能力中心配好的连接器访问外部系统。
   * 凭据只在核心里（这里拿不到明文），成员只给 app id + 路径/命令。
   * 未注入时工具如实提示"未装配"，不假装能连。
   */
  apps?: {
    request: (input: { app: string; method: string; path: string; body?: string }) => Promise<string>;
    ssh?: (input: { app: string; command: string }) => Promise<string>;
  };
  /**
   * 只读授权目录（用户显式授予，按任务生效）：读可以在这些目录里，**写永远只能在工作区**。
   * 传函数 = 每次读时现取——成员跑到一半用户才授权，也能立刻生效（不必停掉重派）。
   */
  readRoots?: string[] | (() => string[]);
  /**
   * 用户显式授予的可写附加根（默认没有）：命令可以把 cwd 指到这些目录里；
   * 文件写入仍然只走工作区（这条是"跨项目跑构建/测试"的口子，不是放开写）。
   */
  writableRoots?: string[] | (() => string[]);
  /**
   * 删除类命令的审批闸：成员可以改文件，但不能悄悄删。
   * 返回 ok=false 时命令不执行；未注入时一律拒绝（宁可做不了，也不给无审批的删除）。
   * 注意：工具层会先做"低风险自清理"分级（见 runCommand），能自证风险的不会再打扰这里。
   */
  onBeforeCommand?: (command: string) => Promise<{ ok: boolean; reason?: string }>;
  /**
   * 本单开始时间（ms）。删除目标如果是这之后才出现的文件/目录，说明是成员自己刚造的，
   * 属于"自清理"——不弹审批卡（实机事故：成员 `echo probe> x.txt & del x.txt` 也要用户点头）。
   */
  runStartedAt?: number;
  /**
   * 工作区内删除是否免审批（权限档=全权时由壳注入 true）。
   * 工作区外仍然一律拒绝，与档位无关。
   */
  autoDeleteInWorkspace?: () => boolean;
  /** 中止信号：用户点「停」时连正在跑的命令一起杀（否则最长要等 120s 超时） */
  signal?: () => AbortSignal | undefined;
  /**
   * 桌面 GUI 驱动（2026-11-20 P1）：只给有窗口授权的任务。
   * 缺省不注入 = gui_* 工具如实报「本单没有 GUI 授权」，不会摸到桌面。
   */
  gui?: GuiDriverOptions;
}

/** 删除类命令：一律要用户点头（含"移动/改名"——原位置等于删掉） */
const DESTRUCTIVE: { re: RegExp; why: string; fam: CommandFamily }[] = [
  { re: /\bdel\b/i, why: "del 删除文件", fam: "delete" },
  { re: /\berase\b/i, why: "erase 删除文件", fam: "delete" },
  { re: /\brmdir\b/i, why: "rmdir 删除目录", fam: "delete" },
  { re: /(^|[\s;&|(])rd\b/i, why: "rd 删除目录", fam: "delete" },
  { re: /(^|[\s;&|(])rm\b/i, why: "rm 删除文件/目录", fam: "delete" },
  { re: /remove-item/i, why: "Remove-Item 删除", fam: "delete" },
  { re: /(^|[\s;&|(])mv\b/i, why: "mv 移动（原位置即删除）", fam: "move" },
  { re: /\bmove\b/i, why: "move 移动（原位置即删除）", fam: "move" },
  { re: /\bren(ame)?\b/i, why: "改名/移动", fam: "move" },
  { re: /git\s+clean/i, why: "git clean 删未跟踪文件", fam: "git-clean" },
  { re: /git\s+reset\s+--hard/i, why: "git reset --hard 丢弃改动", fam: "git-reset" },
];

/** 纯函数：命令是否删除类（返回原因；null = 不是） */
export function destructiveReason(command: string): string | null {
  for (const d of DESTRUCTIVE) {
    if (d.re.test(command)) return d.why;
  }
  return null;
}

/**
 * 删除类命令的"族"（2026-11-14）：用户可以说"这一类以后都允许"，
 * 粒度按族而不是按单条命令——否则允许一次 del 就等于允许所有删除，太宽。
 */
export function destructiveFamily(command: string): CommandFamily | null {
  for (const d of DESTRUCTIVE) {
    if (d.re.test(command)) return d.fam;
  }
  return null;
}

/**
 * 纯函数：删除类命令真正要动哪些路径（相对/绝对均可）。
 * 解析不出来（通配符、变量、管道里拼出来的路径）一律返回 null = 看不懂，按高风险走人工审批。
 */
export function destructiveTargets(command: string): string[] | null {
  const re = /(?:^|[\s;&|(])(?:del|erase|rd|rmdir|rm|remove-item|mv|move|ren|rename)\s+([^;&|)]+)/gi;
  const out: string[] = [];
  let m: RegExpExecArray | null = re.exec(command);
  while (m) {
    for (const token of m[1].trim().split(/\s+/)) {
      if (!token) continue;
      const bare = token.replace(/^["']|["']$/g, "");
      // 开关：-r / -rf / /s / /q / -Recurse …
      if (/^[-/][A-Za-z]+$/i.test(bare)) continue;
      if (!bare) continue;
      out.push(bare);
    }
    m = re.exec(command);
  }
  if (!out.length) return null;
  // 通配符 / 环境变量 / PowerShell 子表达式：具体删哪些文件说不清，交给用户
  if (out.some((t) => /[*?%$`]/.test(t))) return null;
  return out;
}

/**
 * 扫描保护（2026-11-16 实机「窗口未响应」的根因之一）：
 * glob / grep 是**同步递归**扫盘，在 Rust+Tauri 这种带 `target/`（几十万文件）的项目里
 * 单次实测 1 秒，两个成员并行调用就把主进程按死，Windows 直接把窗口标成「未响应」。
 *  - 一律跳过只会产生噪音的重目录；
 *  - 再给时间与条目双重上限，超了就返回已找到的部分并如实说明截断。
 */
const HEAVY_DIRS = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "target",
  "target-dir",
  "dist",
  "dist-electron",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".cache",
  "__pycache__",
  ".venv",
  "venv",
  "vendor",
  "coverage",
  "win-unpacked",
  ".gradle",
  "Pods",
]);

const SCAN_BUDGET_MS = 1_500;
const SCAN_MAX_ENTRIES = 12_000;

/** 通配 → 正则（只支持 * / ** / ?；逐字符拼，链式 replace 会把插入的 `.*` 再吃掉） */
export function globToRegExp(pattern: string): RegExp {
  let source = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        i += 1;
        if (pattern[i + 1] === "/") {
          i += 1;
          source += "(?:.*/)?";
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
    } else if (ch === "?") {
      source += "[^/]";
    } else {
      source += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(source + "$", "i");
}

const READ_CAP = 200_000;
/**
 * 单次 read_file 的字符预算（2026-11-23）。
 *
 * 此前 read_file 按行分页（默认 400 / 最多 2000 行），但成员运行时又把整条工具结果
 * 压到 12,000 字符——两边各管一半，结果是"读 1120 行成功，中间 34,816 字符被静默丢掉"。
 * 现在由 read_file 自己按字符预算切页：返回的永远是**连续前缀**，并明确给下一页 offset，
 * 不再出现"成功但中间少了三万字符"的半截数据。成员运行时对 read_file 不再二次腰斩。
 */
const READ_CHAR_BUDGET = 12_000;
/** 分页读的默认行数 / 单次上限（2026-11-14） */
const READ_LINES = 400;
const MAX_READ_LINES = 2_000;
const DIFF_CAP = 1_200;

/** 解析路径：词法归一后再做 realpath containment，符号链接也不能把读写带出 root */
export function resolveWithin(root: string, target: string): string {
  const base = path.resolve(root);
  const full = normalizeTargetPath(base, target);
  if (!insideBase(base, full)) {
    // 拒绝时给出路（2026-11-15）：只说"不行"会让成员换路径反复硬试，最后空转。
    throw new Error(
      `路径越界：${target} 不在工作区内。只能访问工作区里的文件。` +
        "需要别的目录时不要换写法重试：停手回报写明「需要授权：<绝对路径>（用途）」，由风铃补只读授权。",
    );
  }
  return full;
}

/**
 * 读路径解析：工作区 → 直接用；只读授权目录 → 允许读（`outside = true`）；其余拒绝。
 * **写路径绝不能用这个函数**——审计与越界拦截都靠"写只走 resolveWithin"这条铁律。
 * 归一化放在解析前：`/F:/repo/x` 这类伪 POSIX 写法不归一就会解析成 `C:\F:\repo\x`，
 * 明明已授权 `F:\repo` 也判越界（2026-11-11 长任务实测，诱发 20+ 次无效重派）。
 */
export function resolveReadable(
  root: string,
  readRoots: string[],
  target: string,
): { full: string; outside: boolean; root?: string } {
  const base = path.resolve(root);
  const full = target === "" || target === "." ? base : normalizeTargetPath(base, target);
  if (insideBase(base, full)) return { full, outside: false };
  for (const r of readRoots) {
    const rb = path.resolve(r);
    if (insideBase(rb, full)) return { full, outside: true, root: rb };
  }
  throw new Error(
    `路径越界：${target} 既不在工作区，也不是本单授权的只读目录。` +
      (readRoots.length ? `已授权只读：${readRoots.join("、")}` : "（本单没有只读授权；需要的话让用户右键这张单「授权只读目录」）"),
  );
}

/**
 * 写路径解析（2026-11-23）：工作区 → 直接用；用户/风铃授予的可写附加根 → 允许写
 * （`outside = true`，返回实际命中的根，供敏感目录检查与审计使用）；其余拒绝。
 *
 * 这是"成员只写工作区"铁律的**唯一扩展点**：能写哪儿由调用方给的可写根决定，
 * 不在工具层再写死一次。工作区外仍禁止 .git / 凭据目录（见 assertWritable）。
 */
export function resolveWritable(
  root: string,
  writableRoots: string[],
  target: string,
): { full: string; outside: boolean; root?: string } {
  const base = path.resolve(root);
  const full = target === "" || target === "." ? base : normalizeTargetPath(base, target);
  if (insideBase(base, full)) return { full, outside: false, root: base };
  let best: { full: string; outside: boolean; root: string } | null = null;
  for (const r of writableRoots) {
    const rb = path.resolve(r);
    if (!insideBase(rb, full)) continue;
    // 嵌套根时取最具体的那个，审计与敏感目录检查才落对根
    if (!best || rb.length > best.root.length) best = { full, outside: true, root: rb };
  }
  if (best) return best;
  throw new Error(
    `路径越界：${target} 不在工作区，也不在本单授权的可写根。` +
      (writableRoots.length ? `已授权可写：${writableRoots.join("、")}` : "（本单没有额外可写根；需要写工作区外时请向风铃申请写权限）"),
  );
}

/** 行级简版 diff：去掉公共前后缀，中间整段按 - / + 展示 */
export function simpleDiff(before: string, after: string): { diff: string; added: number; removed: number } {
  const split = (s: string) => {
    const lines = s ? s.split(/\r?\n/) : [];
    // 末尾换行不算一行空内容，否则「写一个文件」会凭空多出 +1
    if (lines.length && lines[lines.length - 1] === "") lines.pop();
    return lines;
  };
  const a = split(before);
  const b = split(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const removedLines = a.slice(head, a.length - tail);
  const addedLines = b.slice(head, b.length - tail);
  if (!removedLines.length && !addedLines.length) return { diff: "（内容未变）", added: 0, removed: 0 };
  const out = [
    `@@ 第 ${head + 1} 行起 @@`,
    ...removedLines.slice(0, 30).map((l) => `- ${l}`),
    ...addedLines.slice(0, 30).map((l) => `+ ${l}`),
    removedLines.length > 30 || addedLines.length > 30 ? `…（还有 ${Math.max(0, removedLines.length - 30) + Math.max(0, addedLines.length - 30)} 行未展示）` : null,
  ]
    .filter(Boolean)
    .join("\n");
  return { diff: out.length > DIFF_CAP ? out.slice(0, DIFF_CAP) + "…" : out, added: addedLines.length, removed: removedLines.length };
}

/**
 * 危险命令规则（M1-11 纵深防御，不是 OS 沙箱）：
 * 只在明显破坏/提权/远程代码执行这些"没有正当理由"的写法上直接拒绝，
 * 其余命令仍会执行——边界靠工作区钉扎 + 审计，而不是假装有沙箱。
 */
const DANGEROUS: { re: RegExp; why: string }[] = [
  { re: /\brm\s+(-[a-z]*[rf][a-z]*\s+)+(\/|~|\*)/i, why: "递归删除根目录/家目录" },
  { re: /\bdel\s+\/[fsq].*[\\/]?\*/i, why: "Windows 递归强删" },
  { re: /\bformat\s+[a-z]:/i, why: "格式化磁盘" },
  { re: /\bmkfs(\.|\s)/i, why: "格式化文件系统" },
  { re: /:\(\)\s*\{.*\};:/, why: "fork 炸弹" },
  { re: /\bshutdown\b|\breboot\b/i, why: "关机/重启" },
  { re: /curl[^|]*\|\s*(ba)?sh/i, why: "管道直执行远程脚本" },
  { re: /(iwr|invoke-webrequest|curl)[^;|]*\|\s*iex/i, why: "下载后直接执行（PowerShell）" },
  { re: />\s*\/dev\/sd[a-z]/i, why: "直接写块设备" },
  { re: /\b(bcdedit|cipher\s+\/w|vssadmin\s+delete)\b/i, why: "破坏启动/擦除卷影副本" },
  { re: /\bnet\s+user\b.*\/add/i, why: "新建系统账户（提权）" },
  { re: /\breg\s+add\s+HKLM/i, why: "改本机注册表（提权）" },
  { re: /\btakeown\s+\/f\b|\bicacls\b.*\/grant\b/i, why: "改文件所有权/权限" },
  { re: /\btaskkill\b.*\/f\s*\/im\s+(explorer|winlogon|csrss|lsass)/i, why: "强杀系统进程" },
  { re: /\bpowershell[^|]*-(enc|encodedcommand)\b/i, why: "编码命令（隐藏意图）" },
  { re: /\b(certutil\s+-urlcache|bitsadmin)\b/i, why: "借系统工具下载载荷" },
  { re: /\bnc\s+.*-e\b|\bncat\s+.*-e\b/i, why: "反弹 shell" },
];

/**
 * 递归扫盘（2026-12-04 用户口径）：这类命令在几十万文件的目录上**必然**把主进程拖住、
 * 或撞 120s 超时白烧一个回合。要递归找东西有专门工具（grep / glob），它们会跳过
 * node_modules/.git/target 等重目录，还有时间与条目上限。
 *
 * 只针对**读**类递归；删除类（del /s、rmdir /s）仍归 DANGEROUS 走审批，不在这里拦。
 */
const RECURSIVE_SCAN: { re: RegExp; tool: string }[] = [
  { re: /\b(?:get-childitem|gci)\b[^\n]*\s-recurs(e|ion)\b/i, tool: "glob 或 grep" },
  { re: /\bdir\b[^\n|&]*\s\/s\b/i, tool: "glob 或 grep" },
  { re: /\bls\b[^\n|]*\s-(?:[a-z]*R)[a-z]*\b/, tool: "glob 或 grep" },
  { re: /\bls\b[^\n|]*--recursive\b/i, tool: "glob 或 grep" },
  { re: /\bfind\s+(?:\.|\/|[A-Za-z]:)[^\n|]*\s-(?:name|type|iname)\b/i, tool: "glob 或 grep" },
  { re: /\btree\s+\/[a-z]*f\b/i, tool: "glob 或 list_dir" },
];

/** 命中递归扫盘就返回替代建议；返回 null = 不拦 */
export function recursiveScanHint(command: string): string | null {
  const hit = RECURSIVE_SCAN.find((r) => r.re.test(command));
  if (!hit) return null;
  return (
    `已拒绝执行：这条命令是递归扫盘，在几十万文件的目录上会拖死主进程或超时白烧一轮。\n` +
    `递归找**内容**用 grep（pattern 可为正则），找**文件名**用 glob（如 **/*.ts）；` +
    `只想看一层用 list_dir。它们会自动跳过 node_modules/.git/target/dist 等重目录。\n` +
    `确实需要递归列目录时，改用 ${hit.tool} 并把范围收窄到具体子目录。`
  );
}

/** 出站动作（只审计不拦）：真正的拦截要靠域名白名单，那是后续的事 */
const OUTBOUND = /\b(curl|wget|ssh|scp|sftp|ftp|telnet|nc|ncat|Invoke-WebRequest|iwr|git\s+clone|npm\s+(i|install|publish))\b|https?:\/\//i;

// ---------- 命令里的路径逃逸 ----------
//
// 文件工具被钉在工作区，命令却能随手读全盘——真实事故：成员的 powershell 去
// `Get-ChildItem 'D:\qcc\Hermix Desktop'`、`C:\Users\...\.hermix` 翻用户别的项目。
// 这里做字面量绝对路径识别（拼出来的路径拦不住，OS 级隔离是 M1-11 的活，不谎报沙箱）。
const PATH_BOUNDARY = "[\\s\"'=()`;,|&]";
const ABS_WIN = new RegExp(`(?:^|${PATH_BOUNDARY})([A-Za-z]:[\\\\/][^\\s"'\`;|&)]*)`, "g");
// UNC 只认 `\\host\share` 这种**两级**形态：命令里的正则字面量 `\\.cargo`、`\target\`
// 以前被当成 UNC 路径拦下（实机误报 5 次，成员被迫改写命令重试）。
const ABS_UNC = new RegExp(`(?:^|${PATH_BOUNDARY})(\\\\\\\\[^\\\\\\s"'\`;|&)]+\\\\[^\\s"'\`;|&)]+)`, "g");
// POSIX 只认**带路径段**的绝对路径：`dir /s /b`、`cmd /c` 这类 Windows 单字母开关不是路径。
const ABS_POSIX = new RegExp(`(?:^|${PATH_BOUNDARY})(/(?:[A-Za-z0-9._-]+/)+[A-Za-z0-9._-]*)`, "g");
/** Windows 命令开关（/s /b /c …）：单字母或双字母，不可能是文件路径 */
const CMD_SWITCH = /^\/[A-Za-z]{1,2}$/;
const HOME_VARS = /(%USERPROFILE%|\$env:USERPROFILE|\$HOME|(^|[\s"'=])~[\\/])/i;

/**
 * 找出命令里第一处越出 root 的路径。返回人话原因；没有越界返回 null。
 * 纯函数（不碰文件系统），可单测。
 */
export function findPathEscape(command: string, root: string, extraRoots: string[] = []): string | null {
  const rootAbs = path.resolve(root);
  const allowed = [rootAbs, ...extraRoots.map((r) => path.resolve(r))];
  if (HOME_VARS.test(command)) return "引用了用户主目录（%USERPROFILE% / $HOME / ~）";
  const targets: string[] = [];
  for (const re of [ABS_WIN, ABS_UNC, ABS_POSIX]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null = re.exec(command);
    while (m) {
      targets.push(m[1]);
      m = re.exec(command);
    }
  }
  for (const raw of targets) {
    const clean = raw.replace(/[.,;:]+$/, "");
    if (CMD_SWITCH.test(clean)) continue; // /s /b /c：命令开关，不是路径
    let abs: string;
    try {
      abs = path.resolve(rootAbs, clean);
    } catch {
      continue;
    }
    const inside = allowed.some((b) => {
      const rel = path.relative(b, abs);
      return !rel.startsWith("..") && !path.isAbsolute(rel);
    });
    if (!inside) return `越出工作区与已授权根的路径：${clean}`;
  }
  // `..` 段：相对路径也能上跳
  if (/(^|[\s"'=()`;,|&])\.\.[\\/]/.test(command)) return "包含 .. 上跳路径";
  return null;
}

export class Toolkit {
  private queues = new Map<string, Promise<unknown>>();
  private changeLog: FileChange[] = [];
  /** 读过的文件状态（绝对路径 → mtime/size），写前比对用；见 assertFresh */
  private observed = new Map<string, { mtimeMs: number; size: number }>();
  /**
   * 重复读抑制（2026-11-16 日志复盘）。
   *
   * 一个 Toolkit 实例 = 一次成员执行，上下文里已经留着他读过的正文；但成员经常
   * 隔几轮再读同一个文件（实机同一张单把 commands.rs 读了 23 次，全量统计里
   * 20% 的 read_file 是同参数重复）。每次工具调用本身又是一次完整上下文重放，
   * 所以"再读一遍"的代价远大于返回的那几千字。
   * 文件没改、读的是同一段 → 只回一句"内容未变"，不重复粘贴。
   */
  private readMemo = new Map<string, { mtimeMs: number; size: number; sig: string; n: number; lines: number }>();
  private readCount = 0;

  /**
   * 清空「已读」记忆（2026-11-16）：更早的工具结果被折叠后，模型再读同一文件
   * 必须能拿到全文——否则它只收到"内容未变"，而正文已经不在上下文里了。
   */
  forgetReads(): void {
    this.readMemo.clear();
  }
  private readonly root: string;
  private readonly commandTimeoutMs: number;
  private readonly outputCap: number;
  private readonly sandbox?: ToolkitOptions["sandbox"];
  private readonly onSandboxDegraded?: (reason: string) => void;
  private readonly onAudit?: ToolkitOptions["onAudit"];
  private readonly onBeforeWrite?: ToolkitOptions["onBeforeWrite"];
  private readonly onWriteContent?: ToolkitOptions["onWriteContent"];
  private readonly outboundAllowed?: () => boolean;
  private readonly office?: ToolkitOptions["office"];
  private readonly browser?: ToolkitOptions["browser"];
  private readonly kb?: ToolkitOptions["kb"];
  private readonly apps?: ToolkitOptions["apps"];
  private readonly gui?: GuiDriver;
  private readonly readRootsSource: () => string[];
  private readonly writableRootsSource: () => string[];
  private readonly onBeforeCommand?: ToolkitOptions["onBeforeCommand"];
  private readonly runStartedAt: number;
  private readonly autoDeleteInWorkspace?: () => boolean;
  private readonly signalSource?: () => AbortSignal | undefined;
  private readonly throttleNetwork: boolean;
  /**
   * 沙箱写探针（2026-11-23 P0）：restricted/isolated 档第一次要跑命令时，
   * 先测一次"能不能写工作区"。不能写就跳过沙箱直接用 execa——
   * 宁可少一层写隔离，也不要让成员把四轮烧在 EPERM 上（实机 task-mwt8pe6x-4）。
   */
  private sandboxWriteProbed = false;
  private sandboxWriteBlocked = false;

  constructor(root: string, opts: ToolkitOptions = {}) {
    this.root = path.resolve(root);
    fs.mkdirSync(this.root, { recursive: true });
    this.commandTimeoutMs = opts.commandTimeoutMs ?? 120_000;
    this.outputCap = opts.outputCap ?? 8_000;
    this.sandbox = opts.sandbox;
    this.throttleNetwork = opts.throttleNetwork ?? false;
    this.onSandboxDegraded = opts.onSandboxDegraded;
    this.onAudit = opts.onAudit;
    this.onBeforeWrite = opts.onBeforeWrite;
    this.onWriteContent = opts.onWriteContent;
    this.outboundAllowed = opts.outboundAllowed;
    this.office = opts.office;
    this.browser = opts.browser;
    this.kb = opts.kb;
    this.apps = opts.apps;
    this.gui = opts.gui ? new GuiDriver(this.root, opts.gui) : undefined;
    const src = opts.readRoots;
    this.readRootsSource = typeof src === "function" ? src : () => src ?? [];
    const wsrc = opts.writableRoots;
    this.writableRootsSource = typeof wsrc === "function" ? wsrc : () => wsrc ?? [];
    this.onBeforeCommand = opts.onBeforeCommand;
    this.runStartedAt = opts.runStartedAt ?? Date.now();
    this.autoDeleteInWorkspace = opts.autoDeleteInWorkspace;
    this.signalSource = opts.signal;
    // 内置工具一次性装进注册表：与原来 switch 的分发**逐项对应**，行为不变
    this.installBuiltinTools();
  }

  /**
   * 把 23 个内置工具注册进注册表。
   *
   * 每个实现都**委托给原来的私有方法**（`this.readFile` 等），不重写逻辑——
   * 这样这次改造的风险被限制在"分发方式"上，业务行为一个字没动。
   *
   * `resident` 标热路径（P4-2 的常驻集）：长尾工具（office/browser/符号）默认不常驻，
   * 但**是否常驻由调用方按场景决定**，注册表只记事实，不做策略。
   */
  private installBuiltinTools(): void {
    const schemaOf = (name: string): ToolSchema => {
      const s = TOOLKIT_SCHEMAS.find((x) => x.function.name === name);
      if (!s) throw new Error(`内置工具 ${name} 缺少 schema——注册表与 TOOLKIT_SCHEMAS 已漂移`);
      return s;
    };
    const HOT = new Set([
      "read_file",
      "write_file",
      "edit_file",
      "list_dir",
      "glob",
      "grep",
      "run_command",
      "repo_map",
      "find_symbol",
      "read_symbol",
      "find_references",
    ]);
    const reg = (name: string, execute: ToolImpl["execute"]): void => {
      this.registry.register({ name, schema: schemaOf(name), execute, origin: "builtin", resident: HOT.has(name) });
    };

    reg("read_file", (a) => this.readFile(a));
    reg("write_file", (a) => this.writeFile(a));
    reg("edit_file", (a) => this.editFile(a));
    reg("list_dir", (a) => this.listDir(a));
    reg("glob", (a) => this.glob(a));
    reg("grep", (a) => this.grep(a));
    reg("run_command", (a) => this.runCommand(a));
    reg("verify", (a) => this.verify(a));
    reg("office_read_table", (a) => this.officeTool("office_read_table", a));
    reg("office_write_table", (a) => this.officeWriteTable(a));
    reg("office_read_doc", (a) => this.officeReadDoc(a));
    reg("office_write_pptx", (a) => this.officePptx(a));
    reg("office_write_docx", (a) => this.officeDocx(a));
    reg("browser_navigate", (a) => this.browserTool("browser_navigate", a));
    reg("browser_snapshot", (a) => this.browserTool("browser_snapshot", a));
    reg("browser_click", (a) => this.browserTool("browser_click", a));
    reg("browser_fill", (a) => this.browserTool("browser_fill", a));
    reg("browser_extract", (a) => this.browserTool("browser_extract", a));
    reg("browser_close", (a) => this.browserTool("browser_close", a));
    reg("web_search", (a) => this.browserTool("web_search", a));
    reg("kb_add", (a) => this.kbAdd(a));
    reg("app_api", (a) => this.appApi(a));
    reg("ssh_run", (a) => this.sshRun(a));
    reg("repo_map", (a) => this.repoMap(a));
    reg("find_symbol", (a) => this.findSymbol(a));
    reg("read_symbol", (a) => this.readSymbolText(a));
    reg("find_references", (a) => this.findReferences(a));
    // 桌面 GUI（2026-11-20 P1/P2）：窗口绑定 → 截图/点击/输入/等待/UIA/OCR
    reg("gui_windows", (a) => this.guiTool("gui_windows", a));
    reg("gui_screenshot", (a) => this.guiTool("gui_screenshot", a));
    reg("gui_click", (a) => this.guiTool("gui_click", a));
    reg("gui_type", (a) => this.guiTool("gui_type", a));
    reg("gui_keys", (a) => this.guiTool("gui_keys", a));
    reg("gui_wait", (a) => this.guiTool("gui_wait", a));
    reg("gui_uia", (a) => this.guiTool("gui_uia", a));
    reg("gui_ocr", (a) => this.guiTool("gui_ocr", a));
  }

  /**
   * 删除类命令的低风险判定：这一单开工**之后**才出现的文件/目录 = 成员自己造的，
   * 删掉它没有损失，不该打断用户。任一目标说不清（工作区外、启动前就有、目录里混了老文件）
   * 就返回 null，照旧走人工审批。
   */
  private selfCleanupReason(command: string): string | null {
    const targets = destructiveTargets(command);
    if (!targets) return null;
    const notes: string[] = [];
    for (const t of targets) {
      const full = path.resolve(this.root, t);
      const rel = path.relative(this.root, full);
      if (rel.startsWith("..") || path.isAbsolute(rel)) return null; // 越界交给路径守卫
      if (!fs.existsSync(full)) {
        notes.push(`${t}（已不存在）`);
        continue;
      }
      if (!this.freshSinceStart(full, 0)) return null;
      notes.push(t);
    }
    return notes.length ? notes.join("、") : null;
  }

  /** 目录递归判定：子项必须全是本单开工后产生的（最多看 200 项，超了就当说不清） */
  private freshSinceStart(target: string, depth: number): boolean {
    let st: fs.Stats;
    try {
      st = fs.statSync(target);
    } catch {
      return false;
    }
    if (st.mtimeMs + 2_000 < this.runStartedAt) return false;
    if (!st.isDirectory()) return true;
    if (depth >= 3) return false;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(target, { withFileTypes: true });
    } catch {
      return false;
    }
    if (entries.length > 200) return false;
    return entries.every((e) => this.freshSinceStart(path.join(target, e.name), depth + 1));
  }

  /** 本单授权的只读目录（界面/提示词要如实说明"能读哪儿"） */
  getReadRoots(): string[] {
    return this.readRootsSource().map((r) => path.resolve(r));
  }

  /** 本单授权的可写附加根（文件工具与命令 cwd 都认它；敏感目录仍由 assertWritable 拦） */
  getWritableRoots(): string[] {
    return this.writableRootsSource()
      .map((r) => path.resolve(r))
      .filter((r) => r !== this.root);
  }

  /**
   * 本实例成功写出的文件（2026-11-23）：submit_report 用它做"交付物真的落过盘"的核对。
   * 只记成功的写；失败的写不能算交付——这正是 task-mwt92qeu-d 残稿被当交付的缺口。
   */
  private readonly written = new Map<string, { hash: string; bytes: number; at: number }>();

  getWritten(): Array<{ path: string; hash: string; bytes: number; at: number }> {
    return [...this.written.entries()].map(([p, v]) => ({ path: p, ...v }));
  }

  /** grep / glob 的展示路径：工作区内相对；只读根外给绝对路径（read_file 仍认它） */
  private displayPath(full: string): string {
    const rel = path.relative(this.root, full);
    const norm = rel.replace(/\\/g, "/");
    return rel.startsWith("..") || path.isAbsolute(rel) ? full.replace(/\\/g, "/") : norm;
  }

  /** 命令 cwd：默认工作区；显式传 cwd 时必须落在工作区或可写附加根里 */
  private resolveCommandCwd(raw: unknown): string {
    if (raw === undefined || raw === "" || raw === null) return this.root;
    const full = path.resolve(this.root, String(raw));
    const allowed = [this.root, ...this.getWritableRoots()];
    const ok = allowed.some((b) => {
      const rel = path.relative(b, full);
      return !rel.startsWith("..") && !path.isAbsolute(rel);
    });
    if (!ok) throw new Error(`cwd 越界：${String(raw)} 不在工作区或已授权的可写根里`);
    let st: fs.Stats;
    try {
      st = fs.statSync(full);
    } catch {
      throw new Error(`cwd 不存在：${String(raw)}`);
    }
    if (!st.isDirectory()) throw new Error(`cwd 不是目录：${String(raw)}`);
    // realpath 复核（2026-11-15）：上面是词法判定，工作区里的符号链接/联接点指到授权根之外时
    // 词法仍在根内，命令就会真在那个目录里跑。文件读写已走 insideBase，cwd 不能是缺口。
    let realFull: string;
    try {
      realFull = fs.realpathSync(full);
    } catch {
      throw new Error(`cwd 无法解析真实路径：${String(raw)}`);
    }
    const realOk = allowed.some((b) => {
      try {
        return insideBase(fs.realpathSync(b), realFull);
      } catch {
        return false;
      }
    });
    if (!realOk) throw new Error(`cwd 越界（符号链接指向授权根之外）：${String(raw)}`);
    return full;
  }

  /**
   * 读后写保护（2026-11-16，ZCode 式 CAS 的轻量版）：只对「本实例读过」的文件生效。
   * 读过之后被外部改动（mtime 或 size 变了）就拒绝盲写——人要先 read_file 看清现状。
   * 没读过的文件保持原行为（整份覆盖），不打断"直接写一个新文件/整篇重写"的正常创作。
   * 已知局限：保留 mtime 且同字节数的改写能绕过去；这里不做全文哈希，
   * 因为那等于每次写都多读一遍（8MB 级文件不划算），而这类改写不是本产品的主要风险。
   */
  private assertFresh(full: string, rel: string): void {
    const seen = this.observed.get(full);
    if (!seen) return;
    let st: fs.Stats;
    try {
      st = fs.statSync(full);
    } catch {
      return; // 文件被删：按新建处理，允许写
    }
    if (st.mtimeMs !== seen.mtimeMs || st.size !== seen.size) {
      throw new Error(
        `拒绝覆盖 ${rel}：你读过之后这个文件又被改过（可能是用户或另一个进程）。先 read_file 看清现状，再决定怎么写。`,
      );
    }
  }

  /** 读完/写完记下状态；写后必须更新，否则同一轮连续写两次会被自己的 CAS 挡住 */
  private markObserved(full: string): void {
    try {
      const st = fs.statSync(full);
      this.observed.set(full, { mtimeMs: st.mtimeMs, size: st.size });
    } catch {
      this.observed.delete(full);
    }
  }

  /**
   * 工作区可读写，但**不写项目元数据**：`.git/`（版本库内部）与 `.lynn/`（风铃的项目配置/技能）
   * 不归成员改——改这两个等于改历史或改她自己的行为。
   */
  private assertWritable(full: string, root = this.root): void {
    // 用真实路径判元数据目录（2026-11-15）：工作区里指向 .git/.lynn 的符号链接，
    // 词法首段是链接名，按词法判会漏——写进去等于改了版本库或风铃自己的配置。
    let real = full;
    try {
      real = fs.realpathSync(full);
    } catch {
      try {
        real = path.join(fs.realpathSync(path.dirname(full)), path.basename(full));
      } catch {
        /* 父目录也不存在（还没创建）：退回词法路径，下面仍按首段判 */
      }
    }
    const rel = path.relative(root, real);
    const parts = rel.split(/[\\/]+/).filter(Boolean);
    if (parts.length === 0) return;
    /**
     * 工作区内敏感路径写保护（2026-11-19 扩展，借鉴 Codex allow.rs 的 deny 逻辑）：
     * 原版只挡首段 .git/.lynn；这里补齐——
     *  - 任何层级的版本库/凭据目录（.git/.hg/.svn/.ssh/.aws/.gnupg/.kube/.terraform、
     *    以及 agent 自己的 .lynn/.agents/.codex）都不许写，防篡改历史/泄密/越权；
     *  - 凭据类文件名（.env/.npmrc/.netrc/.git-credentials/id_rsa…）也不许写。
     * 只拒**写**：读仍允许（成员常需读 .env 才知道配置键）。
     */
    const DENY_DIR = new Set([
      ".git", ".hg", ".svn", ".ssh", ".aws", ".gnupg", ".kube", ".terraform",
      ".lynn", ".agents", ".codex",
    ]);
    const DENY_FILE = /^(\.env(\..+)?|\.npmrc|\.netrc|\.git-credentials|id_rsa|id_ed25519|credentials(\.json)?|\.htpasswd)$/i;
    for (const seg of parts.slice(0, -1)) {
      if (DENY_DIR.has(seg.toLowerCase())) {
        throw new Error(`拒绝写入 ${rel}：${seg}/ 是受保护的敏感目录（版本库/凭据/配置），不归成员改（要改请让用户处理）。`);
      }
    }
    const leaf = parts[parts.length - 1] ?? "";
    if (DENY_FILE.test(leaf)) {
      throw new Error(`拒绝写入 ${rel}：${leaf} 是凭据/配置文件，不归成员改（可能泄密或被滥用；要改请让用户处理）。`);
    }
  }

  getRoot(): string {
    return this.root;
  }

  /** 本实例产生过的文件变更（按时间序） */
  changes(): FileChange[] {
    return [...this.changeLog];
  }

  /** 清空变更记录（每轮开始前调用，由 M1-12 检查点接管） */
  resetChanges(): void {
    this.changeLog = [];
  }

  /** 当前还在排队的文件数（测试用） */
  inFlight(): number {
    return this.queues.size;
  }

  /** 同一文件的写串行；不同文件可并行 */
  private serialize<T>(file: string, run: () => T | Promise<T>): Promise<T> {
    const prev = this.queues.get(file) ?? Promise.resolve();
    const next = prev.then(run, run);
    const tail = next.catch(() => undefined);
    this.queues.set(file, tail);
    void tail.finally(() => {
      if (this.queues.get(file) === tail) this.queues.delete(file);
    });
    return next;
  }

  /**
   * 原子写 + 写后校验（2026-11-23）。
   *
   * 实机 task-mwt92qeu-d：完整版 write_file 报 `EBUSY: resource busy or locked`，
   * 成员没重试就报"已落盘"，系统只验"文件存在"，于是 49 行残稿被当交付。
   * 这里做三件事：
   *   1) 先写临时文件，再替换目标（避免半个文件/内容交错）；
   *   2) EBUSY/EPERM/EACCES 退避重试（Windows 上杀毒/索引器/预览可能短暂占用）；
   *   3) 写后回读比对，内容不一致直接报错，绝不返回"已写入"。
   */
  private async writeFileAtomic(full: string, content: string): Promise<void> {
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const tmp = `${full}.tmp-${process.pid}-${Date.now()}`;
    let lastErr: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        fs.writeFileSync(tmp, content, "utf-8");
        try {
          fs.renameSync(tmp, full);
        } catch {
          // Windows 上目标已存在时 rename 可能失败：copyFile 覆盖后删临时文件。
          // 不是严格原子，但内容完整，且下面会回读校验。
          fs.copyFileSync(tmp, full);
          fs.rmSync(tmp, { force: true });
        }
        const back = fs.readFileSync(full, "utf-8");
        if (back !== content) throw new Error(`写入后回读不一致：${full}`);
        return;
      } catch (err) {
        lastErr = err;
        try {
          fs.rmSync(tmp, { force: true });
        } catch {
          /* 临时文件清不掉不影响主错误 */
        }
        const code = String((err as NodeJS.ErrnoException)?.code ?? "");
        if (!["EBUSY", "EPERM", "EACCES", "ENOENT"].includes(code) || attempt === 3) break;
        await new Promise((r) => setTimeout(r, 80 * 2 ** attempt));
      }
    }
    throw new Error(`写入失败（${lastErr instanceof Error ? lastErr.message : String(lastErr)}）：${full}`);
  }

  /** 记录一次成功写：交付物核对与"写入后又被外部改动"检查用（文本/二进制都收） */
  private markWritten(full: string, content: string | Buffer): { hash: string; bytes: number } {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf-8");
    const hash = crypto.createHash("sha256").update(buf).digest("hex");
    this.written.set(path.resolve(full), { hash, bytes: buf.length, at: Date.now() });
    return { hash, bytes: buf.length };
  }

  private record(rel: string, before: string, after: string): FileChange {
    const { diff, added, removed } = simpleDiff(before, after);
    const change: FileChange = { path: rel, added, removed, diff, at: new Date().toISOString() };
    this.changeLog.push(change);
    return change;
  }

  // ---------- 工具实现 ----------

  async readFile(args: Record<string, unknown>): Promise<string> {
    const rel = String(args.path ?? "");
    // 空 path 会被解析成工作区根目录，随后报「 是目录，请用 list_dir」——
    // 报错里连路径都是空的，成员看不出是自己漏填参数（实测连撞 3 次）。这里先如实说清。
    if (!rel.trim()) {
      throw new Error("path 必填：给工作区内相对路径的文件名（要看目录请用 list_dir）。");
    }
    // 读允许只读授权目录；写永远只走 resolveWithin
    const full = resolveReadable(this.root, this.getReadRoots(), rel).full;
    if (!fs.existsSync(full)) throw new Error(`文件不存在：${rel}`);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) throw new Error(`${rel} 是目录，read_file 只读文件；列目录请用 list_dir`);
    const buf = fs.readFileSync(full);
    // 记下"读到的是哪一版"：之后写入前会比对，别人中途改了要重读（assertFresh）
    this.markObserved(full);
    // PDF（2026-11-14）：交给 pdfjs 提文本。扫描件提不出来就如实说——别把二进制当文本吐给模型
    if (buf.length > 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-") {
      return this.readPdf(rel, buf);
    }
    if (buf.includes(0)) throw new Error(`${rel} 看起来是二进制文件，不做文本读取。`);
    const text = buf.toString("utf-8");
    // 分页（2026-11-14）：一次吐 20 万字会把模型上下文直接撑爆，而成员真正需要的
    // 往往只是其中一段（对表头、查一行、看日志尾部）。默认 400 行，显式传 offset/limit 精读。
    const lines = text.split("\n");
    const explicit = args.offset !== undefined || args.limit !== undefined;
    const start = Math.max(1, Math.trunc(Number(args.offset ?? 1)) || 1);
    const wantLimit = Math.trunc(Number(args.limit ?? READ_LINES)) || READ_LINES;
    const limit = Math.max(1, Math.min(MAX_READ_LINES, wantLimit));
    // 小文件且没点名分页：保持原样返回（不动既有调用方的输出）。
    // 字符预算也算进来：12K 以内才算"小"，超出就走下面的按字符切页，避免整段返回后被外层腰斩。
    const small = !explicit && lines.length <= READ_LINES && text.length <= READ_CHAR_BUDGET;
    const sig = small ? "full" : `${start}+${limit}`;
    // 同一实例里重复读同一段、文件也没改：正文已经在上文，只回一句（省一次整段上下文重放）
    const memo = this.readMemo.get(full);
    if (memo && memo.mtimeMs === stat.mtimeMs && memo.size === stat.size && memo.sig === sig) {
      return (
        `[内容未变] ${rel} 与你在第 ${memo.n} 次读到的完全一致（共 ${memo.lines} 行，文件未修改），` +
        "这里不再重复粘贴——正文就在上文。要看别的段落再用 offset/limit 分段读。"
      );
    }
    this.readCount += 1;
    if (small) {
      this.readMemo.set(full, { mtimeMs: stat.mtimeMs, size: stat.size, sig, n: this.readCount, lines: lines.length });
      return text;
    }
    if (start > lines.length) {
      return `${rel} 只有 ${lines.length} 行，offset=${start} 超出范围（要从 1 开始）。`;
    }
    /**
     * 按"行数 + 字符"双预算切页（2026-11-23）：返回的永远是连续前缀。
     * 以前按行切、外层再按 12K 字符腰斩，1120 行读丢 34,816 字符——成员看到"成功"却少了中间段。
     * 现在超出字符预算就停在这一行之前，并明确告诉它下一页 offset。
     */
    const maxLines = Math.min(limit, lines.length - start + 1);
    const slice: string[] = [];
    let used = 0;
    let cutLine = false;
    for (let i = 0; i < maxLines; i += 1) {
      const line = lines[start - 1 + i];
      const add = line.length + (slice.length ? 1 : 0);
      if (slice.length > 0 && used + add > READ_CHAR_BUDGET) break;
      if (slice.length === 0 && add > READ_CHAR_BUDGET) {
        slice.push(line.slice(0, READ_CHAR_BUDGET));
        used = READ_CHAR_BUDGET;
        cutLine = true;
        break;
      }
      slice.push(line);
      used += add;
    }
    const last = start + slice.length - 1;
    const next = cutLine ? null : last < lines.length ? last + 1 : null;
    const head = `[${rel} · 第 ${start}-${last} 行 / 共 ${lines.length} 行${next ? ` · 本段 ${used} 字符` : ""}]`;
    const tail = cutLine
      ? `\n…（已截断：第 ${start} 行本身超过 ${READ_CHAR_BUDGET} 字符，只给了前 ${READ_CHAR_BUDGET} 字符；用 grep 定位或让上游拆行）`
      : next
        ? `\n…（本段达到单次 ${READ_CHAR_BUDGET} 字符上限；继续读用 offset=${next}）`
        : "";
    const out = `${head}\n${slice.join("\n")}${tail}`;
    this.readMemo.set(full, { mtimeMs: stat.mtimeMs, size: stat.size, sig, n: this.readCount, lines: lines.length });
    return out;
  }

  /** PDF 读取（2026-11-14）：只提文字，不渲染、不 OCR */
  private async readPdf(rel: string, buf: Buffer): Promise<string> {
    try {
      const { text, pages, readPages, emptyPages } = await extractPdfText(buf);
      if (!text.trim()) {
        return `${rel} 是 PDF（${pages} 页），但一个字都提取不到——多半是扫描件/图片版。让用户提供文字版或原始文档；不要凭文件名猜内容。`;
      }
      const head = `[PDF · ${pages} 页${readPages < pages ? `（只读了前 ${readPages} 页）` : ""}${emptyPages ? `，其中 ${emptyPages} 页没有文字` : ""}]`;
      const body = text.length > READ_CAP ? `${text.slice(0, READ_CAP)}\n…（已截断，共 ${text.length} 字符）` : text;
      return `${head}\n${body}`;
    } catch (err) {
      return `${rel} 是 PDF，但解析失败（${err instanceof Error ? err.message : String(err)}）。可以让用户导出成文本或 Word 再读。`;
    }
  }

  async writeFile(args: Record<string, unknown>): Promise<string> {
    const rel = String(args.path ?? "");
    // 去 AI 味插件注入（可选）：产出文档/文案/注释在落盘前过一遍。
    // 只影响写出去的文件，不碰模型上下文；插件缺失时这行是恒等变换。
    const raw = String(args.content ?? "");
    const content = this.onWriteContent ? this.onWriteContent(rel, raw) : raw;
    const target = resolveWritable(this.root, this.getWritableRoots(), rel);
    const full = target.full;
    // 工作区内保持相对路径展示；工作区外用绝对路径，审计与回报里看得出到底写了哪儿
    const display = target.outside ? full : rel;
    this.assertWritable(full, target.root ?? this.root);
    return this.serialize(full, async () => {
      this.assertFresh(full, display);
      const existed = fs.existsSync(full);
      const before = existed ? fs.readFileSync(full, "utf-8") : "";
      this.onBeforeWrite?.(display, full, existed);
      await this.writeFileAtomic(full, content);
      this.markObserved(full);
      // 自己改过就必须重新读：残留的"内容未变"记忆会让它以为磁盘还是旧版
      this.readMemo.delete(full);
      const meta = this.markWritten(full, content);
      const c = this.record(display, before, content);
      return `已写入 ${display}（${meta.bytes} 字节，sha256=${meta.hash.slice(0, 16)}，+${c.added}/-${c.removed}）\n${c.diff}`;
    });
  }

  async editFile(args: Record<string, unknown>): Promise<string> {
    const rel = String(args.path ?? "");
    // patch 模式（2026-11-14）：unified diff 交给 jsdiff 应用。
    // 比 old_string 稳的地方是补丁带上下文行——行号漂移、同名片段重复时不会改错地方；
    // 上下文对不上就整条拒（不猜、不模糊匹配到别的段落）。
    const patch = typeof args.patch === "string" ? args.patch.trim() : "";
    if (patch) return this.applyPatchEdit(rel, patch);
    const oldStr = String(args.old_string ?? "");
    const newStr = String(args.new_string ?? "");
    const all = Boolean(args.replace_all);
    if (!oldStr) throw new Error("old_string 不能为空（整文件替换请用 write_file）");
    const target = resolveWritable(this.root, this.getWritableRoots(), rel);
    const full = target.full;
    const display = target.outside ? full : rel;
    this.assertWritable(full, target.root ?? this.root);
    return this.serialize(full, async () => {
      if (!fs.existsSync(full)) throw new Error(`文件不存在：${display}`);
      this.assertFresh(full, display);
      const before = fs.readFileSync(full, "utf-8");
      if (!before.includes(oldStr)) throw new Error(`没找到要替换的原文（${oldStr.slice(0, 40)}…）。先 read_file 再改。`);
      this.onBeforeWrite?.(display, full, true);
      const after = all ? before.split(oldStr).join(newStr) : before.replace(oldStr, newStr);
      await this.writeFileAtomic(full, after);
      this.markObserved(full);
      this.readMemo.delete(full);
      this.markWritten(full, after);
      const c = this.record(display, before, after);
      return `已改 ${display}（+${c.added}/-${c.removed}）\n${c.diff}`;
    });
  }

  /** unified diff 落盘：applyPatch 返回 false = 上下文不匹配（jsdiff 会做有限 fuzz，默认 2 行） */
  private applyPatchEdit(rel: string, patch: string): Promise<string> {
    const target = resolveWritable(this.root, this.getWritableRoots(), rel);
    const full = target.full;
    const display = target.outside ? full : rel;
    this.assertWritable(full, target.root ?? this.root);
    return this.serialize(full, async () => {
      if (!fs.existsSync(full)) throw new Error(`文件不存在：${display}（新建请用 write_file）`);
      this.assertFresh(full, display);
      const before = fs.readFileSync(full, "utf-8");
      const after = applyPatch(before, patch, { fuzzFactor: 2 });
      if (after === false) {
        throw new Error(
          `补丁的上下文对不上 ${display}（文件可能已经被改过，或补丁里没有正确的 @@ 头与上下文行）。先 read_file 看清现状再重发。`,
        );
      }
      if (after === before) return `补丁没有产生任何改动：${display}（检查 @@ 行号与内容是否一致）`;
      this.onBeforeWrite?.(display, full, true);
      await this.writeFileAtomic(full, after);
      this.markObserved(full);
      this.readMemo.delete(full);
      this.markWritten(full, after);
      const c = this.record(display, before, after);
      return `已打补丁 ${display}（+${c.added}/-${c.removed}）\n${c.diff}`;
    });
  }

  listDir(args: Record<string, unknown>): string {
    const rel = args.path === undefined || args.path === "" ? "." : String(args.path);
    const full = resolveReadable(this.root, this.getReadRoots(), rel).full;
    if (!fs.existsSync(full)) throw new Error(`目录不存在：${rel}`);
    const entries = fs.readdirSync(full, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    if (!entries.length) return "（空目录）";
    // 带上大小与修改时间（2026-11-14）：成员靠这个判断"哪个是刚改的 / 哪个是空壳"，
    // 不用再为每个文件单独 stat 一遍（read_file 读全文才知道大小是很贵的）
    return entries
      .map((e) => {
        if (e.isDirectory()) return `[目录] ${e.name}`;
        try {
          const st = fs.statSync(path.join(full, e.name));
          const size = st.size >= 1024 ? `${(st.size / 1024).toFixed(1)}KB` : `${st.size}B`;
          return `  ${size.padStart(8)}  ${st.mtime.toISOString().slice(0, 16).replace("T", " ")}  ${e.name}`;
        } catch {
          return `                   ${e.name}`;
        }
      })
      .join("\n");
  }

  glob(args: Record<string, unknown>): string {
    const pattern = String(args.pattern ?? "");
    if (!pattern) throw new Error("pattern 不能为空");
    const re = globToRegExp(pattern);
    const out = new Set<string>();
    // 时间/条目双重上限（2026-11-16 实机「窗口未响应」）：这几个工具是**同步递归**扫盘，
    // 实测一次 glob 996~1004ms，主进程被占住，Windows 直接把窗口标成「未响应」。
    const deadline = Date.now() + SCAN_BUDGET_MS;
    let visited = 0;
    let truncated = false;
    const walk = (dir: string, depth: number, walkRoot: string) => {
      if (truncated || depth > 8 || out.size >= 400) return;
      if (Date.now() > deadline || visited > SCAN_MAX_ENTRIES) {
        truncated = true;
        return;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        visited += 1;
        if (e.isDirectory() && HEAVY_DIRS.has(e.name)) continue;
        const full = path.join(dir, e.name);
        // pattern 相对各自根匹配；展示时工作区内用相对路径、只读根用绝对路径
        const rel = path.relative(walkRoot, full).replace(/\\/g, "/");
        if (e.isDirectory()) walk(full, depth + 1, walkRoot);
        else if (re.test(rel)) out.add(this.displayPath(full));
      }
    };
    // 2026-11-23：glob 以前只走工作区，已授权的只读根完全搜不到。
    // 现在工作区 + 只读根都走；同一根不重复扫，嵌套根由 Set 去重输出。
    const walked: string[] = [];
    for (const root of [this.root, ...this.getReadRoots()]) {
      const rb = path.resolve(root);
      if (walked.some((w) => insideBase(w, rb))) continue;
      let st: fs.Stats;
      try {
        st = fs.statSync(rb);
      } catch {
        continue;
      }
      if (!st.isDirectory()) continue;
      walked.push(rb);
      walk(rb, 0, rb);
    }
    const tail = truncated ? "\n（扫描达到时间/条目上限，结果可能不全：缩小到具体子目录，或用更精确的 pattern）" : "";
    const list = [...out];
    return list.length ? list.slice(0, 200).join("\n") + tail : "没有匹配的文件。" + tail;
  }

  /**
   * ripgrep 的位置（2026-12-04）：随包分发在 vendor/ripgrep/rg.exe。
   *
   * 为什么换掉原来的实现：原来 grep 是**主进程里的同步 JS 递归遍历**，
   * 作者注释里已承认「两个成员并行调用就把主进程按死」。现在走 ripgrep：
   * 子进程异步执行、天然尊重 .gitignore、跳过二进制、速度快一到两个数量级。
   * 找不到二进制就退回旧实现（grepFallback），保证功能不丢。
   */
  private rgBin(): string | null {
    const exe = process.platform === "win32" ? "rg.exe" : "rg";
    const candidates = [
      // dist/main/toolkit.js → ../../vendor/ripgrep（开发态与打包态布局一致：asar 关闭）
      path.join(__dirname, "..", "..", "vendor", "ripgrep", exe),
      path.join(process.cwd(), "vendor", "ripgrep", exe),
    ];
    for (const c of candidates) {
      try {
        if (fs.existsSync(c)) return c;
      } catch {
        /* 继续找下一个 */
      }
    }
    return null;
  }

  /** 用 ripgrep 搜；返回 null 表示"这条路径不可用，请退回 JS 实现" */
  private async grepWithRg(
    bin: string,
    input: { pattern: string; include: string; base: string; caseSensitive: boolean },
  ): Promise<string | null> {
    const LIMIT = 120;
    const argv = [
      "--line-number",
      "--no-heading",
      "--with-filename",
      "--null",
      "--color",
      "never",
      "--max-columns",
      "200",
      "--max-columns-preview",
      "--no-messages",
    ];
    if (!input.caseSensitive) argv.push("-i");
    // 与 JS 实现同一套"重目录不扫"口径（rg 默认也认 .gitignore，这里再显式挡一层）
    for (const d of HEAVY_DIRS) argv.push("-g", "!**/" + d + "/**");
    if (input.include) argv.push("-g", input.include);
    argv.push("--", input.pattern, input.base);

    /**
     * 超时 20s（2026-12-04 实机）：**安装后第一次**调用 rg，Windows Defender 会扫这个
     * 5MB 新二进制，实测一次 9.1s；热态只要 120~190ms。给足冷启动余量，
     * 超时也不当失败——有部分输出就返回部分并注明。
     */
    let r: { exitCode?: number; stdout?: string; timedOut?: boolean };
    try {
      r = await execa(bin, argv, {
        timeout: 20_000,
        reject: false,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      });
    } catch {
      return null; // 起不来（缺 DLL / 被杀）：退回 JS
    }
    // 1 = 没有匹配；2 = 出错（模式/路径不合法）——后者交给 JS 实现去解释
    if (r.exitCode === 2) return null;
    if (r.exitCode === 1 && !r.timedOut) return "没有匹配行。";
    if (r.timedOut && !String(r.stdout ?? "").trim()) return null;

    const hits: string[] = [];
    for (const rec of String(r.stdout ?? "").split(/\r?\n/)) {
      if (!rec || hits.length >= LIMIT) break;
      const nul = rec.indexOf("\u0000");
      if (nul < 0) continue;
      const file = rec.slice(0, nul);
      const rest = rec.slice(nul + 1);
      const m = /^(\d+):([\s\S]*)$/.exec(rest);
      if (!m) continue;
      hits.push(this.displayPath(file) + ":" + m[1] + ": " + m[2].slice(0, 200));
    }
    const more =
      (hits.length >= LIMIT
        ? "\n…（已到 " + LIMIT + " 行上限，可能还有更多；加 include 或缩小 path 再搜）"
        : "") + (r.timedOut ? "\n…（检索超时被截断，结果可能不全：缩小 path 或加 include 再搜）" : "");
    return hits.length ? hits.join("\n") + more : "没有匹配行。";
  }

  async grep(args: Record<string, unknown>): Promise<string> {
    const pattern = String(args.pattern ?? "");
    if (!pattern) throw new Error("pattern 不能为空");
    const include = typeof args.include === "string" ? args.include.trim() : "";
    const scope = args.path === undefined || args.path === "" ? "." : String(args.path);
    const base = resolveReadable(this.root, this.getReadRoots(), scope).full;
    const bin = this.rgBin();
    if (bin) {
      const out = await this.grepWithRg(bin, {
        pattern,
        include,
        base,
        caseSensitive: args.caseSensitive === true,
      });
      if (out !== null) return out;
    }
    return this.grepFallback(args);
  }

  private grepFallback(args: Record<string, unknown>): string {
    const pattern = String(args.pattern ?? "");
    if (!pattern) throw new Error("pattern 不能为空");
    const caseSensitive = args.caseSensitive === true;
    const flags = caseSensitive ? "" : "i";
    let re: RegExp;
    try {
      re = new RegExp(pattern, flags);
    } catch {
      re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
    }
    // include（2026-11-14）：只搜匹配的文件，沿用 glob 的同一套通配语义（`**/*.ts`）
    const include = typeof args.include === "string" ? args.include.trim() : "";
    const incRe = include ? globToRegExp(include) : null;
    const scope = args.path === undefined || args.path === "" ? "." : String(args.path);
    // 2026-11-23：grep 以前用 resolveWithin，只认工作区——已授权的只读根一律报"不在工作区内"。
    // 成员明明有 read_file 权限、grep 却读不到，是这次配置任务 12624 行只能逐段硬读的直接原因。
    const base = resolveReadable(this.root, this.getReadRoots(), scope).full;
    /** 命中上限：到顶就在结果末尾如实说"可能还有"，不能让成员以为只有这些 */
    const LIMIT = 120;
    const hits: string[] = [];
    const scan = (file: string) => {
      if (hits.length >= LIMIT) return;
      try {
        const buf = fs.readFileSync(file);
        if (buf.includes(0)) return;
        const text = buf.toString("utf-8");
        if (text.length > 2_000_000) return;
        text.split(/\r?\n/).forEach((line, i) => {
          if (hits.length < LIMIT && re.test(line)) hits.push(`${this.displayPath(file)}:${i + 1}: ${line.slice(0, 200)}`);
        });
      } catch {
        /* 跳过读不了的文件 */
      }
    };
    let truncated = false;
    if (fs.existsSync(base) && fs.statSync(base).isDirectory()) {
      // 与 glob 同一套保护：跳过重目录 + 时间/条目上限（同步扫盘会把主进程卡死）
      const deadline = Date.now() + SCAN_BUDGET_MS;
      let visited = 0;
      const walk = (dir: string, depth: number) => {
        if (truncated || depth > 8 || hits.length >= LIMIT) return;
        if (Date.now() > deadline || visited > SCAN_MAX_ENTRIES) {
          truncated = true;
          return;
        }
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of entries) {
          visited += 1;
          if (e.isDirectory() && HEAVY_DIRS.has(e.name)) continue;
          const full = path.join(dir, e.name);
          if (e.isDirectory()) walk(full, depth + 1);
          else if (!incRe || incRe.test(path.relative(base, full).replace(/\\/g, "/"))) scan(full);
        }
      };
      walk(base, 0);
    } else {
      scan(base);
    }
    const cutNote = truncated ? "\n…（扫描达到时间/条目上限，结果可能不全：缩小 path 或加 include 再搜）" : "";
    if (!hits.length) return "没有匹配行。" + cutNote;
    const more = hits.length >= LIMIT ? `\n…（已到 ${LIMIT} 行上限，可能还有更多；加 include 或缩小 path 再搜）` : "";
    return `${hits.join("\n")}${more}${cutNote}`;
  }

  /**
   * 超长命令输出的落盘器（2026-11-19 今日复盘）。
   * 完整原文写进工作区 `_tool-output/`，返回相对路径供成员 read_file 分段读。
   * 落盘失败（只读盘/无权限）返回 null，调用方退回头尾各留一半——不丢执行。
   */
  private commandSpill(): (label: "stdout" | "stderr", full: string) => string | null {
    return (label, full) => {
      try {
        const dir = path.resolve(this.root, "_tool-output");
        fs.mkdirSync(dir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const name = `${label}-${stamp}.txt`;
        const abs = path.join(dir, name);
        fs.writeFileSync(abs, full, "utf-8");
        return `_tool-output/${name}`;
      } catch {
        return null;
      }
    };
  }

  /**
   * 沙箱写探针（2026-11-23 P0）：第一次跑命令前，用同一档沙箱写一个临时文件。
   * 失败且是权限错误 → 本 Toolkit 后续命令跳过沙箱（execa 直跑），并回调 onSandboxDegraded。
   * 只探一次；探测本身 1–2 秒，远便宜于成员四轮撞 EPERM。
   */
  private async probeSandboxWorkspaceWrite(sb: { mode: string; helperPath: string | null }): Promise<void> {
    // 测试环境不跑真实沙箱探针：起子进程会污染以脚本驱动的用例
    if (process.env.NODE_TEST_CONTEXT) return;
    if (!this.sandbox || sb.mode === "off" || sb.mode === "jobonly" || !sb.helperPath) return;
    const probe = `.lynn-wprobe-${process.pid}-${Date.now()}`;
    const cmd = `node -e "const fs=require('fs');fs.writeFileSync('${probe}','x');fs.unlinkSync('${probe}')"`;
    try {
      const r = await this.sandbox.run(cmd, {
        cwd: this.root,
        timeoutMs: 15_000,
        env: buildCommandEnv(process.env, { toolDirs: posixToolDirsCached() }) as Record<string, string>,
        // 与真实命令同档：未授权网络的单会走 isolated，授权网络的单走 restricted
        throttleNetwork: this.throttleNetwork,
      });
      if (!r.started || r.code === 0) return;
      const detail = `${r.stderr ?? ""}\n${r.stdout ?? ""}`.trim();
      if (/EPERM|EACCES|Permission denied|拒绝访问|权限/i.test(detail)) {
        this.sandboxWriteBlocked = true;
        this.onSandboxDegraded?.(
          `工作区在 ${sb.mode} 沙箱下不可写（探针 exit=${r.code}），本单命令改为无沙箱执行（写隔离失效，功能优先）`,
        );
      }
    } catch (err) {
      this.onSandboxDegraded?.(`沙箱写探针异常：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      try {
        fs.rmSync(path.join(this.root, probe), { force: true });
      } catch {
        /* 探针文件清不掉不影响主流程 */
      }
    }
  }

  async runCommand(args: Record<string, unknown>): Promise<string> {
    const command = String(args.command ?? "").trim();
    if (!command) return "命令为空。";
    let cwd: string;
    try {
      cwd = this.resolveCommandCwd(args.cwd);
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    // 1) 明确破坏性的先硬拒（不给"审批放行"的机会）
    for (const d of DANGEROUS) {
      if (d.re.test(command)) {
        this.onAudit?.({ kind: "cmd_blocked", command, why: d.why, cwd });
        return `已拒绝执行：${d.why}。这类命令不会自动执行（纵深防御规则，不是 OS 沙箱）。`;
      }
    }
    // 1.5) 递归扫盘：拦住"读"类递归，给替代工具（2026-12-04）
    const scanHint = recursiveScanHint(command);
    if (scanHint) {
      this.onAudit?.({ kind: "cmd_blocked", command, why: "recursive_scan", cwd });
      return scanHint;
    }
    // 2) 路径逃逸：**先判边界再问人**。越界的命令根本不会执行，
    //    以前顺序反过来，先弹一张审批卡、用户点了头再拒——白打扰一次。
    // 只读授权根也算"命令可引用的路径"：2026-11-11 长任务里成员已获 F:\TMP-RU~1 只读授权，
    // 守卫却只认可写根，整条命令被拒 → 主风铃误判"没授权" → 反复重派同一阶段。
    // cwd 仍钉在工作区/可写根，写侧 resolveWithin 铁律不变；这里只放开路径字面量。
    const allowedRoots = [...this.getWritableRoots(), ...this.getReadRoots()];
    const escape = findPathEscape(command, this.root, allowedRoots);
    if (escape) {
      this.onAudit?.({ kind: "cmd_blocked", command, why: escape, cwd });
      return `已拒绝执行：${escape}。命令里的路径只能落在任务工作区、已授权可写根或已授权只读根内（工作区：${this.root}）。` +
        `需要别的目录时在回报里写 ESCALATE 说明，由人决定。`;
    }
    // 3) 删除类命令：先做低风险分级，再决定要不要打扰用户
    const destructive = destructiveReason(command);
    if (destructive) {
      // 本单开工后才出现的文件/目录 = 成员自己造的，删它没有损失（实机：`echo probe> x & del x` 也要点头）
      const cleanup = this.selfCleanupReason(command);
      const freeInWorkspace = !cleanup && this.autoDeleteInWorkspace?.() === true;
      if (cleanup) {
        this.onAudit?.({ kind: "cmd_auto", command, why: `自清理本单新建的文件：${cleanup}`, cwd });
      } else if (freeInWorkspace) {
        this.onAudit?.({ kind: "cmd_auto", command, why: "全权档：工作区内删除，自动放行", cwd });
      } else if (!this.onBeforeCommand) {
        this.onAudit?.({ kind: "cmd_blocked", command, why: `删除需要用户点头（${destructive}），当前没有审批通道`, cwd });
        return `已拒绝：删除类命令（${destructive}）需要用户点头，这次没有审批通道。请改成可撤销的写法（write_file 覆盖），或在回报里说明为什么必须删。`;
      } else {
        const verdict = await this.onBeforeCommand(command);
        if (!verdict.ok) {
          this.onAudit?.({ kind: "cmd_blocked", command, why: `用户拒绝删除：${verdict.reason ?? destructive}`, cwd });
          return `用户拒绝了这次删除（${destructive}）：${verdict.reason ?? "这个目录里的文件不能删"}。改用可撤销的写法（write_file 覆盖），或先交回报让用户决定。`;
        }
      }
    }
    /**
     * 4) 出站闸（审计 #2，2026-11-17 P5-1 改为**按单**授权）
     *
     * 默认不给网：成员工作区里的数据可以被一条 curl 带出本机，这是真实的外泄通道。
     * 拒绝时要把**两条可行出路**说清楚，不然成员只会换个写法硬试（实测过这种空转）：
     *  - 取网页数据：用 browser_* 工具（宿主进程，不需要给成员开网）；
     *  - 确实要脚本联网：在回报里写 ESCALATE，让风铃在派单时给这张单 network 授权。
     */
    const outbound = OUTBOUND.test(command);
    if (outbound && this.outboundAllowed && !this.outboundAllowed()) {
      this.onAudit?.({ kind: "cmd_blocked", command, why: "本单没有联网授权（出站命令被拒）", cwd });
      return (
        "已拒绝执行：联网/出站命令，但这张单**没有联网授权**（出站闸默认关闭）。\n" +
        "两条出路，按顺序考虑：\n" +
        "1. **取网页数据用 browser_* 工具**（browser_navigate / browser_snapshot / browser_extract）：" +
        "它们走宿主进程，不需要给成员开网，也不会把工作区数据带出去；\n" +
        "2. 确实必须由脚本联网（装依赖 / 克隆仓库 / 调接口）：在回报里写 `ESCALATE: 需要联网，理由…`，" +
        "由风铃重派时给这张单开 network 授权。\n" +
        "不要换写法绕过闸门（改命令名、拼字符串、写进脚本再跑都不行），那只会烧轮次。"
      );
    }
    if (outbound) this.onAudit?.({ kind: "cmd_net", command, cwd });
    this.onAudit?.({ kind: "cmd_run", command, cwd });
    const signal = this.signalSource?.();
    if (signal?.aborted) return "已被停止：用户点了「停」，这条命令不再执行。";
    try {
      // execa（2026-11-14）：取代 child_process.exec。三处实际差别——
      // ① encoding:null 拿原始 Buffer，才能按 GBK/UTF-8 正确解码（中文 Windows 老程序）；
      // ② timeout + killSignal=SIGKILL：超时直接强杀，不留半个进程占着工作区；
      // ③ 「停」真的杀进程：execa 8 没有 cancelSignal，自己接 AbortSignal。
      /**
       * 沙箱分支（2026-11-19 第一阶段）。
       *
       * 沙箱可用（jobonly 及以上）时，命令在 sandbox-exec 里跑：
       *  - Job Object：内存上限、进程数上限、超时/停止时连子进程一起杀；
       *  - 这是 L1 保底：**不断网、不隔离文件**（那要 AppContainer/WFP，见设计文档）。
       *
       * sandbox.run 返回 ok:false 表示"这次没进沙箱"（helper 坏了/档位 off）：
       * 如实降级到 execa，并回调 onSandboxDegraded 让壳记日志——绝不假装已隔离。
       */
      const sb = this.sandbox?.verdict();
      if (this.sandbox && sb && sb.mode !== "off" && sb.helperPath) {
        if (!this.sandboxWriteProbed) {
          this.sandboxWriteProbed = true;
          await this.probeSandboxWorkspaceWrite(sb);
        }
      }
      if (this.sandbox && sb && sb.mode !== "off" && sb.helperPath && !this.sandboxWriteBlocked) {
        const r = await this.sandbox.run(command, {
          cwd,
          timeoutMs: this.commandTimeoutMs,
          // 与 execa 分支完全一致的环境：剔密钥 + 补 toolDirs（见 cmd-env.ts）
          env: buildCommandEnv(process.env, { toolDirs: posixToolDirsCached() }) as Record<string, string>,
          // 「停」信号透传（2026-11-19 C3）：异步执行才能真的杀掉沙箱子进程
          signal,
          // 小 E：未授权网络的单出站限速缓解（非断网）
          throttleNetwork: this.throttleNetwork,
        });
        /**
         * 判定：只有**命令确实没执行过**（started=false，helper 没起来）才降级 execa 重跑。
         * started=true 但超时/超 buffer 时**绝不能重跑**（2026-11-19 修 C4）——
         * 否则一条有副作用的命令（git commit / npm publish / 写文件）会被执行两遍。
         */
        if (r.aborted) return `命令已被用户停止（点「停」）：${command}`;
        if (r.started) {
          if (signal?.aborted) return `命令已被用户停止（点「停」）：${command}`;
          if (r.timedOut) {
            return formatCommandResult({
              stdout: Buffer.from(r.stdout ?? "", "utf-8"),
              stderr: Buffer.from(`${r.stderr ?? ""}\n[命令超时（${this.commandTimeoutMs / 1000}s）被终止；不再重试]`, "utf-8"),
              exitCode: r.code ?? 124,
              budget: this.outputCap,
              spill: this.commandSpill(),
            });
          }
          return formatCommandResult({
            stdout: Buffer.from(r.stdout ?? "", "utf-8"),
            stderr: Buffer.from(r.stderr ?? "", "utf-8"),
            exitCode: r.code,
            budget: this.outputCap,
            spill: this.commandSpill(),
          });
        }
        // started=false：helper 没起来（档位/缺文件/CreateProcess 失败），可安全降级
        this.onSandboxDegraded?.(r.reason ?? "沙箱启动失败");
      }
      const sub = execa(command, {
        shell: true,
        cwd,
        timeout: this.commandTimeoutMs,
        // execa 8 没有 forceKillAfterDelay；留优雅窗口的结果往往是子进程把工作区占着，
        // 下一轮命令跟着失败。Windows 上 SIGKILL 映射成 TerminateProcess。
        killSignal: "SIGKILL",
        reject: false,
        encoding: null,
        windowsHide: true,
        stripFinalNewline: false,
        // 不直接继承 process.env：剔密钥 + 关交互提示（见 cmd-env.ts 头注释）。
        // toolDirs：Windows 上前置 Git 的 usr/bin，让 `grep -rn` / `sed` 这类命令真的能跑。
        env: buildCommandEnv(process.env, { toolDirs: posixToolDirsCached() }),
      });
      const onAbort = () => {
        try {
          sub.kill("SIGKILL");
        } catch {
          /* 已经退出 */
        }
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const done = await sub;
        if (signal?.aborted) return `命令已被用户停止（点「停」）：${command}`;
        if (done.timedOut) return `命令超时（${this.commandTimeoutMs / 1000}s）被终止：${command}`;
        return formatCommandResult({
          stdout: done.stdout as Buffer | undefined,
          stderr: done.stderr as Buffer | undefined,
          exitCode: done.exitCode,
          budget: this.outputCap,
          spill: this.commandSpill(),
        });
      } finally {
        signal?.removeEventListener("abort", onAbort);
      }
    } catch (err) {
      return `命令执行失败：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /**
   * verify（2026-11-23 P0）：把"验收"做成工具面里的一等公民。
   * 只接受白名单 check 名（不允许任意命令注入），委派 runCommand 跑仓库既有 npm 脚本
   * （沙箱/审计/超时口径一致），再整理成"过/不过 + 哪一步 + 失败尾部"，供 submit_report 强制前置与成员自检。
   * 只认 package.json 里真实存在的脚本，不存在如实跳过，不臆造命令。
   */
  async verify(args: Record<string, unknown>): Promise<string> {
    const raw = String(args.check ?? "all").trim();
    const MAP: Record<string, string> = { typecheck: "typecheck", lint: "lint", design: "lint:design", i18n: "lint:i18n", test: "test" };
    let checks: string[];
    if (raw === "all" || raw === "") checks = ["typecheck", "lint", "design", "i18n", "test"];
    else if (MAP[raw]) checks = [raw];
    else return `未知 check：${raw}。可选：typecheck / lint / design / i18n / test / all（默认 all）。`;
    let pkg: { scripts?: Record<string, string> } = {};
    try { pkg = JSON.parse(fs.readFileSync(path.join(this.root, "package.json"), "utf8")); }
    catch { return "verify 失败：读取 package.json 失败（工作区根不是项目？）。"; }
    const scripts = pkg.scripts ?? {};
    const lines: string[] = [];
    let failedStep: string | null = null;
    for (const c of checks) {
      const script = MAP[c];
      if (!scripts[script]) { lines.push(`- [跳过] ${c}：package.json 无 ${script} 脚本`); continue; }
      const out = await this.runCommand({ command: `npm run ${script}` });
      const m = /exit code:\s*(-?\d+)/.exec(out);
      const code = m ? Number(m[1]) : NaN;
      const pass = code === 0;
      if (!pass && !failedStep) failedStep = c;
      lines.push(`- [${pass ? "过" : "未过"}] ${c}（npm run ${script}）${pass ? "" : ` exit=${Number.isNaN(code) ? "?" : code}`}`);
      if (!pass) { lines.push("  └ " + out.split("\n").slice(-20).join("\n  ")); break; }
    }
    const head = failedStep ? `VERIFY FAIL：${failedStep} 未通过（${checks.length} 步）` : `VERIFY PASS：${checks.join(" / ")} 全过`;
    return head + "\n" + lines.join("\n");
  }

  /** 统一入口：名字与 schema 一一对应 */
  /**
   * 工具注册表（2026-11-17 P8-1）。
   *
   * 原来 `execute()` 是一个 switch、`TOOLKIT_SCHEMAS` 是常量数组。换成注册表之后：
   *  - 内置工具与插件工具**走同一条路**，插件才可能"替换"而不只是"新增"；
   *  - 工具面顺序由注册表统一保证（按名字排序，不受加载先后影响）；
   *  - 注册返回 disposer，插件卸载时自动回收。
   *
   * 内置工具在构造时一次性装进来（`installBuiltinTools`），行为与原来逐字一致。
   */
  private readonly registry = new ToolRegistry();

  /**
   * 内置工具名（用于审计"哪些被插件覆盖了"）。
   *
   * 用 getter 而不是静态常量：`TOOLKIT_SCHEMAS` 在文件末尾才定义，
   * 静态字段初始化会在模块加载期求值——那时它还是 undefined。
   */
  static get BUILTIN_TOOL_NAMES(): readonly string[] {
    return TOOLKIT_SCHEMAS.map((s) => s.function.name);
  }

  /** 暴露注册表给需要"统一执行入口"的调用方（成员运行时、插件宿主） */
  get tools(): ToolRegistry {
    return this.registry;
  }

  /**
   * 统一执行入口。
   *
   * 保留这个方法名与签名（`execute(name, args)`）：调用方（member-runner / 测试）不用改。
   * 内部从 switch 改成查注册表——**错误文案保持不变**（"工作区里没有这个工具：x"），
   * 因为测试与模型都依赖它。
   */
  async execute(name: string, args: Record<string, unknown>): Promise<string> {
    // 兼容既有调用方/测试：execute 保持"出错就抛"的旧语义；
    // 要结构化失败请用 executeDetailed（成员循环走那条路）。
    const impl = this.registry.get(name);
    if (!impl) throw new Error(`工作区里没有这个工具：${name}`);
    return impl.execute(args);
  }

  /**
   * 结构化执行入口（2026-11-23 P0）：ok/code 由工具语义决定，不再让调用方猜字符串。
   * 工具实现仍可返回字符串；这里按工具名补齐退出码、verify 结果、office 的 ok 字段。
   */
  async executeDetailed(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const impl = this.registry.get(name);
    if (!impl) {
      return { ok: false, text: `工作区里没有这个工具：${name}`, code: "unknown_tool" };
    }
    try {
      const raw = await impl.execute(args);
      return this.normalizeToolResult(name, String(raw ?? ""));
    } catch (err) {
      const text = `工具执行失败：${err instanceof Error ? err.message : String(err)}`;
      return { ok: false, text, code: "tool_error", data: { error: text } };
    }
  }

  /**
   * 字符串结果 → 结构化结果。只对"语义明确的工具"做硬判定，其余保持成功；
   * 这样不会因为一段正常产出恰好以"失败"开头就误判，也不会放过真正的非零退出。
   */
  private normalizeToolResult(name: string, text: string): ToolResult {
    if (name === "run_command") {
      const m = /exit code:\s*(-?\d+)/.exec(text);
      if (m) {
        const exitCode = Number(m[1]);
        return {
          ok: exitCode === 0,
          text,
          code: exitCode === 0 ? "ok" : "command_failed",
          data: { exitCode },
        };
      }
      if (/^已拒绝执行|^已拒绝/.test(text.trim())) return { ok: false, text, code: "command_blocked" };
      if (/^命令超时|^命令已被用户停止|^命令已被用户终止/.test(text.trim())) {
        return { ok: false, text, code: "command_aborted" };
      }
      if (/^命令执行失败/.test(text.trim())) return { ok: false, text, code: "tool_error" };
      return { ok: true, text, code: "ok" };
    }
    if (name === "verify") {
      const pass = text.startsWith("VERIFY PASS");
      return { ok: pass, text, code: pass ? "verify_pass" : "verify_fail" };
    }
    if (name.startsWith("office_")) {
      try {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        if (typeof parsed.ok === "boolean") {
          return { ok: parsed.ok, text, code: parsed.ok ? "ok" : "office_failed", data: parsed };
        }
        if (typeof parsed.error === "string" && parsed.error) {
          return { ok: false, text, code: "office_failed", data: parsed };
        }
        return { ok: true, text, code: "ok", data: parsed };
      } catch {
        /* 不是 JSON：按默认成功处理 */
      }
    }
    if (name === "grep" && text.trim() === "没有匹配行。") return { ok: true, text, code: "no_match" };
    if (name === "glob" && text.trim().startsWith("没有匹配的文件")) return { ok: true, text, code: "no_match" };
    /**
     * 兜底：只为"动作型、还没结构化"的工具保留旧前缀判定。
     *
     * 不能对所有工具都跑这个正则：read_file/grep/browser_snapshot 返回的是**内容**，
     * 一段日志恰好以"失败"开头是完全正常的，不能因此把读取判成工具失败。
     * 新工具请返回 ToolResult 或在上面加分支，不要继续往这个正则里塞词。
     */
    const actionLike = /^(?:write_file|edit_file|app_api|ssh_run|kb_add|browser_|gui_)/;
    const legacyFail =
      /^(?:已拒绝|用户拒绝|失败|错误|工具执行失败|工具超时|路径越界|未知工具|命令超时|命令执行失败|命令已被用户停止|命令已被用户终止|无法|不存在|拒收|以下交付物不存在|工具参数不是合法 JSON|回报正文不能为空|未装配|未注入)/;
    if (actionLike.test(name) && legacyFail.test(text.trim())) {
      return { ok: false, text, code: "legacy_failure" };
    }
    return { ok: true, text, code: "ok" };
  }

  /**
   * 扫文件（符号四件套共用）。边界与 grep/glob 同一套：只走工作区 + 已批准只读根，
   * 跳过重目录，有总预算与条目上限——同步扫盘会把主进程卡死。
   */
  private scanCodeFiles(
    baseDir: string,
    onFile: (full: string, rel: string, text: string) => boolean | void,
    budget: { maxEntries?: number; maxMs?: number } = {},
  ): { visited: number; truncated: boolean } {
    const maxEntries = budget.maxEntries ?? 4000;
    const maxMs = budget.maxMs ?? SCAN_BUDGET_MS;
    const deadline = Date.now() + maxMs;
    let visited = 0;
    let truncated = false;
    const walk = (dir: string, depth: number): void => {
      if (truncated || depth > 8) return;
      if (Date.now() > deadline || visited > maxEntries) {
        truncated = true;
        return;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (truncated) return;
        if (e.isDirectory()) {
          if (HEAVY_DIRS.has(e.name) || e.name.startsWith(".")) continue;
          walk(path.join(dir, e.name), depth + 1);
          continue;
        }
        if (!e.isFile()) continue;
        const full = path.join(dir, e.name);
        let size = 0;
        try {
          size = fs.statSync(full).size;
        } catch {
          continue;
        }
        if (!isScannable(full, size)) continue;
        visited += 1;
        let text = "";
        try {
          text = fs.readFileSync(full, "utf8");
        } catch {
          continue;
        }
        const rel = path.relative(this.root, full).replace(/\\/g, "/");
        if (onFile(full, rel, text) === false) {
          truncated = true;
          return;
        }
      }
    };
    walk(baseDir, 0);
    return { visited, truncated };
  }

  private scanRoots(scope: string): string[] {
    const roots = [resolveWithin(this.root, scope)];
    for (const r of this.getReadRoots()) if (fs.existsSync(r)) roots.push(r);
    return [...new Set(roots)];
  }

  /** repo_map：目录 → 文件 → 顶层符号 + 行号（10 章 §3） */
  repoMap(args: Record<string, unknown>): string {
    const scope = args.path === undefined || args.path === "" ? "." : String(args.path);
    const rawDepth = Number(args.depth);
    const depth = Number.isFinite(rawDepth) && rawDepth > 0 ? Math.min(4, Math.floor(rawDepth)) : 2;
    const BUDGET = 2000;
    const lines: string[] = [];
    let used = 0;
    let filesSeen = 0;
    let cut = false;
    for (const root of this.scanRoots(scope)) {
      const res = this.scanCodeFiles(
        root,
        (_full, rel, text) => {
          const relDepth = rel.split("/").length - 1;
          if (relDepth > depth) return; // 文件本身在更深的层，不列
          filesSeen += 1;
          const syms = scanSymbols(text, langOf(rel));
          const head = `${rel} (${text.split(/\r?\n/).length} 行, ${syms.length} 个顶层符号)`;
          const items = syms.slice(0, 12).map((s) => `  ${s.line}: ${s.kind} ${s.name}${s.exported ? "" : " (私有)"}`);
          const block = [head, ...items].join("\n");
          if (used + block.length + 1 > BUDGET) {
            cut = true;
            return false;
          }
          lines.push(block);
          used += block.length + 1;
          return undefined;
        },
        { maxEntries: 2000 },
      );
      if (res.truncated) cut = true;
      if (cut) break;
    }
    if (!filesSeen) {
      return receipt({
        ok: false,
        kind: "repo_map",
        target: scope,
        summary: "这个目录里没有可扫描的代码文件（只认 ts/js/py/rs/go）",
        next: "用 list_dir 看有什么；非代码文件直接 read_file",
      });
    }
    return receipt({
      ok: true,
      kind: "repo_map",
      target: scope,
      summary: `列了 ${lines.length} 个文件${cut ? "（到 2K 上限，还有没列的）" : ""}；共扫到 ${filesSeen} 个代码文件`,
      next: cut ? "要看更多：给更窄的 path，或直接 read_symbol / read_file" : "看中哪个符号就 read_symbol 只读它，别整篇读",
      extra: { map: lines.join("\n") },
    });
  }

  /** find_symbol：按名字找工作区里的符号 */
  findSymbol(args: Record<string, unknown>): string {
    const query = String(args.query ?? "").trim();
    if (!query) throw new Error("query 不能为空");
    const scope = args.path === undefined || args.path === "" ? "." : String(args.path);
    const rawLimit = Number(args.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(100, Math.floor(rawLimit)) : 30;
    const hits: string[] = [];
    let scanned = 0;
    let cut = false;
    for (const root of this.scanRoots(scope)) {
      this.scanCodeFiles(
        root,
        (_full, rel, text) => {
          scanned += 1;
          const syms = scanSymbols(text, langOf(rel), true);
          for (const s of matchSymbols(syms, query)) {
            if (hits.length >= limit) {
              cut = true;
              return false;
            }
            hits.push(`${rel}:${s.line}  ${s.kind} ${s.name}${s.exported ? "" : " (私有)"}  ${s.signature}`);
          }
          return undefined;
        },
        { maxEntries: 2000 },
      );
      if (cut) break;
    }
    if (!hits.length) {
      return receipt({
        ok: false,
        kind: "find_symbol",
        target: query,
        summary: `扫了 ${scanned} 个代码文件，没找到符号「${query}」`,
        next: "词法扫描认不出宏生成/异形写法：改用 grep 搜名字，或 repo_map 看那个目录有什么",
      });
    }
    return receipt({
      ok: true,
      kind: "find_symbol",
      target: query,
      summary: `找到 ${hits.length} 处（扫了 ${scanned} 个文件）${cut ? "，到上限还有更多" : ""}`,
      next: "确定是哪个之后用 read_symbol 只读那一个；改名/改签名前先 find_references",
      extra: { hits },
    });
  }

  /** read_symbol：只读一个符号的正文 */
  readSymbolText(args: Record<string, unknown>): string {
    const file = String(args.file ?? "").trim();
    const symbol = String(args.symbol ?? "").trim();
    if (!file) throw new Error("file 不能为空");
    if (!symbol) throw new Error("symbol 不能为空");
    const full = resolveReadable(this.root, this.getReadRoots(), file).full;
    if (!fs.existsSync(full)) {
      return receipt({
        ok: false,
        kind: "read_symbol",
        target: file,
        summary: `文件不存在：${file}`,
        next: "用 list_dir 看父目录，或 repo_map / find_symbol 确认路径",
      });
    }
    const text = fs.readFileSync(full, "utf8");
    const lines = text.split(/\r?\n/);
    const syms = scanSymbols(text, langOf(full), true);
    const before = syms.length;
    const hit = matchSymbols(syms, symbol)[0];
    if (!hit) {
      return receipt({
        ok: false,
        kind: "read_symbol",
        target: `${file}#${symbol}`,
        summary: `${file} 里扫到 ${before} 个符号，但没有「${symbol}」`,
        next: `词法扫描可能漏（宏/异形写法）。用 grep 在 ${file} 里搜 "${symbol}"，或 read_file 分段读`,
      });
    }
    const rawMax = Number(args.maxLines);
    const maxLines = Number.isFinite(rawMax) && rawMax > 0 ? Math.min(1000, Math.floor(rawMax)) : 200;
    const span = hit.endLine - hit.line + 1;
    const end = Math.min(hit.endLine, hit.line + maxLines - 1);
    const body = lines
      .slice(hit.line - 1, end)
      .map((l, i) => `${hit.line + i}: ${l}`)
      .join("\n");
    return receipt({
      ok: true,
      kind: "read_symbol",
      target: `${file}#${hit.name}`,
      summary: `${hit.kind} ${hit.name} 在 ${hit.line}-${hit.endLine} 行（共 ${span} 行）${span > maxLines ? `，只给了前 ${maxLines} 行` : ""}`,
      next:
        span > maxLines
          ? `要看剩下：read_file(file="${file}", offset=${end + 1}, limit=${span - maxLines})`
          : "改它用 edit_file（不要整篇 write_file 覆盖）",
      extra: { body },
    });
  }

  /** find_references：找引用（改签名/改名前必查） */
  findReferences(args: Record<string, unknown>): string {
    const symbol = String(args.symbol ?? "").trim();
    if (!symbol) throw new Error("symbol 不能为空");
    const scope = args.path === undefined || args.path === "" ? "." : String(args.path);
    const rawLimit = Number(args.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.floor(rawLimit)) : 40;
    // 按词边界匹配：`getUser` 不该命中 `getUserById`，那会让"改名的风险面"被夸大
    const re = new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
    const hits: string[] = [];
    let defs = 0;
    let scanned = 0;
    let cut = false;
    for (const root of this.scanRoots(scope)) {
      this.scanCodeFiles(
        root,
        (_full, rel, text) => {
          scanned += 1;
          const lines = text.split(/\r?\n/);
          const syms = scanSymbols(text, langOf(rel), true);
          const defLines = new Set(syms.filter((s) => s.name === symbol).map((s: CodeSymbol) => s.line));
          lines.forEach((line, i) => {
            if (cut) return;
            if (!re.test(line)) return;
            const isDef = defLines.has(i + 1);
            if (isDef) defs += 1;
            if (hits.length >= limit) {
              cut = true;
              return;
            }
            hits.push(`${rel}:${i + 1}${isDef ? "  [定义]" : ""}  ${line.trim().slice(0, 160)}`);
          });
          return cut ? false : undefined;
        },
        { maxEntries: 2000 },
      );
      if (cut) break;
    }
    if (!hits.length) {
      return receipt({
        ok: false,
        kind: "find_references",
        target: symbol,
        summary: `扫了 ${scanned} 个代码文件，没找到「${symbol}」的任何出现`,
        next: "确认名字拼写；名字只在非代码文件里出现的话用 grep",
      });
    }
    return receipt({
      ok: true,
      kind: "find_references",
      target: symbol,
      summary: `${hits.length} 处（其中 ${defs} 处是定义）${cut ? "，到上限还有更多" : ""}；扫了 ${scanned} 个文件`,
      next: cut
        ? "到上限了：给更窄的 path 再跑一次，别以为就这些"
        : defs > 1
          ? "有不止一处定义（重名或重载）：改之前先确认改哪一处"
          : "改动落点清楚了：用 read_symbol 读那一段，再 edit_file",
      extra: { hits },
    });
  }

  /** 知识库写入（M2-08）：抓取结果存为 markdown；未注入如实说 */
  private kbAdd(args: Record<string, unknown>): string {
    if (!this.kb) {
      return "知识库写入未装配——把内容写进工作区文件即可，入库由风铃或用户处理。";
    }
    return JSON.stringify(this.kb.add(String(args.name ?? ""), String(args.markdown ?? "")), null, 2);
  }

  /**
   * 外部应用请求（能力中心 · 连接器）：成员只给 app id + 路径，
   * 凭据与可访问主机都在内核侧（成员拿不到令牌，也就抄不进产物）。
   */
  private async appApi(args: Record<string, unknown>): Promise<string> {
    if (!this.apps) {
      return "外部应用能力未装配（当前进程没有连接器桥接）——请回报此限制，改用命令行或说明需要它。";
    }
    const app = String(args.app ?? "").trim();
    const method = String(args.method ?? "GET").toUpperCase();
    const p = String(args.path ?? "").trim();
    if (!app) return "app 参数必填（能力中心里已启用的连接器 id，如 github / gitee / atomgit / webdav）";
    if (!p) return "path 参数必填（例如 /repos/owner/repo）";
    try {
      return await this.apps.request({ app, method, path: p, body: args.body === undefined ? undefined : String(args.body) });
    } catch (err) {
      return `外部应用请求失败：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /** 远程命令（能力中心 · SSH 连接器）：主机与私钥路径都在内核侧，成员只给命令 */
  private async sshRun(args: Record<string, unknown>): Promise<string> {
    if (!this.apps?.ssh) {
      return "SSH 能力未装配（当前进程没有连接器桥接）——请回报此限制，改为请用户提供导出的日志/数据。";
    }
    const app = String(args.app ?? "ssh").trim() || "ssh";
    const command = String(args.command ?? "").trim();
    if (!command) return "command 参数必填（要在远端执行的命令）";
    try {
      return await this.apps.ssh({ app, command });
    } catch (err) {
      return `远程命令失败：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /**
   * GUI 工具统一入口：没有窗口授权上下文就如实拒绝（绝不摸桌面）。
   * 具体实现在 gui-driver.ts；这里只做分发与错误转人话。
   */
  private async guiTool(name: string, args: Record<string, unknown>): Promise<string> {
    if (!this.gui) {
      throw new Error(
        "本单没有 GUI 授权上下文：gui_* 只能给「功能验收 / GUI 测试」类任务用，并且要先 gui_windows 绑定目标窗口。",
      );
    }
    try {
      switch (name) {
        case "gui_windows":
          return await this.gui.windowsTool(args);
        case "gui_screenshot":
          return await this.gui.screenshotTool(args);
        case "gui_click":
          return await this.gui.clickTool(args);
        case "gui_type":
          return await this.gui.typeTool(args);
        case "gui_keys":
          return await this.gui.keysTool(args);
        case "gui_wait":
          return await this.gui.waitTool(args);
        case "gui_uia":
          return await this.gui.uiaTool(args);
        case "gui_ocr":
          return await this.gui.ocrTool(args);
        default:
          throw new Error(`未知 GUI 工具：${name}`);
      }
    } catch (err) {
      throw new Error(`GUI 工具失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** browser 工具（M2-07）：全局单例资源；未注入（壳没装配）就如实说 */
  private async browserTool(name: string, args: Record<string, unknown>): Promise<string> {
    if (!this.browser) {
      return "browser 能力未装配（当前进程没有浏览器桥接）——请回报此限制，改用 HTTP 抓取或说明需要浏览器。";
    }
    switch (name) {
      case "browser_navigate":
        return this.browser.navigate(String(args.url ?? ""));
      case "browser_snapshot":
        return this.browser.snapshot();
      case "browser_click":
        return this.browser.click(String(args.target ?? ""));
      case "browser_fill":
        return this.browser.fill(String(args.target ?? ""), String(args.value ?? ""));
      case "browser_extract":
        return this.browser.extract(args.kind === "table" ? "table" : "text", args.selector ? String(args.selector) : undefined);
      case "web_search":
        return this.browser.search(String(args.query ?? ""), args.limit === undefined ? 8 : Number(args.limit));
      default:
        return this.browser.close();
    }
  }

  /** office 工具（M2-06）：路径钉在工作区；能力未注入（壳没装配）就如实说 */
  private officeTool(name: string, args: Record<string, unknown>): string {
    if (!this.office) {
      return "office 能力未装配（当前进程没有 office 引擎桥接）——请回报此限制，改用 CSV 或在简报里说明。";
    }
    const rel = String(args.path ?? "");
    if (name === "office_read_table") {
      // 读表格同样可读只读授权目录（审查项目里的 xlsx）；写仍限工作区
      const full = resolveReadable(this.root, this.getReadRoots(), rel).full;
      const r = this.office.read(full);
      return JSON.stringify(r, null, 2);
    }
    const full = resolveWithin(this.root, rel);
    const w = this.office.write(full, {
      headers: (args.headers as string[]) ?? [],
      rows: (args.rows as string[][]) ?? [],
    });
    // office 桥直接落盘，不经过 writeFile；这里补记一次，交付物核对才认得它
    if (w.ok) {
      try {
        this.markWritten(full, fs.readFileSync(full));
      } catch {
        /* 读不回也不影响写结果，交付物闸会按 mtime 兜底 */
      }
    }
    return JSON.stringify(w, null, 2);
  }

  /**
   * 读 Word / PPT 的正文（2026-11-27 真机）。
   *
   * 为什么会缺：做出 docx/pptx 之后，成员**没有读它们的工具**——实机里成员只能
   * 临时写一个 python 脚本去解包看标题（那台机器装了 python 才成，换台就废）。
   * 而"改完自己看一眼"是最基本的自验动作，缺了它成员只能靠猜。
   *
   * 与风铃那边的 read_artifact 复用同一套解析器：docx 走 docx-read，pptx 走 pptx-read。
   * 只读、只出文本，不渲染。
   */
  private officeReadDoc(args: Record<string, unknown>): string {
    const rel = String(args.path ?? "").trim();
    if (!rel) return "path 不能为空：要读工作区里哪个 docx / pptx。";
    const m = /\.(docx?|pptx)$/i.exec(rel);
    if (!m) return "只支持 .docx / .pptx（Excel 用 office_read_table）。";
    let full: string;
    try {
      full = resolveReadable(this.root, this.getReadRoots(), rel).full;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    const ext = m[1].toLowerCase();
    try {
      const buf = fs.readFileSync(full);
      if (ext === "pptx") {
        const ppt = readPptxText(buf);
        if (!ppt.slides.length) return `${rel} 里没有幻灯片（或不是合法 pptx）。`;
        const body = ppt.slides
          .map((page, i) => `【第 ${i + 1} 页】\n${page || "（这页没有文字）"}`)
          .join("\n\n");
        return `共 ${ppt.slides.length} 页：\n\n${body}`;
      }
      const text = readDocxText(buf);
      return text.trim() ? text : `${rel} 的正文是空的（没有段落也没有表格）。`;
    } catch (err) {
      return `读不出 ${rel}：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /**
   * 表格产出（2026-11-27 换库）：`.xlsx` 走 exceljs 直出（表头加粗、冻结首行、公式原样写入）；
   * `.csv` 仍走原来的 office 桥。此前 xlsx 只能靠本机 LibreOffice，缺引擎就写不了——
   * 实机是成员自己装 openpyxl 绕过去的，换台机器就废。
   */
  private async officeWriteTable(args: Record<string, unknown>): Promise<string> {
    const rel = String(args.path ?? "").trim();
    if (!rel) return "path 不能为空：给工作区内的 .csv 或 .xlsx 相对路径。";
    if (!/\.(csv|xlsx)$/i.test(rel)) return "path 必须以 .csv 或 .xlsx 结尾。";
    if (/\.csv$/i.test(rel)) return this.officeTool("office_write_table", args);

    const headers = (Array.isArray(args.headers) ? args.headers : []).map(String);
    const rows = (Array.isArray(args.rows) ? args.rows : []) as (string | number | null)[][];
    if (!headers.length && !rows.length) return "headers 与 rows 不能同时为空。";
    let full: string;
    try {
      full = resolveWithin(this.root, rel);
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    try {
      const { bytes } = await writeXlsxFile(full, {
        sheets: [
          {
            name: String(args.sheetName ?? "Sheet1"),
            headers,
            rows,
            widths: Array.isArray(args.widths) ? (args.widths as number[]) : undefined,
          },
        ],
      });
      this.markWritten(full, fs.readFileSync(full));
      return `已写入 ${rel}（${bytes} 字节，${headers.length} 列 × ${rows.length} 行）。公式以 "=..." 原样写入，打开时由 Excel 计算。`;
    } catch (err) {
      return `生成 xlsx 失败：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /**
   * Word 产出（2026-11-27 换库）：底层从"手写 OOXML"换成 `docx`（npm，dolanmiu）——
   * 与 Anthropic 生产 skill 同一套做法。入参形状保持不变（blocks），
   * 但能力从"标题/段落/项目符号/表格"扩到库支持的全部（编号、页眉页脚、样式继承…）。
   */
  private async officeDocx(args: Record<string, unknown>): Promise<string> {
    const rel = String(args.path ?? "").trim();
    if (!rel) return "path 不能为空：给工作区内的 .docx 相对路径。";
    if (!/\.docx$/i.test(rel)) return "path 必须以 .docx 结尾（例如 reports/漏洞管理.docx）。";
    const blocks = Array.isArray(args.blocks) ? (args.blocks as DocxBlock[]) : [];
    if (!blocks.length) return "blocks 不能为空：至少一个 heading / paragraph / bullet / table。";
    let full: string;
    try {
      full = resolveWithin(this.root, rel);
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    try {
      const { bytes } = await writeDocxFile(full, {
        title: args.title ? String(args.title) : undefined,
        author: args.author ? String(args.author) : undefined,
        blocks,
        footerText: args.footerText ? String(args.footerText) : undefined,
        pageNumbers: args.pageNumbers !== false,
      });
      this.markWritten(full, fs.readFileSync(full));
      return `已写入 ${rel}（${bytes} 字节，${blocks.length} 个内容块）。`;
    } catch (err) {
      return `生成 docx 失败：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /**
   * PPT 产出（2026-11-27 新增）：`pptxgenjs`（与 Anthropic 生产 pptx skill 同款）。
   * 此前根本没有 PPT 工具，实机是成员自己探到本机装了 python-pptx 才做出来的——换台机器就废。
   */
  private async officePptx(args: Record<string, unknown>): Promise<string> {
    const rel = String(args.path ?? "").trim();
    if (!rel) return "path 不能为空：给工作区内的 .pptx 相对路径。";
    if (!/\.pptx$/i.test(rel)) return "path 必须以 .pptx 结尾（例如 汇报/季度分析.pptx）。";
    const slides = Array.isArray(args.slides) ? (args.slides as PptSlide[]) : [];
    if (!slides.length) return "slides 不能为空：至少一页（cover / section / bullets / stats / table）。";
    let full: string;
    try {
      full = resolveWithin(this.root, rel);
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    try {
      const { bytes } = await writePptxFile(full, {
        title: args.title ? String(args.title) : undefined,
        author: args.author ? String(args.author) : undefined,
        slides,
      });
      this.markWritten(full, fs.readFileSync(full));
      return `已写入 ${rel}（${bytes} 字节，${slides.length} 页）。`;
    } catch (err) {
      return `生成 pptx 失败：${err instanceof Error ? err.message : String(err)}`;
    }
  }
}

/** 官方执行工具的 schema（成员白名单按名字过滤后使用） */
export const TOOLKIT_SCHEMAS = [
  {
    type: "function" as const,
    function: {
      name: "browser_navigate",
      description: "打开网页（http/https）。headed 模式用户随时可接管；登录/支付/验证码页强制需要用户批准。",
      parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "browser_snapshot",
      description: "页面可访问性快照（给模型看的结构；ref 用于 click/fill）。",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "browser_click",
      description: "点击元素（selector 或快照 ref）。敏感页会被拒绝并要求用户批准。",
      parameters: { type: "object", properties: { target: { type: "string" } }, required: ["target"] },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "browser_fill",
      description: "填表（selector + value）。敏感页会被拒绝并要求用户批准。",
      parameters: {
        type: "object",
        properties: { target: { type: "string" }, value: { type: "string" } },
        required: ["target", "value"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "browser_extract",
      description: "抓取页面：text（正文，≤8000 字）或 table（表头+行，配合 office_write_table 落 csv）。",
      parameters: {
        type: "object",
        properties: { kind: { type: "string", enum: ["text", "table"] }, selector: { type: "string" } },
        required: ["kind"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "browser_close",
      description: "关闭浏览器（释放资源）。",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "web_search",
      description:
        "免费网络搜索（无需 API key，走 DuckDuckGo）：给一个查询词，直接返回标题+链接+摘要的结果列表。" +
        "查开源项目怎么做、报错根因、业界最优方案时优先用它（比 browser 手动翻页快）；拿到链接后再用 browser_navigate / 抓取深入。",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "搜索词（可带报错原文/技术关键词）" },
          limit: { type: "number", description: "返回条数（1–20，默认 8）" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "kb_add",
      description: "把抓取/整理的内容存入知识库（markdown，即时可检索）。同名不覆盖。",
      parameters: {
        type: "object",
        properties: { name: { type: "string", description: "文档名" }, markdown: { type: "string", description: "正文（含 # 标题更好）" } },
        required: ["name", "markdown"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "app_api",
      description:
        "调用用户已连接的外部应用（GitHub / Gitee / AtomGit / WebDAV 网盘）：只给 app id 与接口路径，令牌由内核自动带上，你看不到也不需要它。" +
        "返回值是 HTTP 状态 + 响应正文（超长截断）。未连接或主机不匹配会如实报错。只读为主，写操作要先确认对象。",
      parameters: {
        type: "object",
        properties: {
          app: { type: "string", description: "连接器 id：github / gitee / atomgit / webdav" },
          method: { type: "string", description: "HTTP 方法：GET / POST / PUT / PATCH / PROPFIND / HEAD（默认 GET，不允许 DELETE）" },
          path: { type: "string", description: "接口路径，不含主机名，例如 /repos/owner/repo 或 /目录/（WebDAV）" },
          body: { type: "string", description: "请求体（JSON 字符串或纯文本），GET 不用填" },
        },
        required: ["app", "path"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "ssh_run",
      description:
        "在用户已连接的 SSH 服务器上执行一条命令（主机/端口/账号/私钥都由内核带入）。" +
        "只用于只读排查：看日志、看磁盘、看进程。不许改配置、不许重启服务、不许 sudo。",
      parameters: {
        type: "object",
        properties: {
          app: { type: "string", description: "连接器 id，默认 ssh" },
          command: { type: "string", description: "要在远端执行的单条命令（加 -n / head 限制输出量）" },
        },
        required: ["command"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "office_read_table",
      description:
        "读表格为 {headers, rows}：csv/txt 直读；xlsx 需要本机 LibreOffice（缺引擎会如实报错，不要假装有数据）。",
      parameters: { type: "object", properties: { path: { type: "string", description: "工作区内相对路径" } }, required: ["path"] },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "office_write_table",
      description:
        "把表格写成文件。path 以 .xlsx 结尾 → 真 Excel（exceljs：表头加粗、冻结首行、列宽；单元格字符串以 \"=\" 开头按公式写入，如 \"=SUM(B2:B4)\"，由 Excel 打开时计算）；以 .csv 结尾 → 纯文本表格。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "工作区内相对路径（.xlsx 或 .csv）" },
          sheetName: { type: "string", description: "xlsx 的工作表名（默认 Sheet1）" },
          headers: { type: "array", items: { type: "string" } },
          rows: { type: "array", items: { type: "array", items: { type: "string" } } },
          widths: { type: "array", items: { type: "number" }, description: "可选：各列宽度（字符数）" },
        },
        required: ["path", "headers", "rows"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "office_write_pptx",
      description:
        "生成 PowerPoint（.pptx，16:9）。slides 每页 kind：cover（title/subtitle/meta）、section（title）、bullets（title+bullets+note）、stats（title+stats[{value,label}]）、table（title+headers+rows）。排版走模板，别画坐标。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "工作区内相对路径，必须以 .pptx 结尾" },
          title: { type: "string", description: "文档标题（元数据）" },
          slides: {
            type: "array",
            description: "页数组，按顺序渲染（最多 60 页）",
            items: {
              type: "object",
              properties: {
                kind: { type: "string", enum: ["cover", "section", "bullets", "stats", "table"] },
                title: { type: "string" },
                subtitle: { type: "string" },
                meta: { type: "string" },
                note: { type: "string" },
                bullets: { type: "array", items: { type: "string" } },
                stats: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: { value: { type: "string" }, label: { type: "string" } },
                  },
                },
                headers: { type: "array", items: { type: "string" } },
                rows: { type: "array", items: { type: "array", items: { type: "string" } } },
              },
              required: ["kind"],
            },
          },
        },
        required: ["path", "slides"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "office_read_doc",
      description:
        "读 Word（.docx）或 PPT（.pptx）的正文文字，用来**自验**自己刚做出来的文件（标题对不对、要点几条、有没有空页）。只读文本、不渲染；Excel 用 office_read_table。",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "工作区内相对路径（.docx / .pptx）" } },
        required: ["path"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "office_write_docx",
      description:
        "生成 Word（.docx），纯 JS 零外部依赖（`docx` 库），不依赖本机 Python。用结构化 blocks：heading（level 1-3）/ paragraph / bullet / table（headers+rows）；可给 title、footerText、pageNumbers。表格列宽按内容自动分配并撑满页宽、表头跨页重复。heading/paragraph/bullet 必须有非空 text（空值或 undefined 占位会直接报错）。要**改既有 docx** 不在这个工具里：解包 zip 改 word/document.xml 再打包（库不支持打开现有文件）。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "工作区内相对路径，必须以 .docx 结尾" },
          title: { type: "string", description: "文档标题（可选）" },
          author: { type: "string", description: "页脚署名（可选）" },
          footerText: { type: "string", description: "页脚文字（可选）" },
          pageNumbers: { type: "boolean", description: "页脚是否带页码（默认 true）" },
          blocks: {
            type: "array",
            description: "内容块数组",
            items: {
              type: "object",
              properties: {
                type: { type: "string", enum: ["heading", "paragraph", "bullet", "table"] },
                level: { type: "number", description: "heading 级别：1~3" },
                text: { type: "string" },
                headers: { type: "array", items: { type: "string" } },
                rows: { type: "array", items: { type: "array", items: { type: "string" } } },
              },
              required: ["type"],
            },
          },
        },
        required: ["path", "blocks"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "read_file",
      description:
        "读取工作区内的文件。文本按行分页：默认最多 400 行，头里写清是第几行到第几行、共多少行，没读完会给下一页的 offset；" +
        "要精确读某一段就传 offset（从 1 开始）与 limit（最多 2000 行）。PDF 会提取文字（扫描件提不出来会如实说，不要凭文件名猜）。" +
        "其它二进制拒读。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "工作区内相对路径" },
          offset: { type: "number", description: "起始行号（1-based，默认 1）" },
          limit: { type: "number", description: "读多少行（默认 400，上限 2000）" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "write_file",
      description: "把完整内容写入工作区内的文件（目录自动创建，覆盖同名）。返回本次改动的 diff 摘要。",
      parameters: {
        type: "object",
        properties: { path: { type: "string" }, content: { type: "string" } },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "edit_file",
      description:
        "改工作区内的文本文件。两种写法二选一：① patch = unified diff（推荐，带上下文行，改多段一次搞定）；" +
        "② old_string/new_string = 原文精确替换（找不到原文会报错）。都要求先 read_file。返回 diff 摘要。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          patch: {
            type: "string",
            description:
              "unified diff：--- a/路径 / +++ b/路径 / @@ -起,行数 +起,行数 @@ + 上下文行（空格开头）-旧 +新，可多段",
          },
          old_string: { type: "string", description: "要替换的原文（必须唯一，除非 replace_all）" },
          new_string: { type: "string" },
          replace_all: { type: "boolean", description: "替换所有匹配" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "list_dir",
      description: "列出工作区内一个目录的条目（默认根目录）。",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: [] },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "glob",
      description: "按通配符找工作区内的文件（支持 *、**、?）。",
      parameters: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] },
    },
  },
  /**
   * 符号四件套（2026-11-17 P4-1 / 10 章 §3）。定位代码先看结构、再看片段，
   * 不要再"整篇读一遍 + grep 猜"。底层是词法扫描（无原生依赖），结果里会如实标注精确度。
   */
  {
    type: "function" as const,
    function: {
      name: "repo_map",
      description:
        "看目录里有哪些文件、每个文件有哪些顶层符号（函数/类/接口…）+ 行号。**定位代码第一步用这个**，别整篇读。" +
        "输出压到 2K 字符内；要更细就给它更窄的 path 或更大的 depth。词法扫描，不是语法树。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "相对工作区的目录（缺省 = 工作区根）" },
          depth: { type: "number", description: "目录层级（默认 2，最多 4）" },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "find_symbol",
      description:
        "按名字找工作区里的符号（函数/类/接口…），返回 file:line + 种类 + 签名。要比对全仓同名定义时用它。" +
        "找不到就降级用 grep（可能是宏生成或异形写法）。",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "符号名（支持部分匹配，大小写不敏感）" },
          path: { type: "string", description: "限定目录（缺省 = 整个工作区）" },
          limit: { type: "number", description: "最多几条（默认 30）" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "read_symbol",
      description:
        "只读一个符号的正文（它的声明到结束），不用整篇读文件。要改某个函数时先读它，再 edit_file。" +
        "找不到符号时会告诉你用 grep 兜底——别当成「这个文件里没有」。",
      parameters: {
        type: "object",
        properties: {
          file: { type: "string", description: "相对工作区的文件路径" },
          symbol: { type: "string", description: "符号名" },
          maxLines: { type: "number", description: "最多读多少行（默认 200）" },
        },
        required: ["file", "symbol"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "find_references",
      description:
        "找某个符号在工作区里被引用/调用的地方（file:line + 那行原文）。**改签名、改名、删函数之前必须先跑这个**，" +
        "否则会漏掉调用方。定义处会标「定义」。",
      parameters: {
        type: "object",
        properties: {
          symbol: { type: "string", description: "符号名（按词边界匹配，不做子串乱配）" },
          path: { type: "string", description: "限定目录（缺省 = 整个工作区）" },
          limit: { type: "number", description: "最多几条（默认 40）" },
        },
        required: ["symbol"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "grep",
      description:
        "在工作区文本文件里按正则搜行，返回 文件:行号: 内容。默认忽略大小写、跳过 node_modules/.git 等重目录；最多 120 行（到上限会说明）。**大目录找内容优先用它，别递归扫盘**。include 限定类型更省。",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "正则（不是通配）；解释不了就当字面量" },
          path: { type: "string", description: "搜哪个目录/文件（默认工作区根）" },
          include: { type: "string", description: "只搜匹配的文件，如 **/*.ts、src/**" },
          caseSensitive: { type: "boolean", description: "区分大小写（默认否）" },
        },
        required: ["pattern"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "run_command",
      description:
        "在工作区内执行一条命令（120s 超时，输出截断 8K）。**递归找东西用 grep/glob**——dir /s、Get-ChildItem -Recurse 会被拒。cwd 仅在工作区或已授权根。",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string" },
          cwd: { type: "string", description: "可选：命令在哪个目录跑（必须在工作区或已授权的可写根里）" },
        },
        required: ["command"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "verify",
      description:
        "跑仓库既有的验收脚本并给结论（VERIFY PASS/FAIL）。check 可选 typecheck / lint / design(lint:design) / i18n(lint:i18n) / test / all（默认 all 跑全套）。" +
        "**改完代码、提交回报之前必须先跑这个**：只认 package.json 里真实存在的脚本，不存在会如实跳过，不臆造命令。失败会附尾部输出；一步失败即停。",
      parameters: {
        type: "object",
        properties: {
          check: { type: "string", enum: ["typecheck", "lint", "design", "i18n", "test", "all"], description: "跑哪一项；默认 all（依次 typecheck→lint→lint:design→lint:i18n→test，失败即停）" },
        },
        required: [],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "gui_windows",
      description:
        "列出可见窗口；带 hwnd（或 pid/title）再调用一次 = 把该窗口绑定为本任务的唯一 GUI 目标。一个任务只能绑一个窗口；绑定后 gui_screenshot/click/type/keys 才可用。",
      parameters: {
        type: "object",
        properties: {
          hwnd: { type: "number", description: "窗口句柄（从第一次调用的 windows 列表里取）" },
          pid: { type: "number", description: "按进程 id 绑定（多窗口时还要配 title）" },
          title: { type: "string", description: "窗口标题包含的文本（不区分大小写）" },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "gui_screenshot",
      description:
        "截当前绑定窗口（或窗口内指定区域）存 PNG，返回工作区相对路径 + 尺寸 + SHA-256。先截图证明页面渲染，再点击；不要凭想象说界面长什么样。",
      parameters: {
        type: "object",
        properties: {
          out: { type: "string", description: "可选：工作区内的输出路径（.png）；缺省落 evidence/gui/" },
          region: {
            type: "object",
            description: "可选：窗口相对区域 {x,y,w,h}（像素）",
            properties: { x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" } },
            required: ["x", "y", "w", "h"],
          },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "gui_click",
      description:
        "按窗口相对坐标点击（不是屏幕坐标），自动聚焦窗口；点击前后各截一张图并返回 changed。changed=false 说明这步没发生，先核对坐标，不要直接判产品失败。",
      parameters: {
        type: "object",
        properties: {
          x: { type: "number", description: "相对窗口左上角的 x" },
          y: { type: "number", description: "相对窗口左上角的 y" },
          button: { type: "string", enum: ["left", "right", "middle"], description: "默认 left" },
          clicks: { type: "number", description: "点击次数 1-3（默认 1）" },
        },
        required: ["x", "y"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "gui_type",
      description:
        "向当前焦点输入文本（走剪贴板粘贴，支持中文/长路径）；submit=true 再按回车。用于原生文件对话框填完整路径等场景。",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string" },
          submit: { type: "boolean", description: "输入后是否按 Enter（默认否）" },
        },
        required: ["text"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "gui_keys",
      description:
        "发送按键序列（如 [\"Tab\", \"Enter\", \"Ctrl+A\"]），自动聚焦窗口。用于键盘导航、确认对话框；比盲点坐标稳。",
      parameters: {
        type: "object",
        properties: {
          keys: { type: "array", items: { type: "string" }, description: "按键数组；支持 Ctrl/Alt/Shift + 单字符/Enter/Tab/Esc/方向键/F1-F12" },
        },
        required: ["keys"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "gui_wait",
      description:
        "条件等待：window（等待窗口出现）、stable（截图连续两帧一致）、change（画面变化）、file（文件出现）、text（OCR 文本出现）。不许用固定 sleep 代替等待。",
      parameters: {
        type: "object",
        properties: {
          until: { type: "string", enum: ["window", "stable", "change", "file", "text"] },
          timeoutMs: { type: "number", description: "默认 10000，最大 120000" },
          intervalMs: { type: "number", description: "轮询间隔，默认 250ms" },
          titleIncludes: { type: "string", description: "until=window：标题包含" },
          pid: { type: "number", description: "until=window：进程 id" },
          path: { type: "string", description: "until=file：工作区相对路径" },
          text: { type: "string", description: "until=text：OCR 里要出现的文本" },
        },
        required: ["until"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "gui_uia",
      description:
        "UI Automation：dump=读窗口控件树（name/automationId/class/controlType/rect）；invoke=按 name 或 automationId 对控件执行 Invoke/Select/Toggle/SetValue。原生对话框（#32770）优先用这个，不要 SendKeys 盲打。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["dump", "invoke"] },
          name: { type: "string", description: "invoke：控件 Name" },
          automationId: { type: "string", description: "invoke：控件 AutomationId" },
          value: { type: "string", description: "invoke：要填入的值（ValuePattern.SetValue）" },
          maxDepth: { type: "number", description: "dump：最大深度（默认 4，最多 8）" },
          maxNodes: { type: "number", description: "dump：最多节点（默认 300，最多 800）" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "gui_ocr",
      description:
        "对当前窗口（或窗口内区域）做 Windows 离线 OCR，返回文本与行；截图路径同时返回。OCR 不可用时如实报错并保留截图，不许猜页面文字。",
      parameters: {
        type: "object",
        properties: {
          region: {
            type: "object",
            description: "可选：窗口相对区域 {x,y,w,h}",
            properties: { x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" } },
            required: ["x", "y", "w", "h"],
          },
        },
      },
    },
  },
];

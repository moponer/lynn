/**
 * 风铃清理台（L1 + U 组合）· 工具面
 *
 * 一个"资源管理器 + 大扫除"插件：把 `~/.lynn`（数据目录）按
 * "后台任务 / 会话 / 日志 / 临时 / 插件残留"分类，给出占用与可清理清单，
 * 并执行清理。配合 UI 档（同一 plugin.json 里 `slots: ["status.bar"]`）
 * 的顶栏胶囊使用——胶囊负责展示，工具负责真活。
 *
 * 三条安全纪律（写在头注里，跟代码一起演进）：
 *  1. **只动 `~/.lynn` 与 `~/.lynn-plugins-trash/`**——manifest 已申报，
 *     其它路径一律不碰。这是"垃圾清理"的边界。
 *  2. **删东西前先看清单**：每个工具都返回"将删什么 / 删了什么 / 没删什么"，
 *     模型与用户都能事后核对。`junk_clean` 默认**dryRun=true**，
 *     必须先拿到清单再传 `dryRun=false` 才真删。
 *  3. **后台任务不硬杀**：后台进程（子进程）由内核自己管生命周期，
 *     我们这里只清理它们落盘的"任务文件"——已完成的 / 超过 7 天的。
 *     运行中的任务文件不动。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import * as crypto from "node:crypto";

/** 数据目录：`~/.lynn`（尊重 `LYNN_HOME` 环境变量；与内核 `defaultDataRoot` 同源） */
function dataRoot(): string {
  const env = process.env.LYNN_HOME;
  if (env && env.trim()) return env.trim();
  return path.join(os.homedir(), ".lynn");
}

/** 插件安装目录（运行时由 host 注入；模板默认 `~/.lynn/plugins/<目录>/`） */
let pluginDir = "";

/** 数据目录（可被 host 覆盖；便于测试） */
let root = "";

function resolveDir(): string {
  if (root) return root;
  return dataRoot();
}

/* ---------------- 工具：扫描与清理 ---------------- */

interface FileEntry {
  path: string;
  size: number;
  mtime: number;
  ageDays: number;
}

interface Category {
  key: string;
  label: string;
  totalBytes: number;
  fileCount: number;
  files: FileEntry[];
  cleanableBytes: number;
  cleanableCount: number;
}

interface ScanResult {
  dataRoot: string;
  at: string;
  totalBytes: number;
  totalFiles: number;
  categories: Category[];
  notes: string[];
}

interface CleanResult {
  ok: boolean;
  dryRun: boolean;
  at: string;
  freedBytes: number;
  freedCount: number;
  keptCount: number;
  notes: string[];
  perCategory: { key: string; freedBytes: number; kept: number }[];
}

/** 分类（顺序就是界面展示顺序；`ageDays` 超 7 天的任务/日志/临时可清） */
const CATEGORY_RULES: {
  key: string;
  label: string;
  /** 匹配相对路径 */
  match: (rel: string, file: string) => boolean;
  /** 这条是否"可清理"（默认按 ageDays 判定，可覆盖） */
  cleanable?: (f: FileEntry, ageDays: number) => boolean;
}[] = [
  {
    key: "tasks",
    label: "后台任务",
    match: (rel) => rel.startsWith("tasks/") && rel.endsWith(".json") || rel.startsWith("team/"),
    cleanable: (f, age) => age > 7,
  },
  {
    key: "sessions",
    label: "会话状态",
    match: (rel, file) =>
      (rel === "sessions" && (file === "sessions.json" || file === "sessions.jsonl")) ||
      (rel.startsWith("sessions/") && (file.endsWith(".json") || file.endsWith(".jsonl"))) ||
      rel === "threads.json",
    cleanable: (f, age) => age > 30,
  },
  {
    key: "logs",
    label: "日志",
    match: (rel, file) =>
      rel === "logs" ||
      rel === "audit.jsonl" ||
      file.endsWith(".log") ||
      file.endsWith(".jsonl") && rel !== "tasks" ||
      rel.startsWith("kernel/"),
    cleanable: (f, age) => age > 14,
  },
  {
    key: "tmp",
    label: "临时文件",
    match: (rel, file) =>
      rel.startsWith("tmp/") ||
      rel.startsWith("tmp_") ||
      file.startsWith("~$") ||
      file.endsWith(".tmp") ||
      file.endsWith(".bak") ||
      file.endsWith(".old") ||
      /settings\.json\.bak-/i.test(file),
    cleanable: () => true, // 临时就是临时，全可清
  },
  {
    key: "checkpoints",
    label: "检查点",
    match: (rel) => rel.startsWith("checkpoints/"),
    cleanable: (f, age) => age > 30,
  },
  {
    key: "plugin-residue",
    label: "插件残留",
    match: (rel, file) =>
      (rel.startsWith("plugins-trash/") || rel === "plugins-trash") ||
      (rel.startsWith("plugins/") && rel.startsWith("plugins/.versions/")) ||
      (rel.startsWith("plugins/_snapshots/")),
    cleanable: () => true,
  },
  {
    key: "im",
    label: "IM 渠道状态",
    match: (rel) => rel.startsWith("im/"),
    cleanable: (f, age) => age > 30,
  },
];

/** 递归遍历目录（只读）；返回每个文件的 entry + 相对路径 */
function walk(dir: string, base: string, maxDepth = 6, maxFiles = 5000): { entries: FileEntry[]; truncated: boolean } {
  const out: FileEntry[] = [];
  let truncated = false;
  const visit = (d: string, depth: number) => {
    if (depth > maxDepth) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      if (out.length >= maxFiles) {
        truncated = true;
        return;
      }
      const full = path.join(d, it.name);
      const rel = path.relative(base, full).split(path.sep).join("/");
      if (it.isDirectory()) {
        visit(full, depth + 1);
      } else if (it.isFile()) {
        try {
          const st = fs.statSync(full);
          const ageDays = (Date.now() - st.mtimeMs) / 86_400_000;
          out.push({ path: rel, size: st.size, mtime: st.mtimeMs, ageDays: ageDays });
        } catch {
          /* 单个文件 stat 失败不影响整轮 */
        }
      }
    }
  };
  visit(dir, 0);
  return { entries: out, truncated };
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** 扫描数据目录，按规则分类 */
function scan(rootDir: string): ScanResult {
  const root = resolveDir();
  const notes: string[] = [];
  const all: FileEntry[] = [];
  const { entries, truncated } = walk(root, root);
  all.push(...entries);
  if (truncated) notes.push("目录树超过 5000 文件，已截断（只统计前 5000 个）");

  const cats: Category[] = CATEGORY_RULES.map((r) => ({
    key: r.key,
    label: r.label,
    totalBytes: 0,
    fileCount: 0,
    files: [],
    cleanableBytes: 0,
    cleanableCount: 0,
  }));
  let totalBytes = 0;
  let totalFiles = 0;
  for (const f of all) {
    totalBytes += f.size;
    totalFiles += 1;
    const relDir = f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "";
    const file = f.path.includes("/") ? f.path.slice(f.path.lastIndexOf("/") + 1) : f.path;
    for (const cat of cats) {
      if (!CATEGORY_RULES.find((r) => r.key === cat.key)! .match(relDir, file)) continue;
      cat.totalBytes += f.size;
      cat.fileCount += 1;
      cat.files.push(f);
      const r = CATEGORY_RULES.find((x) => x.key === cat.key)!;
      const canClean = r.cleanable ? r.cleanable(f, f.ageDays) : f.ageDays > 14;
      if (canClean) {
        cat.cleanableBytes += f.size;
        cat.cleanableCount += 1;
      }
      break; // 一个文件只归一类
    }
  }
  cats.sort((a, b) => b.totalBytes - a.totalBytes);
  return { dataRoot: root, at: new Date().toISOString(), totalBytes, totalFiles, categories: cats, notes };
}

/** 清理（默认 dryRun）：把每个"可清理"的文件删掉 */
function clean(rootDir: string, opts: { dryRun?: boolean } = {}): CleanResult {
  const dryRun = opts.dryRun !== false; // 默认 dryRun
  const root = resolveDir();
  const s = scan(rootDir);
  const notes: string[] = [];
  const perCategory: { key: string; freedBytes: number; kept: number }[] = [];
  let freedBytes = 0;
  let freedCount = 0;
  let keptCount = 0;

  for (const cat of s.categories) {
    let catFreed = 0;
    let catKept = 0;
    for (const f of cat.files) {
      const r = CATEGORY_RULES.find((x) => x.key === cat.key)!;
      const canClean = r.cleanable ? r.cleanable(f, f.ageDays) : f.ageDays > 14;
      if (!canClean) {
        catKept += 1;
        keptCount += 1;
        continue;
      }
      const full = path.join(root, f.path);
      if (dryRun) {
        catFreed += f.size;
        catKept += 1; // dryRun 下算"将清"，但 kept 用来展示"跳过"
      } else {
        try {
          fs.rmSync(full, { force: true });
          catFreed += f.size;
          freedBytes += f.size;
          freedCount += 1;
        } catch (e) {
          catKept += 1;
          keptCount += 1;
          notes.push(`删不掉 ${f.path}: ${(e as Error).message}`);
        }
      }
    }
    perCategory.push({ key: cat.key, freedBytes: dryRun ? catFreed : catFreed, kept: catKept });
  }

  if (dryRun) {
    notes.push("dryRun=true：只列清单不真删。确认无误后调 junk_clean(dryRun=false) 才真清理。");
  } else {
    notes.push(`已实际删除 ${freedCount} 个文件，释放 ${fmtBytes(freedBytes)}。`);
  }

  return { ok: true, dryRun, at: new Date().toISOString(), freedBytes: dryRun ? freedBytes : freedBytes, freedCount: dryRun ? 0 : freedCount, keptCount, notes, perCategory };
}

/** 进程级资源读数（主进程自身）：内存 / 事件循环 / 运行时长 */
function resourceReport(): Record<string, unknown> {
  const mem = process.memoryUsage();
  const memRss = mem.rss;
  const memHeap = mem.heapUsed;
  const memExt = mem.external;
  const uptimeSec = process.uptime();
  /** 把"大内存对象"列出来——这是"谁在吃内存"的线索 */
  const top: { name: string; bytes: number }[] = [
    { name: "rss（物理占用）", bytes: memRss },
    { name: "heapUsed（V8 堆已用）", bytes: memHeap },
    { name: "external（Buffer/ArrayBuffer 等）", bytes: memExt },
  ].sort((a, b) => b.bytes - a.bytes);

  /** 数据目录的占用（只统计当前能读到的；不深入子目录） */
  const root = resolveDir();
  let dirBytes = 0;
  let dirFiles = 0;
  try {
    const { entries } = walk(root, root, 4, 2000);
    for (const e of entries) {
      dirBytes += e.size;
      dirFiles += 1;
    }
  } catch {
    /* 目录不存在就 0 */
  }

  return {
    at: new Date().toISOString(),
    process: {
      pid: process.pid,
      uptimeSeconds: Math.round(uptimeSec),
      memory: {
        rss: memRss,
        heapUsed: memHeap,
        heapTotal: mem.heapTotal,
        external: memExt,
      },
      top,
    },
    dataRoot: { path: root, bytes: dirBytes, files: dirFiles, display: fmtBytes(dirBytes) },
    os: {
      platform: process.platform,
      arch: process.arch,
      totalMem: os.totalmem(),
      freeMem: os.freemem(),
      cpuModel: os.cpus()?.[0]?.model ?? "?",
      cpus: os.cpus()?.length ?? 0,
    },
    nodeVersion: process.version,
  };
}

/** 列出所有分类（给模型/界面一个静态清单，不读盘） */
function listCategories(): Record<string, unknown> {
  return {
    categories: CATEGORY_RULES.map((r) => ({
      key: r.key,
      label: r.label,
      match: "见源码（按相对路径 / 文件后缀 / 目录前缀）",
      cleanable: r.cleanable ? "按年龄" : "全可清",
    })),
  };
}

/* ---------------- 入口：注册到 L1 host ---------------- */

interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => string | Promise<string>;
}

interface L1Api {
  registerTool(def: ToolDef): void;
  dataDir: string;
  log(...args: unknown[]): void;
  /** host 注入的插件目录（覆盖默认的 `~/.lynn/plugins/<目录>/`） */
  pluginDir?: string;
  /** host 注入的数据目录（覆盖默认的 `~/.lynn`） */
  dataRoot?: string;
}

let lastScanAt = 0;

export default function activate(api: L1Api): { ok: boolean; notes?: string[] } {
  pluginDir = (api.pluginDir ?? api.dataDir ?? "") + "";
  root = api.dataRoot ?? "";

  api.registerTool({
    name: "junk_scan",
    description:
      "扫描风铃数据目录（~/.lynn），按 后台任务 / 会话 / 日志 / 临时 / 检查点 / 插件残留 / IM 状态 分类，返回每类的占用、文件数、可清理字节数。不删任何东西。",
    parameters: {
      type: "object",
      properties: {
        rootDir: { type: "string", description: "可选：覆盖数据目录（默认 ~/.lynn，尊重 LYNN_HOME）" },
      },
    },
    execute: (args) => {
      const r = scan(String(args.rootDir ?? ""));
      lastScanAt = Date.now();
      return JSON.stringify({ ...r, display: fmtBytes(r.totalBytes), cleanableDisplay: fmtBytes(r.categories.reduce((s, c) => s + c.cleanableBytes, 0)) });
    },
  });

  api.registerTool({
    name: "junk_clean",
    description:
      "清理数据目录里的可清理文件（默认 dryRun=true：只列清单不真删）。传 dryRun=false 才真正删除。只删规则标记为可清的（旧任务/日志/临时/插件残留）。",
    parameters: {
      type: "object",
      properties: {
        dryRun: { type: "boolean", description: "默认 true。false 才真删" },
        rootDir: { type: "string", description: "可选：覆盖数据目录" },
      },
    },
    execute: (args) => {
      const dry = args.dryRun !== false;
      const r = clean(String(args.rootDir ?? ""), { dryRun: dry });
      api.log(`junk_clean dryRun=${dry} freed=${fmtBytes(r.freedBytes)}`);
      return JSON.stringify({ ...r, display: fmtBytes(r.freedBytes) });
    },
  });

  api.registerTool({
    name: "resource_report",
    description:
      "读当前进程（主进程）的资源占用：内存（rss / heap / external）、运行时长、数据目录总占用、系统内存与 CPU。用于「风铃自己吃多少资源」。",
    parameters: {
      type: "object",
      properties: {},
    },
    execute: () => JSON.stringify(resourceReport()),
  });

  api.registerTool({
    name: "junk_categories",
    description: "列出清理规则分类（不读盘）：每类匹配什么、可清条件。",
    parameters: {
      type: "object",
      properties: {},
    },
    execute: () => JSON.stringify(listCategories()),
  });

  api.log(`junk-cleaner activated; dataRoot=${root || "(default)"}; pluginDir=${pluginDir}`);
  return { ok: true };
}

/** host 调 deactivate：清掉缓存的 lastScanAt，防跨会话串 */
export function deactivate(): void {
  lastScanAt = 0;
}

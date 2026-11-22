/**
 * 风铃清理台（L1 + U 组合）· 工具面
 *
 * 一个"资源管理器 + 大扫除"插件：把 `~/.lynn`（数据目录）按
 * "后台任务 / 会话 / 日志 / 临时 / 插件残留"分类，给出占用与可清理清单，
 * 并执行清理。配合 UI 档（同一 plugin.json 里 `slots: ["status.bar"]`）
 * 的顶栏胶囊使用——胶囊负责展示，工具负责真活。
 *
 * 三条安全纪律（写在头注里，跟代码一起演进）：
 *  1. **只动 `~/.lynn`**——manifest 的 fs / fsWrite 已申报读与写范围，
 *     其它路径一律不碰。这是"垃圾清理"的边界。
 *  2. **删东西前先看清单**：每个工具都返回"将删什么 / 删了什么 / 没删什么"，
 *     模型与用户都能事后核对。`junk_clean` 默认**dryRun=true**，
 *     必须先拿到清单再传 `dryRun=false` 才真删。
 *  3. **后台任务不硬杀**：后台进程（子进程）由内核自己管生命周期，
 *     默认只清理它们落盘的"旧任务文件"——超过 7 天的。运行中的任务不碰。
 *     工作台的「清理任务产物」是显式例外：必须用户勾选确认，且只清 1 小时前的
 *     tasks 文件（见 `junk_clean` 的 includeRecent / minAgeHours）。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import * as crypto from "node:crypto";

/** 数据目录：`~/.lynn`（尊重 `LYNN_HOME` 环境变量；与内核 `defaultDataRoot` 同源） */
function dataRoot(): string {
  const env = process.env.LYNN_HOME;
  if (env && env.trim()) {
    // 与 L1 沙箱的 --allow-fs-read 用同一种路径写法：Windows 的 8.3 短路径
    // （F:\TMP-RU~1\...）和长路径在 Node 权限模型里是两个字符串，不归一就会
    // "插件认为在 A、沙箱只允许 A 的长写法"，scan 读到 0。
    const p = env.trim();
    try {
      return fs.realpathSync.native(p);
    } catch {
      return p;
    }
  }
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

/**
 * 分类（顺序就是界面展示顺序）。
 *
 * 注意：`rel` 必须是**完整相对路径**（如 `tasks/t1/artifacts/a.exe`），
 * 不是文件所在目录。2026-11-20 之前这里传的是目录，导致 `tasks/` 下 112MB
 * 任务产物一个都没归类——规则里写的是 `rel.endsWith(".json")`，目录名当然不以
 * .json 结尾。分类错了，"可清理"就永远是 0，清理按钮看起来就像没用。
 */
const CATEGORY_RULES: {
  key: string;
  label: string;
  /** 匹配完整相对路径 + 文件名 */
  match: (rel: string, file: string) => boolean;
  /** 这条是否"可清理"（默认按 ageDays 判定，可覆盖） */
  cleanable?: (f: FileEntry, ageDays: number) => boolean;
}[] = [
  {
    key: "tasks",
    label: "后台任务",
    // 任务产物（artifacts/*.exe 等）也在 tasks/ 下，必须一起归类，否则 100MB+ 的
    // 大文件会掉进"未分类"，界面只看到总占用、看不到可操作项。
    match: (rel) => rel.startsWith("tasks/") || rel.startsWith("team/"),
    cleanable: (f, age) => age > 7,
  },
  {
    key: "sessions",
    label: "会话状态",
    // 实际目录叫 `session/`（单数），历史代码一直按 `sessions/` 匹配，结果这两类
    // 目录都扫不到。threads 也属于会话状态。
    match: (rel, file) =>
      (rel === "sessions.json" || rel === "threads.json") ||
      ((rel.startsWith("sessions/") || rel.startsWith("session/") || rel.startsWith("threads/")) &&
        (file.endsWith(".json") || file.endsWith(".jsonl"))),
    cleanable: (f, age) => age > 30,
  },
  {
    key: "logs",
    label: "日志",
    match: (rel, file) =>
      rel.startsWith("logs/") ||
      rel === "audit.jsonl" ||
      file.endsWith(".log") ||
      (file.endsWith(".jsonl") && !rel.startsWith("tasks/") && !rel.startsWith("team/")) ||
      rel.startsWith("kernel/"),
    cleanable: (f, age) => age > 14,
  },
  {
    key: "tmp",
    label: "临时文件",
    match: (rel, file) =>
      rel.startsWith("tmp/") ||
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
    match: (rel) =>
      rel.startsWith("plugins-trash/") ||
      rel.startsWith("plugins/.versions/") ||
      rel.startsWith("plugins/_snapshots/"),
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

/** 数据目录（可被工具参数覆盖，但只允许数据目录内的路径） */
function resolveRoot(override?: string): string {
  const base = resolveDir();
  const raw = (override ?? "").trim();
  if (!raw) return base;
  const abs = path.resolve(raw);
  const rel = path.relative(base, abs);
  // 越界（\..\ 或换盘符）一律拒绝：manifest 只申报了 $HOME/.lynn/**
  if (rel && (rel.startsWith("..") || path.isAbsolute(rel))) {
    throw new Error(`rootDir 必须位于数据目录内：${base}`);
  }
  return abs;
}

/** 扫描指定数据目录，按规则分类 */
function scanAt(root: string): ScanResult {
  const notes: string[] = [];
  // 先探测根目录本身：沙箱/权限把读拦掉时，walk 会静默返回空数组，
  // 界面只能看到"0 个文件"却不知道为什么。这里把原因带回去。
  try {
    fs.readdirSync(root);
  } catch (e) {
    notes.push(`数据目录读不到：${root}（${(e as NodeJS.ErrnoException).code ?? "?"}）`);
  }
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
    // 这里必须传完整相对路径：规则是按 `tasks/.../a.exe` 这种整条路径写匹配器的。
    const idx = CATEGORY_RULES.findIndex((r) => r.match(f.path, f.path.slice(f.path.lastIndexOf("/") + 1)));
    if (idx < 0) continue; // 未分类文件仍计入 totalBytes，但不归任何可清理类
    const cat = cats[idx];
    const rule = CATEGORY_RULES[idx];
    cat.totalBytes += f.size;
    cat.fileCount += 1;
    cat.files.push(f);
    const canClean = rule.cleanable ? rule.cleanable(f, f.ageDays) : f.ageDays > 14;
    if (canClean) {
      cat.cleanableBytes += f.size;
      cat.cleanableCount += 1;
    }
  }
  cats.sort((a, b) => b.totalBytes - a.totalBytes);
  return { dataRoot: root, at: new Date().toISOString(), totalBytes, totalFiles, categories: cats, notes };
}

/** 扫描（工具入口）：rootDir 可选，必须落在数据目录内 */
function scan(rootDir?: string): ScanResult {
  return scanAt(resolveRoot(rootDir));
}

interface CleanOptions {
  dryRun?: boolean;
  /**
   * 忽略年龄阈值，清理选中分类里的全部文件。
   * 只对显式传了 categories 的调用生效——防止"深清理"变成误删全目录的开关。
   */
  includeRecent?: boolean;
  /** 只清理这些分类；不传 = 全部分类 */
  categories?: string[];
  /** includeRecent 时的最小年龄（小时）。默认 0；工作台深清理传 1，避开正在跑的任务 */
  minAgeHours?: number;
  /** 只清理相对路径包含该片段的文件（深清理只碰 tasks/<id>/artifacts，不删任务记录） */
  pathIncludes?: string;
}

/** 清理（默认 dryRun）：把每个"可清理"的文件删掉 */
function clean(rootDir: string | undefined, opts: CleanOptions = {}): CleanResult {
  const dryRun = opts.dryRun !== false; // 默认 dryRun
  const root = resolveRoot(rootDir);
  const s = scanAt(root);
  const notes: string[] = [];
  const selected = opts.categories && opts.categories.length ? new Set(opts.categories) : null;
  const includeRecent = opts.includeRecent === true && selected !== null;
  const minAgeHours = Number.isFinite(opts.minAgeHours) ? Math.max(0, Number(opts.minAgeHours)) : 0;
  const perCategory: { key: string; freedBytes: number; kept: number }[] = [];
  let freedBytes = 0;
  let freedCount = 0;
  let keptCount = 0;

  if (includeRecent) {
    notes.push(
      `includeRecent=true：已忽略年龄阈值，范围 ${[...selected].join(" / ")}，只处理 ${minAgeHours} 小时前的文件。`,
    );
  }

  for (const cat of s.categories) {
    // 指定了分类就只碰指定分类；其余分类连 kept 都不计（它们不在本次范围里）
    if (selected && !selected.has(cat.key)) continue;
    let catFreed = 0;
    let catKept = 0;
    for (const f of cat.files) {
      // 路径过滤放在年龄判定之前：深清理只该碰 artifacts，任务 JSON / 时间线必须留着
      if (opts.pathIncludes && !f.path.includes(opts.pathIncludes)) {
        catKept += 1;
        keptCount += 1;
        continue;
      }
      const rule = CATEGORY_RULES.find((x) => x.key === cat.key)!;
      const canClean = includeRecent
        ? f.ageDays * 24 >= minAgeHours
        : rule.cleanable
          ? rule.cleanable(f, f.ageDays)
          : f.ageDays > 14;
      if (!canClean) {
        catKept += 1;
        keptCount += 1;
        continue;
      }
      const full = path.join(root, f.path);
      if (dryRun) {
        // 预览也要给出可核对的数字：freedBytes/freedCount 是"将释放/将删除"，
        // kept 只记真正保留的文件，不再把将删的也算成 kept（2026-11-20 修）
        catFreed += f.size;
        freedBytes += f.size;
        freedCount += 1;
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
    perCategory.push({ key: cat.key, freedBytes: catFreed, kept: catKept });
  }

  if (dryRun) {
    notes.push(`dryRun=true：只列清单不真删。预计释放 ${fmtBytes(freedBytes)} / ${freedCount} 个文件；确认后再真清理。`);
  } else {
    notes.push(`已实际删除 ${freedCount} 个文件，释放 ${fmtBytes(freedBytes)}。`);
  }

  return { ok: true, dryRun, at: new Date().toISOString(), freedBytes, freedCount, keptCount, notes, perCategory };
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
      "清理数据目录里的可清理文件（默认 dryRun=true：只列清单不真删）。传 dryRun=false 才真正删除。默认只删规则标记为可清的（旧任务/日志/临时/插件残留）；传 categories + includeRecent=true 可清理指定分类里未满年龄阈值的文件（例如 tasks 下的大产物），minAgeHours 可避开正在跑的任务。",
    parameters: {
      type: "object",
      properties: {
        dryRun: { type: "boolean", description: "默认 true。false 才真删" },
        rootDir: { type: "string", description: "可选：覆盖数据目录（必须位于 ~/.lynn 内）" },
        categories: {
          type: "array",
          items: { type: "string" },
          description: "可选：只清理这些分类（tasks / sessions / logs / tmp / checkpoints / plugin-residue / im）",
        },
        includeRecent: {
          type: "boolean",
          description: "默认 false。true 时忽略年龄阈值，但必须同时指定 categories；只清理 minAgeHours 之前的文件",
        },
        minAgeHours: {
          type: "number",
          description: "includeRecent=true 时的最小年龄（小时），默认 0；工作台深清理传 1",
        },
        pathIncludes: {
          type: "string",
          description: "可选：只清理相对路径包含该片段的文件（深清理传 /artifacts/，保留任务记录）",
        },
      },
    },
    execute: (args) => {
      const dry = args.dryRun !== false;
      const categories = Array.isArray(args.categories)
        ? args.categories.filter((x): x is string => typeof x === "string")
        : undefined;
      const includeRecent = args.includeRecent === true;
      const minAgeHours = typeof args.minAgeHours === "number" ? args.minAgeHours : undefined;
      const pathIncludes = typeof args.pathIncludes === "string" ? args.pathIncludes : undefined;
      const r = clean(String(args.rootDir ?? ""), { dryRun: dry, includeRecent, categories, minAgeHours, pathIncludes });
      api.log(`junk_clean dryRun=${dry} includeRecent=${includeRecent} freed=${fmtBytes(r.freedBytes)}`);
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

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * 插件集指纹 / 安全模式 / 一键回滚（计划书 §4.11.4）。
 *
 * - 指纹：`id@version` + 关键文件内容 hash，启动时打到日志头，崩溃日志带同一指纹。
 *   启用口径统一走 enabledOf（F12）：旧 `state[id] ?? true` 把默认关的第三方 L1
 *   也算进指纹，与实际加载面不一致。official 口径与 PluginHost.scan 一致：
 *   只有 L0 读落盘 source，L1/L2/U 恒按第三方。
 * - 安全模式（F12，2026-11-22 架构审查）：旧口径「10 分钟内 3 次启动」把用户正常
 *   重启也算成崩溃，会静默停用全部第三方。现改为「上次退出是否 clean」：
 *   noteStart 写 running 标记；正常退出（dispose/before-quit）调 noteCleanExit 写 clean。
 *   只有「上次 running 未 clean」才计一次崩溃，连续崩溃达 SAFE_MODE_CRASHES 才进安全模式；
 *   clean 退出把连续计数清零——正常重启永不触发。标记文件 _exit.json 落 dataRoot/plugins/
 *   （单测用隔离临时根，不污染真实数据）。旧 _starts.json 时间线不再参与判定，启动时清理。
 *   **接线注意**：kernel.dispose() / 壳层 before-quit 需调用 noteCleanExit()——
 *   kernel.ts/main.ts 不在本任务授权范围，由 lead 接线；未接线前每次启动都会计一次崩溃。
 * - 回滚：每次启停/安装前自动快照插件集（当前实现为「启用状态快照」，文件级回滚待版本化）。
 *   回滚是增量合并（F12）：只恢复快照里记录的插件状态，快照后新装插件的状态条目不被抹掉。
 */

export interface PluginSetEntry {
  id: string;
  version: string;
  tier: string;
  enabled: boolean;
  /** 关键文件内容 hash（plugin.json + entry/theme/recipe） */
  hash: string;
}

export interface PluginSetSnapshot {
  at: string;
  fingerprint: string;
  entries: PluginSetEntry[];
  /** 触发快照的动作（install / toggle / startup / manual） */
  reason: string;
}

/** 连续多少次「上次退出未 clean」才进安全模式（F12：clean 退出清零，正常重启不触发） */
const SAFE_MODE_CRASHES = 3;

/** 退出标记（F12）：running = 上次启动后没走到正常退出；crashes = 连续异常退出计数 */
interface ExitMarker {
  state: "running" | "clean";
  at: string;
  crashes: number;
}

function hashFiles(files: { rel: string; abs: string }[]): string {
  const h = crypto.createHash("sha256");
  for (const f of files.sort((a, b) => (a.rel < b.rel ? -1 : 1))) {
    h.update(f.rel);
    if (fs.existsSync(f.abs)) {
      const st = fs.statSync(f.abs);
      if (st.size <= 2 * 1024 * 1024) h.update(fs.readFileSync(f.abs));
      else h.update(`size:${st.size}`);
    }
  }
  return h.digest("hex");
}

export class PluginSetStore {
  constructor(readonly dataRoot: string) {}

  private get dir(): string {
    return path.join(this.dataRoot, "plugins");
  }

  private get fpDir(): string {
    return path.join(this.dir, "_snapshots");
  }

  private get stateFile(): string {
    return path.join(this.dir, "_state.json");
  }

  /** 旧口径的启动时间线（F12 起废弃，仅用于清理） */
  private get startsFile(): string {
    return path.join(this.dir, "_starts.json");
  }

  /** 退出标记（F12）：_ 前缀目录扫描会跳过，与 _state.json 同级 */
  private get exitFile(): string {
    return path.join(this.dir, "_exit.json");
  }

  private get safeFile(): string {
    return path.join(this.dir, "_safe-mode.json");
  }

  private readState(): Record<string, boolean> {
    try {
      return JSON.parse(fs.readFileSync(this.stateFile, "utf-8")) as Record<string, boolean>;
    } catch {
      return {};
    }
  }

  private readExitMarker(): ExitMarker | null {
    try {
      const m = JSON.parse(fs.readFileSync(this.exitFile, "utf-8")) as ExitMarker;
      return m && (m.state === "running" || m.state === "clean") ? m : null;
    } catch {
      return null;
    }
  }

  /** 计算当前插件集指纹（只算启用的插件；禁用插件变化不影响指纹） */
  fingerprint(): { fingerprint: string; entries: PluginSetEntry[] } {
    const entries: PluginSetEntry[] = [];
    if (!fs.existsSync(this.dir)) return { fingerprint: "empty", entries };

    for (const e of fs.readdirSync(this.dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith("_")) continue;
      const d = path.join(this.dir, e.name);
      const mf = path.join(d, "plugin.json");
      if (!fs.existsSync(mf)) continue;
      let m: { id?: string; version?: string; tier?: string; source?: string; entry?: string; contributes?: { theme?: string }; mcp?: { recipe?: string } };
      try {
        m = JSON.parse(fs.readFileSync(mf, "utf-8"));
      } catch {
        continue;
      }
      const id = String(m.id ?? e.name);
      const tier = String(m.tier ?? "?");
      // F12：启用口径统一走 enabledOf（与 PluginHost.scan / 各加载器同源）。
      // 旧 `state[id] ?? true` 与安全模式、第三方 L1 默认关的口径都不一致。
      // official 与 scan 同口径：只有 L0 读落盘 source，L1/L2/U 恒按第三方（fail-closed）。
      const official = tier === "L0" && m.source === "official";
      const enabled = this.enabledOf(id, tier, official);
      if (!enabled) continue;
      const files = [{ rel: "plugin.json", abs: mf }];
      for (const [rel, label] of [
        [m.entry, "entry"],
        [m.contributes?.theme, "theme"],
        [m.mcp?.recipe, "recipe"],
      ] as [string | undefined, string][]) {
        if (!rel) continue;
        files.push({ rel: `${label}:${rel}`, abs: path.resolve(d, rel) });
      }
      entries.push({
        id,
        version: String(m.version ?? "0.0.0"),
        tier,
        enabled,
        hash: hashFiles(files).slice(0, 16),
      });
    }

    const joined = entries
      .map((x) => `${x.id}@${x.version}#${x.hash}`)
      .sort()
      .join("|");
    const fingerprint = crypto.createHash("sha256").update(joined).digest("hex").slice(0, 32);
    return { fingerprint, entries };
  }

  /** 打快照（装/更新/启用前调用）；返回快照文件名 */
  snapshot(reason: string): string {
    const { fingerprint, entries } = this.fingerprint();
    const snap: PluginSetSnapshot = { at: new Date().toISOString(), fingerprint, entries, reason };
    fs.mkdirSync(this.fpDir, { recursive: true });
    const name = `${Date.now()}-${reason}.json`;
    fs.writeFileSync(path.join(this.fpDir, name), JSON.stringify(snap, null, 2), "utf-8");
    return name;
  }

  listSnapshots(): { file: string; at: string; fingerprint: string; reason: string; count: number }[] {
    if (!fs.existsSync(this.fpDir)) return [];
    return fs
      .readdirSync(this.fpDir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => {
        try {
          const s = JSON.parse(fs.readFileSync(path.join(this.fpDir, f), "utf-8")) as PluginSetSnapshot;
          return { file: f, at: s.at, fingerprint: s.fingerprint, reason: s.reason, count: s.entries.length };
        } catch {
          return null;
        }
      })
      .filter((x): x is { file: string; at: string; fingerprint: string; reason: string; count: number } => x !== null)
      .sort((a, b) => (a.file < b.file ? 1 : -1));
  }

  /**
   * 一键回滚：把启用状态恢复到指定快照（默认最近一次变更前）。
   * 只动 `_state.json`，**不动用户数据**；文件级版本回滚待插件版本化。
   */
  rollback(file?: string): { ok: boolean; detail: string } {
    const snaps = this.listSnapshots();
    const target = file ? snaps.find((s) => s.file === file) : snaps[0];
    if (!target) return { ok: false, detail: "没有可用快照" };
    const raw = JSON.parse(fs.readFileSync(path.join(this.fpDir, target.file), "utf-8")) as PluginSetSnapshot;
    // F12：增量合并而非整表覆盖——快照后新装插件的状态条目不在快照里，
    // 整表覆盖会把它们抹掉（新插件凭空回到"未写过状态"的默认档）。
    const state = this.readState();
    for (const e of raw.entries) state[e.id] = e.enabled;
    fs.writeFileSync(this.stateFile, JSON.stringify(state, null, 2), "utf-8");
    return { ok: true, detail: `已回滚到 ${target.at}（${target.reason}，${raw.entries.length} 个插件）；快照后新装插件的状态保留；用户数据未动` };
  }

  // ---------- 安全模式 ----------

  /**
   * 每次内核启动记一次（F12）：只有「上次退出未 clean」才计一次崩溃。
   * 启动即写 running 标记；正常退出走 noteCleanExit 写 clean。
   * 返回值 starts 字段保持接口兼容，语义改为「连续崩溃计数」（clean 退出清零）。
   */
  noteStart(now = Date.now()): { safeMode: boolean; starts: number } {
    const prev = this.readExitMarker();
    const crashes = prev?.state === "running" ? (prev.crashes ?? 0) + 1 : 0;
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.exitFile, JSON.stringify({ state: "running", at: new Date(now).toISOString(), crashes }), "utf-8");
    // 旧口径的启动时间线不再参与判定：清掉，免得排障时两套标记互相打架
    fs.rmSync(this.startsFile, { force: true });

    if (crashes >= SAFE_MODE_CRASHES) {
      this.setSafeMode(true, `连续 ${crashes} 次异常退出（上次退出未 clean）`);
      return { safeMode: true, starts: crashes };
    }
    return { safeMode: this.isSafeMode(), starts: crashes };
  }

  /**
   * 正常退出时调用（F12）：写 clean 标记并清零连续崩溃计数。
   * 接线位置：kernel.dispose() / 壳层 before-quit（kernel.ts/main.ts 由 lead 接线）。
   * 不调它 = 下次启动按「上次未 clean」计一次崩溃——这正是崩溃检测的语义。
   */
  noteCleanExit(now = Date.now()): void {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.exitFile, JSON.stringify({ state: "clean", at: new Date(now).toISOString(), crashes: 0 }), "utf-8");
  }

  isSafeMode(): boolean {
    return fs.existsSync(this.safeFile);
  }

  /**
   * 单个插件此刻是否启用（与 plugin-host 的判定同源）：
   * 安全模式下一律只认官方；未写状态时按档位默认——L1 第三方默认关（影子态），其余默认开。
   */
  enabledOf(id: string, tier: string, official: boolean): boolean {
    if (this.isSafeMode()) return official;
    return this.readState()[id] ?? !(tier === "L1" && !official);
  }

  safeModeInfo(): { at: string; reason: string } | null {
    try {
      return JSON.parse(fs.readFileSync(this.safeFile, "utf-8")) as { at: string; reason: string };
    } catch {
      return null;
    }
  }

  setSafeMode(on: boolean, reason = ""): void {
    if (on) {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.safeFile, JSON.stringify({ at: new Date().toISOString(), reason }, null, 2), "utf-8");
    } else {
      fs.rmSync(this.safeFile, { force: true });
      fs.rmSync(this.startsFile, { force: true });
      // 用户手动退出安全模式 = 再给一次机会：连续崩溃计数清零（保留当前 running/clean 状态）
      const m = this.readExitMarker();
      if (m && m.crashes !== 0) {
        fs.writeFileSync(this.exitFile, JSON.stringify({ ...m, crashes: 0 }), "utf-8");
      }
    }
  }
}

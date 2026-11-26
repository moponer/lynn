/**
 * 沙箱接入层（2026-11-17 P5-1b / 13 章 M4–M5）。
 *
 * 这一层的职责只有两件，都是"别撒谎"：
 *  1. **探一次，说清楚现在到底是哪一档**。AppContainer 不可用时，界面上不能还写着"已隔离"。
 *  2. **降级要可见**。13 章 §6 把「组策略禁 AppContainer」列为风险，缓解办法就是自动降级 + 提示；
 *     静默降级等于把安全承诺悄悄作废。
 *
 * 诊断结论（本机实测，2026-11-17）：
 *   当前账户是**内置管理员**（SID 尾号 500），令牌里没有 `S-1-15-2-1`（ALL APPLICATION PACKAGES），
 *   `CreateAppContainerProfile` 返回 0x80070005。这不是我们的 bug —— Windows 的内置管理员
 *   本来就不能使用 AppContainer/打包应用。降级到 jobonly。
 *
 * jobonly 能挡住什么、挡不住什么（都实测过，见 13 章 §5 备注）：
 *   ✅ 进程数上限（用例 7）、内存上限（用例 8）、父进程死则子进程一起死
 *   ❌ 断网、文件 ACL 隔离 —— 这两项只有 AppContainer 能给
 *
 * P0-#6（2026-11-22）档位谎报修复：
 *   此前 AppContainer 探针（--appcontainer-probe）一成功就报 mode=appcontainer、
 *   limits.noNetwork=true / fileIsolation=true 下发界面；但 runInSandbox 的 appcontainer
 *   档实际也走 --shell（Job Object）——native helper 的 AppContainer 启动路径根本没实现
 *   （main.rs 头注自认"故意不写未经验证的实现"）。界面显示"已断网+文件隔离"而实际只有
 *   资源上限，正是本文件头注誓言避免的谎报。现在用 APPCONTAINER_LAUNCH_IMPLEMENTED
 *   闸住档位判定：探针照跑（诊断价值保留），但启动路径实现并实测之前，如实降档到
 *   restricted / jobonly，并在 reason 里说明降档原因。
 */

import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { unpackedPath } from "./unpack-path";

export type SandboxMode = "appcontainer" | "restricted" | "jobonly" | "off";

/**
 * AppContainer 启动路径是否已实现（P0-#6，2026-11-22）。
 *
 * native helper（native/sandbox-exec/src/main.rs）目前只实现了 Job Object（--shell）
 * 与受限令牌（--restricted-shell）；AppContainer 的**启动**路径没有实现——探针能建
 * profile / 拿 SID 不等于能在容器里起进程。runInSandbox 也没有 AppContainer 子命令可走。
 *
 * **只有启动路径实现并实测通过后才许置 true**：届时还要在 runInSandbox 接上真正的
 * AppContainer 子命令，并更新 tests/sandbox.test.mjs 的闸门断言。在那之前，
 * 任何 appcontainer 档位上报都是谎报（探针成功只有诊断价值）。
 */
export const APPCONTAINER_LAUNCH_IMPLEMENTED = false;

export interface SandboxVerdict {
  /**
   * 真正生效的档位。判据见 {@link launchVerified} 与 {@link restrictedVerified}：
   *  - appcontainer：AppContainer 里启动进程**实测通过**（能断网+文件隔离）。
   *    P0-#6：还要求 {@link APPCONTAINER_LAUNCH_IMPLEMENTED} 为 true——
   *    启动路径未实现时探针再成功也不许报这一档（当前恒不可达）。
   *  - restricted：受限令牌/标准用户降权实测通过（有写隔离，不断网）
   *  - jobonly：只有 Job Object 资源上限（无隔离）
   *  - off：没有 helper 或探针失败
   */
  mode: SandboxMode;
  /** profile 与 SID 能拿到（≠ 能隔离！） */
  provisioned: boolean;
  /**
   * **当前档位的启动路径实测通过**（2026-11-19 修 沙箱#15：语义澄清）。
   *
   * 原来注释写"只有 launchVerified=true 才可能是 appcontainer"，但代码里
   * restricted 通过时也会把它置 true —— 两处冲突，上层若拿它判"是不是 appcontainer"
   * 会把 restricted 误判成 appcontainer。
   *
   * 现在的准确含义：**这次真起过进程、不是只看能力探测**。
   * 要判是不是 AppContainer，看 `mode`（或 {@link appContainerVerified}）。
   */
  launchVerified: boolean;
  /**
   * 是否**真能在 AppContainer 里执行**（P0-#6 语义收紧：启动路径实现且实测通过；
   * restricted 不算）。当前恒 false——见 {@link APPCONTAINER_LAUNCH_IMPLEMENTED}。
   * 消费方已核查：src / tests / renderer 均无其他读取点，语义收紧不炸现有调用。
   */
  appContainerVerified?: boolean;
  /** restricted 这一档（降权写隔离）是否实测通过 */
  restrictedVerified?: boolean;
  /** 人话原因（写进日志与设置页） */
  reason: string;
  /** helper 路径与可用性 */
  helperPath: string | null;
  /** 探针是否真的跑成功（没跑成功 ≠ 不支持，要说清） */
  probed: boolean;
  /** 各档能挡什么、挡不住什么 —— 界面上要照这个说 */
  limits: { processes: number; memoryMb: number; noNetwork: boolean; fileIsolation: boolean };
}

const OFF: SandboxVerdict = {
  mode: "off",
  provisioned: false,
  launchVerified: false,
  // P0-#6：语义=真能在 AppContainer 里执行。off/未探测一律显式 false，不留 undefined 歧义
  appContainerVerified: false,
  reason: "没有原生沙箱 helper（未构建或平台不支持）——当前是工具层边界 + 人审 + 事后审计",
  helperPath: null,
  probed: false,
  limits: { processes: 0, memoryMb: 0, noNetwork: false, fileIsolation: false },
};

/** helper 的几个候选位置：dist（打包后）/ 源码树（开发） */
function candidatePaths(appRoot?: string): string[] {
  const out: string[] = [];
  if (appRoot) out.push(path.join(appRoot, "sandbox-exec.exe"));
  // __dirname 在 dist/main 下；helper 与它同级放在 dist/
  out.push(path.join(__dirname, "..", "sandbox-exec.exe"));
  /**
   * 打包后（2026-11-26 修）：`__dirname` 在 app.asar/dist/main，同级的 dist/sandbox-exec.exe
   * 只在 asar 里，**子进程 exec 不了**，于是沙箱探测一路 degraded（实机 11 次）。
   * 真正的可执行副本在 app.asar.unpacked/dist/ 下（asarUnpack 已列 dist/sandbox-exec.exe）。
   */
  out.push(unpackedPath(path.join(__dirname, "..", "sandbox-exec.exe")));
  out.push(path.join(process.cwd(), "dist", "sandbox-exec.exe"));
  out.push(path.join(process.cwd(), "native", "sandbox-exec", "target", "release", "sandbox-exec.exe"));
  return [...new Set(out)];
}

/**
 * 大 E（2026-11-23）：isolated 档 provisioning 是否就绪——专用沙箱账户凭据已建。
 * 凭据由 scripts/provision-sandbox.ps1（管理员）生成：.sbx/account.bin（DPAPI 密码）+ sid.txt。
 * 防火墙出站拦截规则也在 provisioning 建（按账户 SID）。这里只查凭据文件（规则随 provisioning 保证）。
 */
export function isIsolatedProvisioned(dataRoot: string): boolean {
  try {
    const dir = path.join(dataRoot, ".sbx");
    return fs.existsSync(path.join(dir, "account.bin")) && fs.existsSync(path.join(dir, "sid.txt"));
  } catch {
    return false;
  }
}

/** 档位判定结果（decideSandboxMode 的输出；probeSandbox 负责跑探针，判定在这里） */
export interface SandboxDecision {
  mode: SandboxMode;
  /** 与 SandboxVerdict.launchVerified 同义：这次真起过进程（AppContainer 或 restricted 都算） */
  launchVerified: boolean;
  /** 严格语义：真能在 AppContainer 里执行（当前恒 false，见 APPCONTAINER_LAUNCH_IMPLEMENTED） */
  appContainerVerified: boolean;
  restrictedVerified: boolean;
  reason: string;
  limits: SandboxVerdict["limits"];
}

/**
 * 档位判定（P0-#6 抽成纯函数，便于单测；probeSandbox 难以 mock spawnSync）。
 *
 * 输入是三个探针的结论：parsed（--probe 的 JSON）、restrictedOk（--probe-restricted
 * 真起进程实测）、acOk（--appcontainer-probe）。**探针成功 ≠ 能启动**：
 * AppContainer 启动路径未实现（APPCONTAINER_LAUNCH_IMPLEMENTED=false）时，
 * acOk 与 parsed.launchVerified 都只有诊断价值，档位如实落到 restricted / jobonly。
 *
 * 「restricted」到底是哪一档（2026-11-19 实测定论）：
 * 用 LUA_TOKEN 把进程降成**标准用户**（Administrators 变 deny-only）。实测本机：
 * node/powershell 正常跑；写 C:\Windows 拒绝访问、写入用户目录成功。
 * 所以它有**实质写隔离**（标准用户对系统盘/受保护位置无写权限，系统 ACL 自动拒），
 * fileIsolation 报 true 是诚实的——但粒度是"标准用户能写哪就写哪"，**不是"仅限工作区"**。
 * 断网仍没有（要 WFP / AppContainer）。
 */
export function decideSandboxMode(
  parsed: { provisioned?: boolean; launchVerified?: boolean; reason?: string; mode?: string },
  restrictedOk: boolean,
  acOk: boolean,
): SandboxDecision {
  // P0-#6 闸门：启动路径未实现时，探针自报的 launchVerified / acOk 一律不决定档位
  const acLaunchVerified = APPCONTAINER_LAUNCH_IMPLEMENTED && (acOk || parsed.launchVerified === true);
  // 档位优先级：AppContainer（仅工作区写+断网）> restricted（标准用户级写隔离）> jobonly
  const mode: SandboxMode = acLaunchVerified ? "appcontainer" : restrictedOk ? "restricted" : "jobonly";
  let reason: string;
  if (acLaunchVerified) {
    reason = String(parsed.reason ?? "");
  } else if (restrictedOk) {
    reason = "标准用户级隔离：进程降权到标准用户（系统盘/受保护位置写被拒），node/powershell 正常跑；但写范围是“标准用户可写处”（非仅工作区），且不断网";
  } else {
    reason = String(parsed.reason ?? "");
  }
  // P0-#6：探针通过但被降档——如实追加降档原因（诊断价值保留，静默降级等于把安全承诺悄悄作废）
  if (acOk && !acLaunchVerified) {
    reason += `${reason ? "；" : ""}AppContainer 探针通过但启动路径未实现，按 ${mode} 档执行`;
  }
  return {
    mode,
    launchVerified: acLaunchVerified || restrictedOk,
    appContainerVerified: acLaunchVerified,
    restrictedVerified: restrictedOk,
    reason,
    limits: {
      processes: 64,
      memoryMb: 2048,
      // 断网只有 AppContainer 能给（且启动路径必须已实现）
      noNetwork: acLaunchVerified,
      // 写隔离：restricted 有"标准用户级"写限制（系统盘被拒），如实 true
      fileIsolation: acLaunchVerified || restrictedOk,
    },
  };
}

/**
 * 跑一次能力探针。**同步、可能很慢**（2026-11-19 修 沙箱#14）。
 *
 * 这里的注释曾写「一次 ~10ms」，与实现严重不符：现在实际串行起 3 个子进程
 *（`--probe` 5s 上限、`--probe-restricted` 10s 真起 node、`--appcontainer-probe` 15s 真起 node），
 * 最坏可到 30s。所以**绝不能在渲染路径调用**——见 sandboxVerdictCached / warmSandboxProbe。
 *
 * 探针本身失败（文件不在 / 执行报错）时返回 mode=off 且 probed=false——
 * 「不知道」和「不支持」是两件事，混在一起会让人误判要不要去查。
 */
export function probeSandbox(opts: { appRoot?: string; timeoutMs?: number } = {}): SandboxVerdict {
  if (process.platform !== "win32") {
    return { ...OFF, reason: "非 Windows 平台：本项目的沙箱方案基于 AppContainer / Job Object，这里不适用" };
  }
  const found = candidatePaths(opts.appRoot).find((p) => fs.existsSync(p));
  if (!found) return OFF;

  const run = spawnSync(found, ["--probe"], { encoding: "utf8", timeout: opts.timeoutMs ?? 5000 });
  const stdout = String(run.stdout ?? "").trim();
  if (run.status !== 0 || !stdout.startsWith("{")) {
    return {
      mode: "off",
      provisioned: false,
      launchVerified: false,
      appContainerVerified: false, // P0-#6：探针没结论 ≠ 能在 AppContainer 里执行
      reason: `沙箱探针没能给出结论（${(run.stderr || "").trim().slice(0, 120) || `exit=${run.status}`}）——按 off 处理，不假装已隔离`,
      helperPath: found,
      probed: false,
      limits: { processes: 0, memoryMb: 0, noNetwork: false, fileIsolation: false },
    };
  }
  let parsed: { provisioned?: boolean; launchVerified?: boolean; reason?: string; mode?: string } = {};
  try {
    parsed = JSON.parse(stdout) as typeof parsed;
  } catch {
    return { ...OFF, helperPath: found, probed: false, reason: "探针输出不是 JSON" };
  }
  /**
   * 受限令牌探针（第二阶段 2026-11-19）。
   *
   * AppContainer 不可用时（内置管理员账户用不了），退而求其次用受限令牌：
   * 它**任何账户都能用**，能给"写隔离到工作区"。这里真跑一次
   * `--probe-restricted`（内部 CreateProcessAsUser 起 cmd /c exit 0），
   * 真起来才算数——launchVerified 只认这个实测。
   *
   * 诚实：restricted 只做**写限制**，不断网；断网要 WFP（第三阶段）。
   */
  const restrictedProbe = spawnSync(found, ["--probe-restricted"], {
    encoding: "utf8",
    timeout: opts.timeoutMs ?? 10_000,
  });
  let restrictedOk = false;
  try {
    const rp = JSON.parse(String(restrictedProbe.stdout ?? "").trim()) as {
      restricted?: boolean;
      launchVerified?: boolean;
    };
    restrictedOk = rp.restricted === true && rp.launchVerified === true;
  } catch {
    restrictedOk = false;
  }

  /**
   * AppContainer 真启动探测（第三阶段尝试）：
   * 用 derive 的 SID + CreateAppContainerToken 起 node。实测本机（Win10 19042 +
   * 内置管理员 -500 + 非提权）该 API 未导出 / 不可用，故 fullIsolation 会如实为 false。
   * 记录这个探测，是为了让界面/用户知道"为什么只能到标准用户级，到不了仅工作区+断网"。
   */
  const acProbe = spawnSync(found, ["--appcontainer-probe"], {
    encoding: "utf8",
    timeout: opts.timeoutMs ?? 15_000,
  });
  let appcontainerOk = false;
  try {
    const ap = JSON.parse(String(acProbe.stdout ?? "").trim()) as { appcontainer?: boolean };
    appcontainerOk = ap.appcontainer === true;
  } catch {
    appcontainerOk = false;
  }

  /**
   * P0-#6：档位判定抽成纯函数 decideSandboxMode（可直测）。三个探针照跑（诊断价值保留），
   * 但结论只作判定输入——AppContainer 启动路径未实现时如实降档，不再探针一过就报隔离。
   * 「restricted 是哪一档」的实测定论见 decideSandboxMode 头注。
   */
  const decision = decideSandboxMode(parsed, restrictedOk, appcontainerOk);
  return {
    mode: decision.mode,
    provisioned: parsed.provisioned === true,
    launchVerified: decision.launchVerified,
    // 严格字段（修 沙箱#15）：要判「是不是 AppContainer」只能看这两个，别看 launchVerified
    appContainerVerified: decision.appContainerVerified,
    restrictedVerified: decision.restrictedVerified,
    reason: decision.reason,
    helperPath: found,
    probed: true,
    limits: decision.limits,
  };
}

/**
 * 探针结果缓存（2026-11-19 修 S1：首次最长 30s 卡主线程）。
 *
 * ## 为什么必须改
 *
 * `probeSandbox` 串行 `spawnSync` 三次（--probe 5s、--probe-restricted 10s 真起 node、
 * --appcontainer-probe 15s 真起 node），最坏 30s 同步阻塞主线程。而 `sandboxVerdict()`
 * 被 `appendProgress`（刷进度卡）等渲染路径调用 → 首次派单/首条命令时应用假死半分钟。
 *
 * ## 现在三层
 *
 *  1. **内存缓存**：一次进程生命周期内只算一次。
 *  2. **磁盘缓存**：按 helper 指纹（路径+mtime+size）落 `dataRoot/sandbox-verdict.json`，
 *     下次启动直接读——正常启动 0 探测、0 阻塞。
 *  3. **`sandboxVerdictCached()`**：渲染路径专用。**绝不探测**：内存/磁盘有就用，
 *     没有就返回保守的 "还没探测"（mode=jobonly 语义但不谎报 fileIsolation），
 *     真正的探测交给启动时的 `warmSandboxProbe()` 在空闲期做。
 *
 * 诚实边界：`sandboxVerdictCached()` 在未探测时返回的 jobonly 是**保守值**（不是谎报——
 * jobonly 承诺最低，未探测时按最低承诺对用户最安全），探测完成后自动升级档位。
 */
let cached: SandboxVerdict | null = null;

const CACHE_FILE = "sandbox-verdict.json";

/** helper 指纹：路径+size+mtime，换了 helper（重编译/升级）就重新探测 */
function helperFingerprint(helperPath: string | null): string {
  if (!helperPath) return "none";
  try {
    const st = fs.statSync(helperPath);
    return `${helperPath}|${st.size}|${Math.round(st.mtimeMs)}`;
  } catch {
    return `${helperPath}|missing`;
  }
}

interface DiskCache {
  fingerprint: string;
  verdict: SandboxVerdict;
}

function cachePath(dataRoot: string): string {
  return path.join(dataRoot, CACHE_FILE);
}

/** 读磁盘缓存；指纹不符/文件坏/不存在都返回 null（不抛） */
function readDiskCache(dataRoot: string, fingerprint: string): SandboxVerdict | null {
  try {
    const raw = fs.readFileSync(cachePath(dataRoot), "utf-8");
    const parsed = JSON.parse(raw) as DiskCache;
    if (parsed?.fingerprint !== fingerprint) return null;
    const v = parsed.verdict;
    if (!v || typeof v.mode !== "string") return null;
    /**
     * P0-#6：旧版本缓存可能存着谎报的 appcontainer 档位（探针一过就报"已隔离"）。
     * 启动闸门未开时这类缓存一律作废重探——否则升级后谎言还会顺着磁盘缓存延续。
     */
    if (v.mode === "appcontainer" && !APPCONTAINER_LAUNCH_IMPLEMENTED) return null;
    return v;
  } catch {
    return null;
  }
}

function writeDiskCache(dataRoot: string, fingerprint: string, verdict: SandboxVerdict): void {
  try {
    fs.mkdirSync(dataRoot, { recursive: true });
    const payload: DiskCache = { fingerprint, verdict };
    fs.writeFileSync(cachePath(dataRoot), JSON.stringify(payload), "utf-8");
  } catch {
    /* 缓存写不进去不影响判定，只是下次还要再探 */
  }
}

/**
 * 取档位（**可能会探测**，最坏 30s）。只在明确可以阻塞的地方调
 * （启动预热、`runInSandbox` 真要用沙箱时）。渲染路径请用 `sandboxVerdictCached`。
 */
export function sandboxVerdict(appRoot?: string, dataRoot?: string): SandboxVerdict {
  if (cached) return cached;
  const found = candidatePaths(appRoot).find((p) => fs.existsSync(p)) ?? null;
  const fp = helperFingerprint(found);
  if (dataRoot) {
    const disk = readDiskCache(dataRoot, fp);
    if (disk) {
      cached = disk;
      return cached;
    }
  }
  cached = probeSandbox({ appRoot });
  if (dataRoot) writeDiskCache(dataRoot, helperFingerprint(cached.helperPath), cached);
  return cached;
}

/**
 * 渲染路径专用：**绝不探测**。
 *
 * 有内存/磁盘缓存就用；都没有时返回保守值（jobonly，且谎报项一律 false），
 * 让界面先正常渲染，等启动预热把真档位探出来后再升级。这样首单不再假死。
 */
export function sandboxVerdictCached(appRoot?: string, dataRoot?: string): SandboxVerdict {
  if (cached) return cached;
  const found = candidatePaths(appRoot).find((p) => fs.existsSync(p)) ?? null;
  const fp = helperFingerprint(found);
  if (dataRoot) {
    const disk = readDiskCache(dataRoot, fp);
    if (disk) {
      cached = disk;
      return cached;
    }
  }
  // 还没探测过：给保守值，不阻塞。注意 fileIsolation/noNetwork 一律 false（不谎报）。
  return {
    mode: found ? "jobonly" : "off",
    provisioned: false,
    launchVerified: false,
    appContainerVerified: false, // P0-#6：未探测不许暗示能进 AppContainer
    reason: "沙箱档位还没探测（启动预热中）：先按最低档运行，探测完会自动升级",
    helperPath: found,
    probed: false,
    limits: { processes: 0, memoryMb: 0, noNetwork: false, fileIsolation: false },
  };
}

/** 启动空闲期预热：把最坏 30s 的探测从"用户派单时"挪到"应用刚起来时" */
export function warmSandboxProbe(appRoot?: string, dataRoot?: string): SandboxVerdict {
  return sandboxVerdict(appRoot, dataRoot);
}

/** 测试用：清掉内存缓存（磁盘缓存保留，测试可自行清 dataRoot） */
export function resetSandboxProbe(): void {
  cached = null;
}

/**
 * 在沙箱里跑一条命令，返回 { code, stdout, stderr }。
 *
 * `mode=off` 时**不**假装：直接告诉调用方没沙箱可用，让它走原来的执行路径。
 * 这一条很关键——沙箱缺席时静默地"照跑"，等于把安全承诺悄悄作废。
 */
export async function runInSandbox(
  command: string,
  opts: {
    appRoot?: string;
    memoryMb?: number;
    processes?: number;
    timeoutMs?: number;
    cwd?: string;
    /** 子进程环境（调用方传剔除密钥 + 补 toolDirs 后的 env）；不传则继承当前进程 */
    env?: Record<string, string>;
    /** 数据目录：给磁盘缓存用（省掉重复探测） */
    dataRoot?: string;
    /**
     * 用户点「停」的信号（2026-11-19 修 C3）。
     *
     * 之前是 spawnSync：同步阻塞整条线程，abort 监听根本没机会执行——用户点停
     * 界面显示已停，命令还在跑，最长等到 timeout。改成 spawn + 这里真杀进程。
     */
    signal?: AbortSignal;
    /** 小 E：出站限速缓解（非断网）——置位时 helper 加 --throttle-net（Job class 32，1B/s）。仅未授权网络的单 */
    throttleNetwork?: boolean;
  } = {},
): Promise<{
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  reason?: string;
  /**
   * 命令是否**真的被执行过**（2026-11-19 修 C4）。
   *
   * 区分三种失败，避免"有副作用命令被重跑"：
   *  - started=false：helper 根本没起来（档位 off / 缺 helper / CreateProcess 失败）
   *    → 调用方可安全降级到 execa 重跑（命令没执行过，不会重复副作用）。
   *  - started=true + timedOut=true：命令跑了但超时被杀 → **绝不能重跑**，返回超时结果。
   *  - started=true + 超 buffer：命令跑了、输出太大 → 也不能重跑，截断返回。
   */
  started: boolean;
  timedOut?: boolean;
  /** 被用户「停」中止（2026-11-19 C3）：调用方应直接返回"已停止"，不要降级重跑 */
  aborted?: boolean;
}> {
  const v = sandboxVerdict(opts.appRoot, opts.dataRoot);
  // 大 E（2026-11-23）：未授权网络 + provisioning 就绪 → isolated 档（专用沙箱账户 + 防火墙真断网）。
  // 密码 helper 内部 DPAPI 解密不走 argv；授权网络的单不走本档。isolated 独立于 restricted/jobonly 判定。
  const isolated =
    opts.throttleNetwork === true && !!opts.dataRoot && !!v.helperPath && isIsolatedProvisioned(opts.dataRoot);
  if (!isolated && (v.mode === "off" || !v.helperPath)) {
    return { ok: false, code: null, stdout: "", stderr: "", reason: v.reason, started: false };
  }
  /**
   * 按档位选子命令：
   *  - restricted：`--restricted-shell`（受限令牌，写隔离）
   *  - jobonly：`--shell`（只有资源上限，无隔离）
   *  - appcontainer：当前不可达（P0-#6：APPCONTAINER_LAUNCH_IMPLEMENTED=false，
   *    判定层已闸住）。将来实现启动路径时，这里必须接真正的 AppContainer 子命令，
   *    不许继续走 --shell 冒充隔离。
   */
  const sub = isolated ? "--isolated-shell" : v.mode === "restricted" ? "--restricted-shell" : "--shell";
  const args = [
    sub,
    ...(isolated ? ["--data-root", opts.dataRoot!, ...(opts.cwd ? ["--workspace", opts.cwd] : [])] : []),
    "--memory-mb",
    String(opts.memoryMb ?? (isolated ? 2048 : v.limits.memoryMb)),
    "--processes",
    String(opts.processes ?? (isolated ? 64 : v.limits.processes)),
    // 小 E：限速缓解标志放在 -- 之前（helper 在限制参数区解析）；非断网，见 sandbox-plan.md §6.3
    ...(!isolated && opts.throttleNetwork ? ["--throttle-net"] : []),
    "--",
    command,
  ];
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const MAX_BUF = 12 * 1024 * 1024;
  return await new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let overflow = false;
    let timedOut = false;
    let aborted = false;
    let settled = false;
    const child = spawn(v.helperPath!, args, {
      cwd: opts.cwd,
      ...(opts.env ? { env: opts.env } : {}),
      windowsHide: true,
    });
    /** 收尾：只 resolve 一次，清掉定时器与 abort 监听 */
    const finish = (code: number | null, reason?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (opts.signal) opts.signal.removeEventListener("abort", onAbort);
      const started = !!stdout || !!stderr || code !== null || aborted || timedOut || overflow;
      resolve({
        ok: code === 0,
        code,
        stdout,
        stderr,
        ...(reason ? { reason: reason.slice(0, 200) } : {}),
        started,
        timedOut,
        aborted,
      });
    };
    const kill = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* 已退出 */
      }
    };
    const onAbort = () => {
      aborted = true;
      kill();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    (timer as { unref?: () => void }).unref?.();
    if (opts.signal) {
      if (opts.signal.aborted) {
        aborted = true;
        kill();
      } else {
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }
    }
    child.stdout?.on("data", (b: Buffer) => {
      if (stdout.length + b.length > MAX_BUF) {
        overflow = true;
        stdout += b.toString("utf8").slice(0, Math.max(0, MAX_BUF - stdout.length));
        kill();
        return;
      }
      stdout += b.toString("utf8");
    });
    child.stderr?.on("data", (b: Buffer) => {
      if (stderr.length + b.length > MAX_BUF) {
        overflow = true;
        stderr += b.toString("utf8").slice(0, Math.max(0, MAX_BUF - stderr.length));
        kill();
        return;
      }
      stderr += b.toString("utf8");
    });
    child.on("error", (err) => {
      // helper 起不来（ENOENT 等）：命令没执行过，可安全降级
      finish(null, `沙箱 helper 启动失败：${String((err as Error).message ?? err)}`);
    });
    child.on("close", (code) => {
      finish(code ?? null, overflow ? "输出超过上限，已截断" : undefined);
    });
  });
}
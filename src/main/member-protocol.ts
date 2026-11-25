/**
 * 成员执行子进程协议（P1-#10，2026-11-22）：成员循环出主进程。
 *
 * 事故背景：成员工具循环跑在 Electron 主进程，Toolkit 同步 fs + 高频快照全量读盘，
 * 4 成员并行时界面卡顿是结构性的（kernel 注释自记「界面未响应」事故）。
 *
 * 方案：**零逻辑移植**——子进程（ELECTRON_RUN_AS_NODE，L1 worker 同款形状）直接跑
 * dist/main/member-runner.js 的 runMemberTask；回调走 NDJSON IPC（rpc-lines 同款帧）。
 * office/browser/kb/apps 单例桥**留在主进程**，子进程经 RPC 代理调用（凭据不出主进程）。
 *
 * 安全网（如实）：
 *  - 测试注入 chatFn / NODE_TEST_CONTEXT / LYNN_MEMBER_INPROC=1 → 进程内（旧路径原样）；
 *  - worker spawn/启动失败 → 记日志降级进程内，质量不降、不静默。
 *
 *  live 授权边界（如实）：readRoots/writableRoots/outbound 在子进程是缓存值，
 *  主进程在 applyRoots / network 授权变化 / inbox 补指示时推送刷新——
 *  不再是「每次读时现取」，但授权变更点都有推送，中途补授权下一轮生效。
 */

/** 主进程 → 子进程 */
export type MemberWorkerOut =
  | { t: "run"; input: WorkerMemberInput }
  | { t: "reply"; callId: number; ok: boolean; value?: unknown; error?: string }
  | { t: "abort" }
  | { t: "inbox"; notes: string[] }
  | { t: "env"; readRoots?: string[]; writableRoots?: string[]; outboundAllowed?: boolean };

/** 子进程 → 主进程 */
export type MemberWorkerIn =
  | { t: "ready" }
  | { t: "event"; ev: { kind: "tool" | "tool-start" | "note" | "turn"; text: string; progress?: number } }
  | { t: "audit"; ev: { kind: string; command: string; why?: string; cwd: string } }
  | { t: "toolcall"; ev: { name: string; args: string; outcome: string; ok: boolean; ms: number } }
  | { t: "beforewrite"; rel: string; full: string; existed: boolean }
  | { t: "degraded"; reason: string }
  | { t: "rpc"; callId: number; method: string; args: unknown[] }
  | { t: "done"; result: unknown }
  | { t: "fatal"; error: string };

/**
 * 可序列化成员输入：MemberRunInput 的平铺字段 + 初始环境快照。
 * 函数依赖（readRoots/onBeforeCommand/bridges…）不进这里——由 IPC 承担。
 * apiKey 只经进程内存 IPC 传递，不落盘（与 Pi worker 的 env 传递同信任边界）。
 */
export interface WorkerMemberInput {
  profile: unknown;
  brief: string;
  deadline?: string;
  tools: readonly string[];
  maxTurns?: number;
  budgetMinutes?: number;
  forbidden?: string[];
  priority?: string;
  mode?: "execute" | "explore";
  /** 完成标准（契约 v2）：成员逐条交 checkId/pass/evidence */
  acceptance?: string[];
  lessons?: unknown[];
  focus?: string[];
  workdir: string;
  taskId?: string;
  dataRoot?: string;
  /** 运行 journal（P1，2026-11-26）：每轮追加，worker 崩溃时宿主据此兜底 */
  journalPath?: string;
  /** 墙钟硬截止（P1，2026-11-26）：短任务默认开；长任务默认只软提醒 */
  hardDeadline?: boolean;
  /** 硬截止后的收尾宽限（毫秒；缺省 90s） */
  graceMs?: number;
  projectName?: string;
  scratchDir?: string;
  model: { baseUrl: string; apiKey: string; model: string };
  runStartedAt?: number;
  skills?: unknown[];
  writingRules?: string;
  lazyTools?: boolean;
  /** 初始授权快照（后续经 env 推送刷新） */
  readRoots: string[];
  writableRoots: string[];
  outboundAllowed: boolean;
  /** 命令沙箱档位快照；null = 不启用沙箱（直接 execa） */
  sandboxVerdict: { mode: string; helperPath: string | null } | null;
  /** 小 E：未授权 network 时出站限速缓解（非断网） */
  throttleNetwork?: boolean;
  /** 桥存在性：true 的子进程建 RPC 代理，false 的工具如实报「未装配」 */
  bridges: { office: boolean; browser: boolean; kb: boolean; apps: boolean };
}

/** RPC 方法名（子进程 → 主进程）：审批/发言/单例桥 */
export const MEMBER_RPC_METHODS = [
  "beforeCommand",
  "message",
  "permission.request",
  "office.read",
  "office.write",
  "browser.navigate",
  "browser.snapshot",
  "browser.click",
  "browser.fill",
  "browser.extract",
  "browser.close",
  "kb.add",
  "apps.request",
  "apps.ssh",
] as const;

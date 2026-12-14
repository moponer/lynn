import * as fs from "node:fs";
import { renameWithRetry } from "./fs-atomic";
import * as path from "node:path";
import type { TaskStatus } from "../shared/contract";
import type { Root } from "./roots";
import type { EvidencePolicy, TaskScale } from "./task-scale";
import type { StagePlan } from "./stage-plan";
import type { TaskRunState } from "./run-state";

/**
 * 工单实体（计划书 §4.8 / §4.10.4 / §4.10.5）。
 *
 * 这是界面唯一可信的来源：`status` 是**权威字段**（不是渲染时推的），
 * `version` 做乐观并发，`parent_id` 单亲 + 防环，`evidence` 是进审查的准入依据。
 *
 * 存储：`<dataRoot>/tasks/<id>/task.json`（一任务一目录；artifacts/ 由任务卷宗使用）。
 * 写入一律「临时文件 + rename」，避免半截文件；版本不符直接拒绝，不覆盖别人的写。
 */

export interface EvidenceRef {
  id: string;
  kind: "command" | "file" | "test" | "snapshot" | "artifact";
  label: string;
  /** 可点开验证的对象：文件路径 / 命令 / URL */
  ref?: string;
  /** 由调用方验证过（文件存在 / 命令可复跑 / 快照可取） */
  verified: boolean;
  at: string;
}

export interface ApprovalRecord {
  by: string;
  action: "approve" | "reject";
  at: string;
  note?: string;
}

/**
 * 任务工作区（2026-11-10 工作区模型）：
 *  - project：在用户项目里干活（root = 会话主根），生成物进 deliverables
 *  - sandbox：不碰用户项目（root = tasks/<id>/workspace），删起来干净
 * scratch 永远在数据根内，可被清理；deliverables 是交付物，永不被自动删。
 */
export interface TaskWorkspaceRecord {
  mode: "project" | "sandbox";
  root: string;
  /** 生成物目录（项目模式在项目内 deliverables/<taskId>/，沙箱模式在 workspace/deliverables/） */
  deliverablesDir?: string;
  /** 过程文件目录（永远在数据根内） */
  scratchDir?: string;
  /** 任务级附加根（用户在这张单上追加的只读/可写目录） */
  roots?: Root[];
}

/** 验收固化的交付物（task.json 里的权威清单） */
export interface DeliverableRef {
  /** 交付时相对工作区的路径 */
  path: string;
  /** 卷宗内副本（artifacts/x）或外部绝对路径（超阈值/只读根证据只登记引用） */
  ref: string;
  bytes?: number;
  at: string;
}

export interface TaskRecord {
  id: string;
  title: string;
  teamId: string;
  status: TaskStatus;
  /** 乐观并发版本，从 1 起 */
  version: number;
  /** 单亲；拆解出的子任务挂父工单 */
  parentId: string | null;
  member?: string;
  evidence: EvidenceRef[];
  /** 打回轮次（同一条问题反复回炉的计数） */
  rejectRounds: number;
  rejectLimit: number;
  /** 用户的显式拍板记录（→ done 的必要条件） */
  approvals: ApprovalRecord[];
  /**
   * 这张单由谁验收：
   *   lynn —— 派给团队成员的活，风铃自己验（不合格就打回重做，她 accept 即归档）
   *   user —— 风铃交付给你的最终结果，只有你能拍板（§4.10.5 只对这一级生效）
   * 缺省按 user 处理：老单与风铃自己干的活都走用户终审，不会因为新字段被偷偷归档。
   */
  reviewer?: "lynn" | "user";
  createdAt: string;
  updatedAt: string;
  /** 这一段的 Pi session（追溯用，§4.10.7） */
  sessionId?: string;
  /**
   * 这张单是在哪个会话（线程）里派的。
   * 有了它，换到新会话后旧工单的"往来"才读得回来，也能回答"这单从哪来"。
   */
  threadId?: string;
  /**
   * 本单的只读授权目录（用户显式授予）：读可以在这些目录里，写永远只能在工作区。
   * 审查外部项目靠它，且授权只由用户发起（模型不能自我扩权）。
   */
  readRoots?: string[];
  /**
   * 成员的读写工作区（= 派单时会话的工作区 / 项目目录）。
   * 开发类任务要能真改代码，所以这里**可写**；删除类命令另走用户审批。
   * 没记过就退回 `<dataRoot>/tasks/<id>/workspace/`（老单）。
   */
  workspaceRoot?: string;
  /** 任务工作区的新形态（2026-11-10）；缺省时由 workspaceRoot 推导（老单） */
  workspace?: TaskWorkspaceRecord;
  /**
   * 派单时所在的项目名（2026-11-12，冻结快照）。
   * 契约卡上写「项目 · 名字」——用户翻旧单也知道这单当初动的是哪个项目，
   * 即使那个项目后来改名或这个群被删了。
   */
  projectName?: string;
  /** 验收固化的交付物清单（与证据分开；交付物永久保留） */
  deliverables?: DeliverableRef[];
  /**
   * 为什么停在当前状态（人话）。blocked 有四种成因——用户手动停机、成员没交回报、
   * 打回 3 轮、进程重启对账——界面上不能再一律显示"连续两个节点没有新证据"。
   */
  statusNote?: string;
  /**
   * 卡住的成因（机读）。statusNote 是给人看的一句话，这里是给统计/筛选/巡检分桶用的：
   * 只有分开才知道"是系统崩了"还是"用户自己停的"还是"质量不达标"，不能一锅算"卡住 N"。
   * 离开 blocked 时清空，避免陈旧的成因跟着工单走。
   */
  blockedReason?:
    | "user_stop"
    | "no_report"
    | "reject_limit"
    | "same_blocker"
    | "reconcile"
    | "crash"
    /** 成员自己报【受阻】/【缺上下文】（2026-11-22）：待风铃补料/重派/关单，不是验收对象 */
    | "member_stuck"
    /** 执行/模型端点故障（2026-11-25）：成员根本没跑起来（426/429/401），非成员能力问题，勿打回 */
    | "model_error"
    /** 墙钟硬截止（P1，2026-11-26）：到点+宽限仍未收尾，已保留最后结论与已写文件 */
    | "timeout";
  /**
   * 执行层统一状态（2026-11-24）：phase/attempt/最近回报/事实账本/交付物。
   * status 仍是业务权威；run 是"这次执行走到哪"的唯一投影，重派与重启恢复都读它。
   */
  run?: TaskRunState;
  /**
   * 证据策略（2026-11-11）：
   * - optional（缺省）：无证据也能进审查/归档，只标注「无证据回报」——避免小任务被证据卡死；
   * - required：关键任务（审计/对账/安全/可复跑）仍强制 ≥1 项已验证证据。
   */
  evidencePolicy?: EvidencePolicy;
  /**
   * 派单时的简报原文（2026-11-12 群聊模式落库）。
   * 判卷口径在派单那一刻就冻结——不然成员事后拿不出"我按当时的标准做的"的证据，
   * 因为标准根本没存下来。存在单上后，群里右键成员就能看到"他被要求做什么"。
   */
  brief?: string;
  /** 派单时的完成标准（冻结版） */
  acceptance?: string[];
  /**
   * 本次禁区（法，2026-11-12 借 leader 的"法与情报分家"）：
   * 点名不许做的事，违反即不合格。与档案里的通用边界分开——档案是岗位说明书，
   * 禁区是这次任务的硬红线（不许 skip 测试、不许 mock 被测对象…）。
   */
  forbidden?: string[];
  /** 取舍口径：冲突时保什么（如"算得对 > 做得全 > 做得快"） */
  priority?: string;
  /** 任务型态：execute=要有产物；explore=要结论与依据（调研/选型） */
  mode?: "execute" | "explore";
  /**
   * 本单的联网授权（2026-11-17 P5-1）。
   *
   * 默认**没有**这个字段 = 不给网。要联网（npm/pip/git clone、脚本抓数据）必须**按单**放行，
   * 且必须写明谁批的——这不是「权限档」那种全局开关，因为一张单要联网不代表下一张也要。
   *
   * 为什么要落盘而不是只看命令：出站闸原先是对命令字符串做正则（curl/wget/https://），
   * 脚本内联的 `node -e fetch(...)` 完全绕得过去。按单记录 + 进程级拦截才堵得住，
   * 而进程级拦截（AppContainer）需要知道「这一单该不该给网」——就是这里。
   */
  network?: {
    granted: boolean;
    /** 谁批的：user（用户在契约上点）/ lynn（风铃按自己的判断档位）*/
    by: "user" | "lynn";
    at: string;
    /** 放的什么网（写进审计，回查时知道当初为什么给） */
    reason?: string;
  };
  /**
   * 任务规模（派单时按简报与判据数判定，2026-11-15 落盘）。
   * 用途：小任务的验收不再另起验收员（不值一次完整执行），由风铃看核对清单拍板。
   * 存单上是因为"规模"是判卷时的事实，不能等验收时再按当前上下文重算。
   */
  scale?: TaskScale;
  /**
   * 阶段账（2026-11-15 接入内核）：阶段进度由代码持有，不放在模型上下文里。
   * 上下文压缩、换会话、重开单都抹不掉它——这正是「顺序混乱 / 反复重派」的根治点。
   */
  stagePlan?: StagePlan;
  /**
   * 本轮只重做这些未过判据（打回时写入，重派时带进成员简报）。
   * 没有它，打回就变成"再改改"——成员不知道改哪、把已过的部分推翻重做。
   */
  reworkFocus?: { round: number; items: string[]; at: string };
  /**
   * 卡点指纹（2026-11-20 P2）：同一失败点连续出现两次 → 禁止再返工。
   * 只留最近 6 条；sig 是去掉编号/路径差异后的稳定文本，避免"同一堵墙换个说法"逃过。
   */
  blockerHistory?: { sig: string; at: string }[];
  /**
   * 自动延长次数（2026-12-07）：成员轮次/预算用尽但已有进展时，内核自动加轮次续跑。
   * 记在这里是为了"有进展就续、连续续不动才换人"，而不是一用尽就停下来问用户。
   */
  autoExtends?: number;
  /** 换策略次数（2026-12-07）：成员受阻时自动换人/换做法，连续换不动才升级 */
  strategySwitches?: number;
  /**
   * 进度账本出牌计数（2026-12-13）：记 research/raise_budget/replan/change_tools 这类
   * 没有独立计数字段的牌，避免它们因"永远未用过"而反复触发。autoExtends/strategySwitches
   * 仍分别记 continue/swap_member，与本字段合并成完整牌面账本（见 kernel.applyLedgerForFailure）。
   */
  ledgerMoves?: Partial<Record<"research" | "raise_budget" | "replan" | "change_tools", number>>;
  /**
   * 作战计划（2026-12-13）：多步目标派单前由独立规划员产出，落盘外置（进度账本判"偏不偏"读它）。
   * 类型见 battle-plan.ts；空 = 本单没有作战计划（单步任务/规划关闭）。
   */
  battlePlan?: import("./battle-plan").BattlePlan;
  /**
   * 派单时的 git 基线（2026-12-07）：验收只判「本轮改了什么」。
   * 实机教训：成员被判「只允许两项改动，但 git 有 89 行改动」——那 89 行是前几轮积压的，
   * 拿工作区总状态当判据，等于让每一单都替历史背锅。
   */
  gitBaseline?: { head: string; dirty: string[]; at: string };
  /**
   * 派单时的产物目录快照（相对路径|大小，2026-12-08）：自动认领只补「派单之后新出现/变大」的文件。
   * 实机教训：只读复核单被自动认领塞进上一单遗留的 deliverables/portable/desktop-client.exe，
   * 顾问据此判「会返工」，白烧一整轮重做（174s / 308K token）。交付箱里早就有的旧安装包
   * 不该算成这一单的产物——用快照把"派单前就存在且没变"的排除掉。
   */
  outputSnapshot?: { path: string; size: number }[];
}

export class TaskConflictError extends Error {
  constructor(
    readonly id: string,
    readonly expected: number,
    readonly actual: number,
  ) {
    super(`工单 ${id} 版本冲突：期望 v${expected}，实际 v${actual}。读最新 → 对账 → 重试一次（不循环）`);
    this.name = "TaskConflictError";
  }
}

export class TaskRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TaskRuleError";
  }
}

/** 合法迁移（§4.10.4 七态）。其余一律拒绝。 */
const LEGAL: Record<TaskStatus, TaskStatus[]> = {
  backlog: ["todo", "canceled", "blocked"],
  todo: ["in_progress", "canceled", "blocked"],
  in_progress: ["in_review", "blocked", "canceled"],
  in_review: ["done", "in_progress", "blocked", "canceled"],
  blocked: ["in_progress", "todo", "canceled"],
  /* 归档可被用户重开：风铃代验可能判错，锁死的单用户收不了场，所以留这条唯一退路 */
  done: ["in_progress"],
  canceled: [],
};

export const TASK_STATUSES: TaskStatus[] = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "blocked",
  "done",
  "canceled",
];

let seq = 0;
function evId(): string {
  seq += 1;
  return `ev-${Date.now().toString(36)}-${seq}`;
}

export class TaskStore {
  /**
   * `onChange`：工单落盘后的回调（2026-11-11）。Kernel 用它做事件驱动心跳——
   * 工单状态一变就评估一次，不用等分钟级定时器；测试里不传，行为不变。
   */
  constructor(readonly dataRoot: string, private readonly hooks?: { onChange?: () => void }) {}

  /**
   * 列表缓存（2026-11-16 实机「Lynn 未响应」）：
   * 一次 session.snapshot 里 buildBoard 要读全量工单好几遍（团队×成员、台账、兜底），
   * 每个工具事件又都会触发一次快照——几十张单 × 每份 task.json 全量 JSON.parse，
   * 主进程被同步 IO 占住，窗口就没响应了。
   *
   * 只缓存很短的时间窗口（同一次渲染/同一批事件复用），任何写操作立刻失效：
   * 写 → 清缓存 → 下一次读一定是新的，不会出现"刚改完界面还是旧的"。
   */
  private listCache: { at: number; stamp: number; recs: TaskRecord[] } | null = null;
  private static readonly LIST_TTL_MS = 250;
  /**
   * 按数据根记的**写入代数**（单调递增）：TaskStore 可能有不止一个实例
   * （内核一个，壳层/测试各一个），写操作必须让所有实例的缓存一起失效——
   * 否则 A 实例删了一张单，B 实例还在拿旧列表说"有未收的单"。
   * 用代数而不是时间：同一毫秒里"写-读"也不会撞上旧缓存。
   */
  private static readonly WRITE_STAMP = new Map<string, number>();

  /** 写盘 / 删单 / 归档之后必须调用：缓存不失效比没有缓存更糟 */
  private invalidateList(): void {
    this.listCache = null;
    TaskStore.WRITE_STAMP.set(this.dataRoot, (TaskStore.WRITE_STAMP.get(this.dataRoot) ?? 0) + 1);
  }

  private dir(id: string): string {
    return path.join(this.dataRoot, "tasks", id);
  }

  private file(id: string): string {
    return path.join(this.dir(id), "task.json");
  }

  private write(rec: TaskRecord): void {
    const dir = this.dir(rec.id);
    fs.mkdirSync(path.join(dir, "artifacts"), { recursive: true });
    const tmp = path.join(dir, "task.json.tmp");
    fs.writeFileSync(tmp, JSON.stringify(rec, null, 2), "utf-8");
    renameWithRetry(tmp, this.file(rec.id));
    // 落盘后通知（Kernel 用来做秒级事件心跳；测试不传则完全无副作用）
    this.invalidateList();
    this.hooks?.onChange?.();
  }

  get(id: string): TaskRecord | null {
    const f = this.file(id);
    if (!fs.existsSync(f)) return null;
    return JSON.parse(fs.readFileSync(f, "utf-8")) as TaskRecord;
  }

  list(): TaskRecord[] {
    const now = Date.now();
    const stamp = TaskStore.WRITE_STAMP.get(this.dataRoot) ?? 0;
    if (this.listCache && this.listCache.stamp === stamp && now - this.listCache.at < TaskStore.LIST_TTL_MS) {
      return this.listCache.recs;
    }
    const dir = path.join(this.dataRoot, "tasks");
    if (!fs.existsSync(dir)) return [];
    const recs = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("_"))
      .map((d) => this.get(d.name))
      .filter((r): r is TaskRecord => r !== null)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    this.listCache = { at: now, stamp, recs };
    return recs;
  }

  /**
   * 归档：已完成/已取消且超过 N 天没动静的工单，整目录移进 `tasks/_archive/`。
   * 从台账消失但仍可搜（目录与卷宗原样保留，不删）。
   */
  archiveOld(olderThanDays = 14, now = Date.now()): string[] {
    const tasksDir = path.join(this.dataRoot, "tasks");
    if (!fs.existsSync(tasksDir)) return [];
    const archiveDir = path.join(tasksDir, "_archive");
    const moved: string[] = [];
    for (const entry of fs.readdirSync(tasksDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith("_")) continue;
      const rec = this.get(entry.name);
      if (!rec) continue;
      if (rec.status !== "done" && rec.status !== "canceled") continue;
      const ageDays = (now - Date.parse(rec.updatedAt)) / 86_400_000;
      if (ageDays < olderThanDays) continue;
      fs.mkdirSync(archiveDir, { recursive: true });
      fs.renameSync(path.join(tasksDir, entry.name), path.join(archiveDir, entry.name));
      moved.push(entry.name);
    }
    if (moved.length) this.invalidateList();
    return moved;
  }

  /**
   * 从台账彻底删掉一张单：`tasks/<id>/` 整目录（task.json + 卷宗 + artifacts + 工作区）一起删。
   * 不可恢复——界面必须二次确认；执行中的单不许删（先停成员）。
   */
  remove(id: string): void {
    const rec = this.mustGet(id);
    if (rec.status === "in_progress") {
      throw new TaskRuleError("这张单还在执行中：先停成员，再取消或删除");
    }
    try {
      // Windows 上刚写过的文件常被短暂占用（EBUSY/EPERM）：给几次重试，别让用户点一次失败一次
      fs.rmSync(this.dir(id), { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "";
      throw new TaskRuleError(
        /EBUSY|EPERM|ENOTEMPTY/.test(code)
          ? `删除失败：${id} 的目录被占用（可能成员刚写过文件）。等两秒再试，或先「取消」这张单。`
          : `删除失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
    this.invalidateList();
  }

  /** 归档带里的工单（界面「归档带」用；只读） */
  archived(): TaskRecord[] {
    const dir = path.join(this.dataRoot, "tasks", "_archive");
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => {
        const f = path.join(dir, d.name, "task.json");
        return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, "utf-8")) as TaskRecord) : null;
      })
      .filter((r): r is TaskRecord => r !== null);
  }

  /** 建立工单：状态从 backlog 起，版本 1。父子关系在建单时定，之后不可改（单亲） */
  create(input: {
    id: string;
    title: string;
    teamId: string;
    parentId?: string;
    member?: string;
    threadId?: string;
    workspaceRoot?: string;
    workspace?: TaskWorkspaceRecord;
    evidencePolicy?: EvidencePolicy;
    /** 本单的联网授权（P5-1）：缺省不写 = 不给网 */
    network?: TaskRecord["network"];
    /** 派单简报原文（判卷口径冻结在单上，2026-11-12） */
    brief?: string;
    /** 派单时的完成标准（冻结版） */
    acceptance?: string[];
    /** 本次禁区（法） */
    forbidden?: string[];
    /** 取舍口径 */
    priority?: string;
    /** 任务型态 */
    mode?: "execute" | "explore";
    /** 任务规模（小任务不另起验收员） */
    scale?: TaskScale;
    /** 派单时所在的项目名（冻结快照，2026-11-12） */
    projectName?: string;
  }): TaskRecord {
    if (this.get(input.id)) throw new TaskRuleError(`工单已存在: ${input.id}`);
    if (input.parentId) {
      const parent = this.get(input.parentId);
      if (!parent) throw new TaskRuleError(`父工单不存在: ${input.parentId}`);
      // parent 链不允许回到自己（新建时 id 不可能已在链上，但保留防御）
      this.assertNoCycle(input.id, input.parentId);
    }
    const now = new Date().toISOString();
    const rec: TaskRecord = {
      id: input.id,
      title: input.title,
      teamId: input.teamId,
      status: "backlog",
      version: 1,
      parentId: input.parentId ?? null,
      member: input.member,
      evidence: [],
      rejectRounds: 0,
      rejectLimit: 3,
      approvals: [],
      createdAt: now,
      updatedAt: now,
      threadId: input.threadId,
      workspaceRoot: input.workspaceRoot ?? input.workspace?.root,
      ...(input.workspace ? { workspace: input.workspace } : {}),
      ...(input.evidencePolicy ? { evidencePolicy: input.evidencePolicy } : {}),
      ...(input.network ? { network: input.network } : {}),
      ...(input.brief ? { brief: input.brief } : {}),
      ...(input.acceptance?.length ? { acceptance: input.acceptance } : {}),
      ...(input.forbidden?.length ? { forbidden: input.forbidden } : {}),
      ...(input.priority ? { priority: input.priority } : {}),
      ...(input.mode ? { mode: input.mode } : {}),
      ...(input.scale ? { scale: input.scale } : {}),
      ...(input.projectName ? { projectName: input.projectName } : {}),
    };
    this.write(rec);
    return rec;
  }

  /** 条件写：expectedVersion 不符即拒绝（乐观并发，不覆盖别人的写） */
  private commit(rec: TaskRecord, expectedVersion?: number): TaskRecord {
    if (expectedVersion !== undefined && rec.version !== expectedVersion) {
      // rec 已是磁盘最新；调用方拿旧版本写
      throw new TaskConflictError(rec.id, expectedVersion, rec.version);
    }
    rec.version += 1;
    rec.updatedAt = new Date().toISOString();
    this.write(rec);
    return rec;
  }

  private mustGet(id: string): TaskRecord {
    const rec = this.get(id);
    if (!rec) throw new TaskRuleError(`工单不存在: ${id}`);
    return rec;
  }

  private assertNoCycle(id: string, parentId: string | null): void {
    let cur: string | null = parentId;
    const seen = new Set<string>([id]);
    while (cur) {
      if (seen.has(cur)) throw new TaskRuleError(`父子关系成环：${id} → ${parentId}`);
      seen.add(cur);
      cur = this.get(cur)?.parentId ?? null;
    }
  }

  /**
   * 状态迁移（唯一入口）。三类前置校验钉在这里（§4.10.5）：
   *  - → in_review：必须已有 ≥1 项**已验证**证据；
   *  - → done：必须有用户的显式拍板记录；
   *  - 打回：走 reject()，轮次 +1，满 3 轮强制升级（转 blocked）。
   */
  transition(
    id: string,
    to: TaskStatus,
    opts: {
      expectedVersion?: number;
      member?: string;
      sessionId?: string;
      threadId?: string;
      /** 这次迁移的人话原因（界面按它区分"卡住"的成因），写进 TaskRecord.statusNote */
      note?: string;
      /** 迁移到 blocked 时的机读成因（统计/巡检分桶用）；离开 blocked 时自动清空 */
      blockedReason?: TaskRecord["blockedReason"];
    } = {},
  ): TaskRecord {
    const rec = this.mustGet(id);
    if (opts.expectedVersion !== undefined && rec.version !== opts.expectedVersion) {
      throw new TaskConflictError(id, opts.expectedVersion, rec.version);
    }
    if (rec.status === to) return rec;
    if (!LEGAL[rec.status].includes(to)) {
      throw new TaskRuleError(`不允许的迁移：${rec.status} → ${to}（七态见 §4.10.4）`);
    }
    // 证据策略（2026-11-11）：只有关键任务强制；普通任务无证据也能进审查，
    // 由界面标注「无证据回报」，不再因为缺一项证据把整张单堵死在执行中。
    if (to === "in_review" && rec.evidencePolicy === "required") {
      const ok = rec.evidence.filter((e) => e.verified);
      if (ok.length === 0) throw new TaskRuleError("关键任务进审查前必须附 ≥1 项已验证证据（审计/对账/安全类，§4.10.5）");
    }
    if (to === "done") {
      if (!rec.approvals.some((a) => a.action === "approve")) {
        throw new TaskRuleError("进归档前必须有用户的显式拍板记录（§4.10.5）");
      }
    }
    rec.status = to;
    // 卡住成因只在 blocked 上成立；一经离开就清掉，避免旧成因挂在新状态上被误统计
    if (to === "blocked") {
      if (opts.blockedReason) rec.blockedReason = opts.blockedReason;
    } else {
      rec.blockedReason = undefined;
    }
    if (opts.note) rec.statusNote = opts.note;
    if (opts.member) rec.member = opts.member;
    if (opts.sessionId) rec.sessionId = opts.sessionId;
    if (opts.threadId) rec.threadId = opts.threadId;
    return this.commit(rec);
  }

  /** 记这张单的读写工作区（派单时定；老单在首次开工时补记） */
  setWorkspaceRoot(id: string, root: string): TaskRecord {
    const rec = this.mustGet(id);
    if (rec.workspaceRoot === root) return rec;
    rec.workspaceRoot = path.resolve(root);
    return this.commit(rec);
  }

  /** 换这张单的工作区记录（审查快照切沙箱时用；与 workspaceRoot 镜像一起写） */
  setWorkspace(id: string, ws: TaskWorkspaceRecord): TaskRecord {
    const rec = this.mustGet(id);
    const next = { ...ws, root: path.resolve(ws.root) };
    rec.workspace = next;
    rec.workspaceRoot = next.root;
    return this.commit(rec);
  }

  /** 记交付物清单（验收固化；与证据分开） */
  setDeliverables(id: string, items: DeliverableRef[]): TaskRecord {
    const rec = this.mustGet(id);
    rec.deliverables = items;
    return this.commit(rec);
  }

  /** 写执行层统一状态（2026-11-24）：phase/attempt/最近回报/事实账本/交付物 */
  setRunState(id: string, state: TaskRunState): TaskRecord {
    const rec = this.mustGet(id);
    rec.run = state;
    return this.commit(rec);
  }

  /** 设置/撤销只读授权目录（只由用户侧的授权入口调用） */
  setReadRoots(id: string, roots: string[]): TaskRecord {
    const rec = this.mustGet(id);
    rec.readRoots = roots.length ? [...new Set(roots)] : undefined;
    return this.commit(rec);
  }

  /** 调整证据策略：关键任务事后可升 required，普通任务可降 optional（不改其它状态） */
  setEvidencePolicy(id: string, policy: EvidencePolicy): TaskRecord {
    const rec = this.mustGet(id);
    if (rec.evidencePolicy === policy) return rec;
    rec.evidencePolicy = policy;
    return this.commit(rec);
  }

  /** 记 Pi session id：这个工单这一段是哪个会话跑的（§4.10.7 / 规范 §6.5） */
  setSessionId(id: string, sessionId: string): TaskRecord {
    const rec = this.mustGet(id);
    if (rec.sessionId === sessionId) return rec;
    rec.sessionId = sessionId;
    return this.commit(rec);
  }

  /** 登记证据（不迁移状态；verified 由调用方验证后传入） */
  addEvidence(
    id: string,
    ev: Omit<EvidenceRef, "id" | "at">,
    opts: { expectedVersion?: number } = {},
  ): TaskRecord {
    const rec = this.mustGet(id);
    rec.evidence.push({ ...ev, id: evId(), at: new Date().toISOString() });
    return this.commit(rec, opts.expectedVersion);
  }

  /**
   * 打回：轮次 +1；满 rejectLimit 轮时不再循环，转 blocked 并标记升级（由调用方去问用户）。
   * 返回 escalated 表示「必须升级问你」。
   */
  reject(
    id: string,
    reason: { what: string; expect: string; deadline: string; member?: string },
    opts: { expectedVersion?: number } = {},
  ): { record: TaskRecord; escalated: boolean } {
    const rec = this.mustGet(id);
    if (rec.status !== "in_review") {
      throw new TaskRuleError(`只有 in_review 可以打回，当前 ${rec.status}`);
    }
    if (!reason.what.trim() || !reason.expect.trim() || !reason.deadline.trim()) {
      throw new TaskRuleError("打回必须写清：哪里不合格 / 期望是什么 / 多久内重交（§4.10.5）");
    }
    rec.rejectRounds += 1;
    rec.approvals.push({
      by: "lynn",
      action: "reject",
      at: new Date().toISOString(),
      note: JSON.stringify(reason),
    });
    const escalated = rec.rejectRounds >= rec.rejectLimit;
    rec.status = escalated ? "blocked" : "in_progress";
    // 满额升级才叫"质量不达标卡住"；没满额是重做，成因清空
    rec.blockedReason = escalated ? "reject_limit" : undefined;
    rec.statusNote = escalated
      ? `打回 ${rec.rejectRounds} 轮仍未达标（上限 ${rec.rejectLimit}）：${reason.what}`
      : `打回第 ${rec.rejectRounds} 轮重做：${reason.what}`;
    return { record: this.commit(rec, opts.expectedVersion), escalated };
  }

  /** 用户拍板：只记审批，不改状态；随后由 transition(...,"done") 生效 */
  approve(id: string, by = "user", note?: string, opts: { expectedVersion?: number } = {}): TaskRecord {
    const rec = this.mustGet(id);
    if (rec.evidencePolicy === "required" && !rec.evidence.some((e) => e.verified)) {
      throw new TaskRuleError("关键任务无证据不能拍板归档（§4.10.5）");
    }
    rec.approvals.push({ by, action: "approve", at: new Date().toISOString(), note });
    return this.commit(rec, opts.expectedVersion);
  }

  /** 记这张单的验收人（成员单交给风铃，最终交付留给你） */
  setReviewer(id: string, reviewer: "lynn" | "user"): TaskRecord {
    const rec = this.mustGet(id);
    if (rec.reviewer === reviewer) return rec;
    rec.reviewer = reviewer;
    return this.commit(rec);
  }

  /**
   * 写回阶段账（2026-11-15）。阶段推进只走这一个入口，
   * 于是"谁在什么阶段、下一段是什么"永远只有一个答案。
   */
  setStagePlan(id: string, plan: StagePlan): TaskRecord {
    const rec = this.mustGet(id);
    rec.stagePlan = plan;
    return this.commit(rec);
  }

  /** 记下/更新作战计划（2026-12-13）：多步目标派单前规划员产出，落盘外置供方向核对读 */
  setBattlePlan(id: string, plan: import("./battle-plan").BattlePlan): TaskRecord {
    const rec = this.mustGet(id);
    rec.battlePlan = plan;
    return this.commit(rec);
  }

  /** 记下本轮打回只重做哪几条判据（重派时带进简报，别让成员把已过的部分推翻重做） */
  setReworkFocus(id: string, items: string[], round?: number): TaskRecord {
    const rec = this.mustGet(id);
    const list = items.map((x) => String(x ?? "").trim()).filter(Boolean).slice(0, 12);
    if (!list.length) {
      delete rec.reworkFocus;
      return this.commit(rec);
    }
    rec.reworkFocus = { round: round ?? rec.rejectRounds, items: list, at: new Date().toISOString() };
    return this.commit(rec);
  }

  /**
   * 记一次卡点（2026-11-20 P2）：同一 sig 连续出现时返回连续次数。
   *
   * 去重语义（2026-11-22 修）：默认 5 分钟内完全相同的 sig 只算一次——用于**风铃打回**
   * 路径（同一轮里成员报受阻 + 风铃打回会各记一笔，不能算两轮）。
   * 但**成员自己每次回报受阻**是本轮独立的失败，必须累计——否则"重做后再次同样受阻"
   * 会因 5 分钟窗口被吞、永远触发不了"同一卡点连续 2 次就停手"（实测缺陷）。
   * 故新增 `dedupe` 开关：report 路径传 false（每次都算一次尝试），reject 路径保持 true。
   */
  noteBlocker(id: string, sig: string, at?: string, dedupe = true): { count: number; repeated: boolean } {
    const value = String(sig ?? "").trim();
    if (!value) return { count: 0, repeated: false };
    const rec = this.mustGet(id);
    const history = rec.blockerHistory ?? [];
    const last = history[history.length - 1];
    const atISO = at ?? new Date().toISOString();
    const now = Date.parse(atISO);
    const withinWindow = last && last.sig === value && now - Date.parse(last.at) < 5 * 60_000;
    // dedupe=true 时，窗口内同 sig 视为同一轮；dedupe=false（成员受阻）时每次都记一次尝试
    if (!(dedupe && withinWindow)) {
      history.push({ sig: value, at: atISO });
      rec.blockerHistory = history.slice(-6);
      this.commit(rec);
    }
    const list = rec.blockerHistory ?? [];
    let count = 0;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i].sig !== value) break;
      count += 1;
    }
    return { count, repeated: count >= 2 };
  }

  /** 这张单末尾连续同一卡点几次（0 = 没有卡点记录） */
  /** 自动延长计数 +1，返回新值（写盘失败就当没延过，调用方据此不续跑） */
  bumpAutoExtend(id: string): number {
    const rec = this.get(id);
    if (!rec) return 0;
    rec.autoExtends = (rec.autoExtends ?? 0) + 1;
    rec.updatedAt = new Date().toISOString();
    this.write(rec);
    return rec.autoExtends;
  }

  /** 写派单时的 git 基线（验收「本轮改动」用） */
  writeBaseline(id: string, b: { head: string; dirty: string[]; at: string }): void {
    const rec = this.get(id);
    if (!rec) return;
    rec.gitBaseline = b;
    rec.updatedAt = new Date().toISOString();
    this.write(rec);
  }

  /** 写派单时的产物目录快照（自动认领「只补本轮新增」用；只记一次，重做不覆盖） */
  writeOutputSnapshot(id: string, files: { path: string; size: number }[]): void {
    const rec = this.get(id);
    if (!rec || rec.outputSnapshot) return;
    rec.outputSnapshot = files;
    rec.updatedAt = new Date().toISOString();
    this.write(rec);
  }

  /** 换策略计数 +1，返回新值 */
  bumpStrategySwitch(id: string): number {
    const rec = this.get(id);
    if (!rec) return 0;
    rec.strategySwitches = (rec.strategySwitches ?? 0) + 1;
    rec.updatedAt = new Date().toISOString();
    this.write(rec);
    return rec.strategySwitches;
  }

  /** 进度账本出牌计数 +1（research/raise_budget/replan/change_tools），返回新值 */
  bumpLedgerMove(
    id: string,
    move: "research" | "raise_budget" | "replan" | "change_tools",
  ): number {
    const rec = this.get(id);
    if (!rec) return 0;
    rec.ledgerMoves = { ...(rec.ledgerMoves ?? {}) };
    rec.ledgerMoves[move] = (rec.ledgerMoves[move] ?? 0) + 1;
    rec.updatedAt = new Date().toISOString();
    this.write(rec);
    return rec.ledgerMoves[move] ?? 0;
  }

  blockerStreak(id: string): number {
    const rec = this.get(id);
    const list = rec?.blockerHistory ?? [];
    if (!list.length) return 0;
    const sig = list[list.length - 1].sig;
    let count = 0;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i].sig !== sig) break;
      count += 1;
    }
    return count;
  }

  /** 用户/风铃明确换了方法后再开：清掉卡点历史（只由显式动作调用） */
  clearBlockers(id: string): TaskRecord {
    const rec = this.mustGet(id);
    delete rec.blockerHistory;
    return this.commit(rec);
  }

  /** 供内核集成：没有工单就补建，并推到 in_progress（派单即开工） */
  ensureInProgress(input: {
    id: string;
    title: string;
    teamId: string;
    member?: string;
    threadId?: string;
    workspaceRoot?: string;
    /** 派单时所在的项目名（冻结快照） */
    projectName?: string;
  }): TaskRecord {
    const existing = this.get(input.id);
    if (existing) {
      // 老工单补上会话归属（派单时没记过的，下一次开工补记）
      if (input.threadId && !existing.threadId) {
        existing.threadId = input.threadId;
        this.commit(existing);
      }
      if (input.projectName && !existing.projectName) {
        existing.projectName = input.projectName;
        this.commit(existing);
      }
      if (existing.status === "backlog" || existing.status === "todo") {
        const r1 = this.transition(input.id, existing.status === "backlog" ? "todo" : "in_progress", { member: input.member });
        return r1.status === "todo" ? this.transition(input.id, "in_progress", { member: input.member }) : r1;
      }
      return existing;
    }
    const rec = this.create(input);
    this.transition(rec.id, "todo");
    return this.transition(rec.id, "in_progress", { member: input.member });
  }
}

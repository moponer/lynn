import type {
  ContextCapacity,
  Decision,
  FeedCard,
  Member,
  QueueItem,
  SessionSnapshot,
  SessionLedger,
  TaskStatus,
  TaskTrackItem,
  TurnState,
  UsageView,
} from "../../shared/contract";
import { actionOf, groupOf, type JobAction, type JobGroup } from "../../shared/task-groups";
import { normalizeFeedCards } from "../../shared/feed-clean";
import {
  MEMBER_STATE_LABEL,
  PHASE_STAGE,
  STAGE_KEYS,
  STAGE_OF,
  STAGES,
  STATUS_KEY,
  STATUS_LABEL,
} from "../../shared/lexicon";

/** 任务台数据模型：把内核的指挥板转成"图纸审查室"需要的形状（只做转译，不编造事实） */

// 词表只在 shared/lexicon.ts 定义一次；这里转出，渲染层继续从 model 取
export { PHASE_STAGE, STAGE_KEYS, STAGE_OF, STAGES, STATUS_KEY, STATUS_LABEL };

export interface DeskEvidence {
  level: "ok" | "warn" | "pending";
  title: string;
  detail: string;
  /** artifacts/ 下的相对路径（有就可点开验证） */
  ref?: string;
  verified?: boolean;
}

export interface DeskArtifact {
  name: string;
  section: string;
  head: string[];
  rows: string[][];
  foot: { text: string; warn?: boolean }[];
}

export interface DeskDiffLine {
  t: "ctx" | "add" | "del" | "hunk";
  no: number;
  text: string;
}

export interface DeskDiff {
  file: string;
  hunk: string;
  lines: DeskDiffLine[];
}

export interface DeskJob {
  id: string;
  teamId: string;
  teamName?: string;
  title: string;
  status: TaskStatus;
  statusLabel: string;
  /** 台账分组（唯一来源：shared/task-groups） */
  group: JobGroup;
  /** 这张单需要你做什么：accept / unblock / none */
  action: JobAction;
  /**
   * 阶段账摘要（2026-11-15）：走到第几段、当前段叫什么。
   * 与上面的 `stage`（回合阶段 0–5 的旧刻度）不是一回事：这个是任务自己的流程账。
   */
  flow?: { done: number; total: number; current?: string; finalized?: boolean };
  /**
   * 所属群被用户终止（2026-11-15）：单还在，但不再催任何决定。
   * 印章、待办计数、台账"等你拍板"都靠它一起闭嘴。
   */
  halted?: boolean;
  /** 验收人：lynn = 风铃自己验（不弹给你），user = 你拍板（缺省按 user） */
  reviewer?: "lynn" | "user";
  stage: number;
  member?: string;
  memberRole?: string;
  at?: string;
  statusNote: string;
  evidenceCount: number;
  evidence: DeskEvidence[];
  /** 交付物（用户要带走的东西；与证据分开，验收后永久保留） */
  deliverables?: { path: string; ref: string; bytes?: number; at?: string }[];
  artifact?: DeskArtifact;
  diff?: DeskDiff;
  version: number;
  rejections: number;
  rejectLimit: number;
  budget?: { used: number; total: number };
  budgetKind?: "money" | "tokens";
  /** 她预填的打回三要素（来自最近一次打回） */
  rejectDraft?: { what: string; expect: string; deadline: string };
  /** 最近一次汇报（四段式，真实数据） */
  report?: { conclusion: string; evidence: string; unfinished: string; decision: string };
  /** 这张单是在哪个会话里派的（换会话后回原会话读往来） */
  threadId?: string;
  /** 这张单所属的项目名（2026-11-13：交付物「查看所属」要报项目） */
  projectName?: string;
  /** 用户授予的只读目录（写仍限工作区） */
  readRoots?: string[];
  /** 成员的读写工作区（= 派单时会话的项目目录） */
  workspaceRoot?: string;
  /** 本单第几轮（卷宗派单/重做事件推导，只读） */
  round?: number;
  /** 卷宗状态时间线尾部（只读展示） */
  timeline?: { at: string; kind: string; text: string }[];
  /** 验收看板（2026-11-20）：pass / pending / blocked / n/a */
  verdict?: "pass" | "pending" | "blocked" | "n/a";
  blocker?: string;
  blockerStreak?: number;
  reworkFocus?: string[];
  guiEvidence?: string[];
}

export interface DeskMember {
  name: string;
  /** 归属团队：跨团队平铺时，同名的两个成员必须能区分 */
  teamId: string;
  teamName?: string;
  /** 这支队属于哪个群（2026-11-12）：右栏按群分家、群名可跳转 */
  teamThreadId?: string;
  role: string;
  model: string;
  /** 岗位档案里选中的头像库 id（没存的老档案按名字兜底） */
  avatarId?: string;
  /** 岗位识别色：成员头像/节点共用一个色，不按状态换色 */
  color?: string;
  status: "running" | "delivered" | "idle" | "stuck";
  statusLabel: string;
  jobId?: string;
  jobTitle?: string;
  tools: string[];
  /** 工具清单来源：assignment=本单实际授权（比模板窄），template=岗位模板（没有派单记录时） */
  toolSource: "assignment" | "template";
  turnLimit?: number;
  progress: number;
  /** 最近一步动作（进度条答不了"在干什么"） */
  lastStep?: string;
  /** 常驻验收员岗位（2026-11-15）：只做验收、不参与执行 */
  acceptor?: boolean;
  foot: string;
  /** 累计消耗（K token）：看板行 */
  budgetUsed?: number;
  /** 累计命中缓存（K token）与命中率（%）：消耗看板 */
  cacheUsed?: number;
  hitRate?: number;
  rejections: number;
  rejectLimit: number;
}

export interface DeskDecision {
  id: string;
  kind: "question" | "plan" | "approval" | "plugin";
  jobId?: string;
  /** 这张卡属于哪个群（2026-11-15）：右栏只画本群的裁决 */
  threadId?: string;
  who: string;
  at: string;
  question: string;
  checks: { ok: boolean; text: string }[];
  plan?: Decision["plan"];
  /** 只对 approval：这条审批属于哪一族删除（有才显示"这类以后都允许"） */
  family?: Decision["family"];
}

/** 归档带一条记录（展示层）；threadId 只用于分组，不参与任何数据操作 */
export interface DeskArchived {
  id: string;
  title: string;
  status?: TaskStatus;
  threadId?: string;
  at?: string;
}

export interface Desk {
  project: string;
  subdir: string;
  /** 会话主根（空 = 这次不用工作区） */
  workspacePrimary?: string;
  /** 项目身份（2026-11-12）：显示名可改；改名跟着项目走 */
  workspaceProjectId?: string;
  workspaceProjectName?: string;
  /** 当前目录是否被信任（2026-11-13）：项目级 MCP/技能只在信任时生效 */
  projectTrusted?: boolean;
  /** 这个目录里"被信任才生效"的东西：两项都 false = 无所谓信不信，不该报警 */
  projectGated?: { mcp: boolean; skills: boolean };
  /** 会话附加根（只读/可写） */
  workspaceExtras: { path: string; mode: "rw" | "ro"; label?: string }[];
  /** 设置里的默认工作区（工作区菜单用；空 = 没设过） */
  defaultWorkspace?: string;
  jobs: DeskJob[];
  archived: DeskArchived[];
  members: DeskMember[];
  /** 未解散的团队数：>1 时成员卡要标出归属，否则同名成员分不清 */
  teamCount: number;
  /** 挂起的裁决（问题/契约/审批）——多条都要可见可翻，不能只露第一条（A5） */
  decisions: DeskDecision[];
  tokensUsed: number;
  /** 真在跑的成员单（后端 memberRuns；不是 status=in_progress 的近似） */
  running: string[];
  /** 无主单：所属会话已被删除（老版本删会话不级联留下的），>0 时界面给一键清理 */
  orphans: number;
  /** D3：会话级软预算（只在真的配了上限时存在；浅绿 chip 不显示假数据） */
  budget?: { spent: number; soft: number };
  /** 真实对话流（频道 + 每个工单的往来） */
  feed: FeedCard[];
  turn: TurnState;
  /** 别群正在执行（本群空闲）：输入台据此提示"消息会排在本群" */
  busyElsewhere?: { id: string; title: string };
  usage: UsageView;
  /** 上下文容量卡（2026-11-21）：上下文构成 + 全员 token；老快照没有则为 undefined，不画卡 */
  capacity?: ContextCapacity;
  /** 运行台账（P3）：目标 / 在办单 / 下一步；老快照缺省时左栏不画台账视图 */
  ledger?: SessionLedger;
  queue: QueueItem[];
  /** 任务契约是否自动开始（设置页可改） */
  autoStart: boolean;
  /** 当前会话线程与列表（M1-14） */
  thread: { id: string; title: string; halted?: boolean };
  /** C3：会话行带"这个会话里在办 / 已归档的单"计数（后端汇总，前端不猜） */
  threads: {
    id: string;
    title: string;
    updatedAt: string;
    counts?: { active: number; archived: number };
    /** 置顶（群列表微信式） */
    pinned?: boolean;
    /** 最近一条消息摘要 */
    lastPreview?: string;
    /** 最近一次有消息的时刻 */
    lastAt?: string;
    /** 未读（微信式群列表红点） */
    unread?: number;
    /** 群公告（全局段：整体 / 分工 / 接缝） */
    announcement?: string;
    /** 这个群在做哪个项目（2026-11-12） */
    projectId?: string;
    projectName?: string;
  }[];
}

function evidenceOf(job: TaskTrackItem): DeskEvidence[] {
  // 只列真实证据；没有就是空链（渲染层显示空态，绝不编造"未附"三件套）
  return (job.evidence ?? []).map((e) => ({
    level: e.verified ? "ok" : "warn",
    title: e.label || e.ref,
    detail: e.verified ? `已验证 · ${e.ref}` : `未验证 · ${e.ref}`,
    ref: e.ref,
    verified: e.verified,
  }));
}

/** ISO 时间 → 本地短时间（界面不裸露 2026-11-03T10:33:13.816Z 这种原始值） */
export function fmtTime(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 每张单的最新回报，**一遍扫完**（2026-11-17 P6-1 / 18 章 F1）。
 *
 * 原来是 `reportOf(feed, id)` 在 `toJob` 里逐单倒扫整个 feed：O(单数 × feed)。
 * 流式回复时一次 60s 能产生 750 次快照派生，20 张单 × 800 条 feed ≈ 1.2 万次循环/次派生，
 * 这就是主线程 Long Task 的来源（18 章 §2 P1）。
 *
 * 这里改成一次从尾向前扫：每个 taskId **第一次**遇到 report 卡就记下（倒序 = 最新），
 * 之后的重复直接跳过。总代价 O(feed)，查表 O(1)。
 */
export function feedReportIndex(feed: readonly FeedCard[]): Map<string, NonNullable<DeskJob["report"]>> {
  const out = new Map<string, NonNullable<DeskJob["report"]>>();
  for (let i = feed.length - 1; i >= 0; i -= 1) {
    const c = feed[i];
    if (!c.jobId || !c.report) continue;
    if (out.has(c.jobId)) continue; // 倒序时先遇到的就是最新的
    out.set(c.jobId, c.report);
  }
  return out;
}

function toJob(
  job: TaskTrackItem,
  teamName?: string,
  member?: Member,
  /** 这张单的最新回报（由 feedReportIndex 一次查好，不再逐单倒扫 feed） */
  report?: DeskJob["report"],
  turn?: TurnState,
  halted = false,
): DeskJob {
  const onThisTask = turn && turn.taskId === job.id && turn.phase !== "idle" ? PHASE_STAGE[turn.phase] : undefined;
  return {
    id: job.id,
    teamId: job.teamId,
    teamName,
    title: job.title,
    status: job.status,
    statusLabel: STATUS_LABEL[job.status] ?? job.status,
    group: groupOf(job.status, job.reviewer, halted),
    action: actionOf(job.status, job.reviewer, halted),
    halted: halted || undefined,
    flow: job.stage,
    stage: onThisTask ?? STAGE_OF[job.status] ?? 0,
    member: job.member,
    memberRole: member?.role,
    at: job.at,
    projectName: job.projectName,
    statusNote: job.statusNote,
    evidenceCount: job.evidenceCount ?? 0,
    evidence: evidenceOf(job),
    deliverables: job.deliverables,
    reviewer: job.reviewer ?? "user",
    version: job.version ?? 1,
    rejections: job.rejectRounds ?? 0,
    rejectLimit: 3,
    budget: member ? { used: member.budgetUsed, total: member.budgetTotal } : undefined,
    budgetKind: "tokens",
    rejectDraft: job.rejectDraft,
    report,
    threadId: job.threadId,
    readRoots: job.readRoots,
    workspaceRoot: job.workspaceRoot,
    round: job.round,
    timeline: job.timeline,
    verdict: job.verdict,
    blocker: job.blocker,
    blockerStreak: job.blockerStreak,
    reworkFocus: job.reworkFocus,
    guiEvidence: job.guiEvidence,
  };
}

function toDecision(d: Decision): DeskDecision {
  return {
    id: d.id,
    kind: d.kind ?? "question",
    jobId: d.jobId,
    threadId: d.threadId,
    who: d.from,
    at: d.at ?? "",
    question: d.title + (d.detail ? `——${d.detail}` : ""),
    checks: d.checks ?? [],
    plan: d.plan,
    ...(d.family ? { family: d.family } : {}),
  };
}

/**
 * 回报签名（D 分域，2026-11-23）：只取回报卡的稳定特征。流式正文 delta 不改回报卡 →
 * 签名不变 → board 域 memo 跳过 jobs/members 重建（每个 delta 不再 O(单×成员) 重算）。
 */
export function feedReportSignature(feed: readonly FeedCard[]): string {
  let sig = "";
  for (const c of feed) {
    if (c.jobId && c.report) sig += c.jobId + ":" + (c.report.conclusion ?? "") + ":" + (c.report.decision ?? "") + ":" + (c.report.evidence ?? "") + ":" + (c.report.unfinished ?? "") + ";";
  }
  return sig;
}

/** feed 域（D 分域）：当前群过滤 + 归一化 + 回报索引。依赖 snap.feed / snap.thread.id。 */
export function deskFeedOf(snap: SessionSnapshot): { feed: FeedCard[]; reportIndex: Map<string, NonNullable<DeskJob["report"]>> } {
  const curThread = snap.thread?.id ?? "";
  const feed = curThread ? snap.feed.filter((c) => !c.threadId || c.threadId === curThread) : snap.feed;
  const feedSafe = normalizeFeedCards(feed);
  return { feed: feedSafe, reportIndex: feedReportIndex(feedSafe) };
}

/** board 域（D 分域）：jobs/members/decisions。依赖 snap.board / turn / threads + 回报索引。 */
export function deskBoardOf(
  snap: SessionSnapshot,
  reportIndex: Map<string, NonNullable<DeskJob["report"]>>,
): Pick<Desk, "jobs" | "archived" | "members" | "teamCount" | "decisions" | "tokensUsed"> {
  const board = snap.board;
  const teamNames = new Map(board.teams.map((t) => [t.id, t.name]));
  const memberByName = new Map<string, Member>();
  for (const t of board.teams) {
    for (const m of t.members) {
      if (!memberByName.has(m.name)) memberByName.set(m.name, m);
    }
  }
  const memberOf = (name?: string): Member | undefined => (name ? memberByName.get(name) : undefined);
  const haltedThreads = new Set<string>();
  for (const th of [...(snap.threads ?? []), ...(snap.thread ? [snap.thread] : [])]) {
    if (th.halted && th.id) haltedThreads.add(th.id);
  }
  const isHalted = (tid?: string) => (tid ? haltedThreads.has(tid) : haltedThreads.has(snap.thread?.id ?? ""));
  const jobs = board.track.map((t) =>
    toJob(t, teamNames.get(t.teamId), memberOf(t.member), reportIndex.get(t.id), snap.turn, isHalted(t.threadId)),
  );
  const jobsByMember = new Map<string, DeskJob[]>();
  for (const j of jobs) {
    if (j.group === "archived" || !j.member) continue;
    const list = jobsByMember.get(j.member);
    if (list) list.push(j);
    else jobsByMember.set(j.member, [j]);
  }
  const members: DeskMember[] = board.teams
    .filter((t) => t.status !== "dissolved")
    .flatMap((t) =>
      t.members.map((m) => {
        const mine = jobsByMember.get(m.name) ?? [];
        const job = mine.find((j) => j.action !== "none") ?? mine.find((j) => j.group === "running") ?? mine[0];
        return {
          name: m.name,
          teamId: t.id,
          teamName: t.name,
          teamThreadId: t.threadId,
          role: m.role,
          model: m.model ?? "未指定",
          color: m.color,
          avatarId: m.avatarId,
          acceptor: m.acceptor,
          status: m.status,
          statusLabel: MEMBER_STATE_LABEL[m.status] ?? m.status,
          jobId: job?.id,
          jobTitle: job?.title,
          tools: m.effectiveTools ?? m.toolWhitelist,
          toolSource:
            m.effectiveTools &&
            !(m.effectiveTools.length === m.toolWhitelist.length && m.toolWhitelist.every((x) => m.effectiveTools!.includes(x)))
              ? "assignment"
              : "template",
          turnLimit: m.turnLimit,
          lastStep: m.lastStep,
          progress:
            snap.turn.member === m.name && typeof snap.turn.progress === "number" ? snap.turn.progress : m.progress,
          foot:
            m.budgetTotal > 0
              ? m.budgetUsed > 0
                ? `预算 ${fmtTokens(m.budgetUsed)}/${fmtTokens(m.budgetTotal)}`
                : `预算上限 ${fmtTokens(m.budgetTotal)}`
              : "保留编制",
          budgetUsed: m.budgetUsed,
          cacheUsed: m.cacheUsed,
          hitRate: m.hitRate,
          rejections: m.rejections,
          rejectLimit: m.rejectionLimit,
        };
      }),
    );
  return {
    jobs,
    archived: jobs
      .filter((j) => j.status === "done" || j.status === "canceled")
      .map((j) => ({ id: j.id, title: j.title, status: j.status, threadId: j.threadId, at: j.at })),
    members,
    teamCount: board.teams.filter((t) => t.status !== "dissolved").length,
    decisions: board.decisions.filter((d) => {
      const cur = snap.thread?.id;
      if (cur && d.threadId && d.threadId !== cur) return false;
      if (isHalted(d.threadId)) return false;
      const teamId = board.track.find((t) => t.id === d.jobId)?.teamId;
      const team = board.teams.find((t) => t.id === teamId);
      return !team || team.status !== "dissolved";
    }).map(toDecision),
    tokensUsed: board.tokensUsed,
  };
}

/** 组装 Desk（D 分域）：meta 字段直取 + 两域合并。消费方接口不变。 */
export function assembleDesk(
  snap: SessionSnapshot,
  fd: { feed: FeedCard[] },
  bd: Pick<Desk, "jobs" | "archived" | "members" | "teamCount" | "decisions" | "tokensUsed">,
): Desk {
  const soft = snap.prefs.softBudgetTokens ?? 0;
  return {
    project: snap.workspace.project,
    subdir: snap.workspace.subdir,
    workspacePrimary: snap.workspace.primary,
    workspaceProjectId: snap.workspace.projectId,
    workspaceProjectName: snap.workspace.projectName,
    projectTrusted: snap.project?.trusted,
    projectGated: snap.project?.gated,
    workspaceExtras: snap.workspace.extras ?? [],
    defaultWorkspace: snap.prefs.defaultWorkspace,
    ...bd,
    running: snap.running ?? [],
    orphans: snap.orphans ?? 0,
    budget: soft > 0 ? { spent: snap.usage.sessionIn + snap.usage.sessionOut, soft } : undefined,
    feed: fd.feed,
    turn: snap.turn,
    busyElsewhere: snap.busyElsewhere,
    usage: snap.usage,
    capacity: snap.capacity,
    ledger: snap.ledger,
    queue: snap.queue,
    autoStart: snap.prefs.autoStart,
    thread: snap.thread ?? { id: "", title: "" },
    threads: snap.threads ?? [],
  };
}

export function deskFromSnapshot(snap: SessionSnapshot): Desk {
  const fd = deskFeedOf(snap);
  return assembleDesk(snap, fd, deskBoardOf(snap, fd.reportIndex));
}

/**
 * 交付箱里的一行（2026-11-13）：**同一物理文件**被多张单更新过时合并成一条。
 * 行上的右键菜单与「查看所属」资料卡都用它。
 */
export interface DeskOutput {
  /** 成员交上来的原始路径（可能相对工作区） */
  path: string;
  /** 解析后的绝对路径：去重键与"复制路径"都用它 */
  abs: string;
  ref: string;
  bytes?: number;
  /** 最近一次更新它的那张单 */
  job: DeskJob;
  /** 总共被几张单产出/更新过 */
  jobs: number;
  updatedAt?: string;
}

/**
 * 本群工单（2026-11-15 统一口径）：没有 threadId 的老数据算本群，带 threadId 的
 * 必须与当前群一致。任务台、全景台、态势球都走这一处——此前全景台直接读 desk.jobs，
 * 把别群的单算进「任务 / 待办 / 球面」，在 B 群提示「有交付等你验收」点开却是 A 群的单。
 */
export function jobsInThread(desk: Desk): DeskJob[] {
  return desk.jobs.filter((j) => !j.threadId || j.threadId === desk.thread.id);
}

/**
 * 交付箱口径（任务台与全景台共用，2026-11-15 抽出）：
 *  - 只认 **deliverables**（用户要带走的东西），不再把 command 证据当产物；
 *  - 去重键是**解析后的绝对路径**（同一物理文件被多张单更新过 = 一条，后写的上位）；
 *  - 含归档单：验收归档之后产物不会从柜子里消失。
 */
export function outputsOf(desk: Desk): DeskOutput[] {
  const resolvePath = (workspaceRoot: string | undefined, p: string): string => {
    const isAbs = /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("/") || p.startsWith("\\\\");
    const base = (workspaceRoot ?? "").replace(/[\\/]+$/, "");
    return isAbs || !base ? p : `${base}/${p.replace(/^[\\/]+/, "")}`;
  };
  const byPath = new Map<string, DeskOutput>();
  // Windows 路径不区分大小写；POSIX 的 Foo 与 foo 是两个文件，去重键必须保留原大小写。
  const foldCase = typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);
  for (const j of desk.jobs) {
    for (const d of j.deliverables ?? []) {
      const path = d.path || d.ref;
      if (!path) continue;
      const abs = resolvePath(j.workspaceRoot, path);
      const normalized = abs.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
      const key = foldCase ? normalized.toLowerCase() : normalized;
      // 固化时刻优先（同一文件被两张单更新过时，它才知道谁更晚）
      const stamp = d.at ?? j.at;
      const hit = byPath.get(key);
      if (!hit) {
        byPath.set(key, { path, abs, ref: d.ref, bytes: d.bytes, job: j, jobs: 1, updatedAt: stamp });
        continue;
      }
      hit.jobs += 1;
      // 后写入的那张单上位：它的 ref/大小才是文件现在的样子
      if ((stamp ?? "") >= (hit.updatedAt ?? "")) {
        hit.job = j;
        hit.abs = abs;
        hit.ref = d.ref;
        hit.bytes = d.bytes ?? hit.bytes;
        hit.updatedAt = stamp;
      }
    }
  }
  return [...byPath.values()].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
}

export function statusChipClass(job: DeskJob): string {
  // A6：朱砂只留给右栏印章；台账里"等你拍板"用蓝（st-hold），blocked 仍朱砂（要你止损，印章同样会出现）
  // 派给成员的活正在等风铃验：对你是"有人在弄"，按执行中上色，别冒充你的待办
  if (job.status === "in_review") return job.reviewer === "lynn" ? "st-live" : "st-hold";
  if (job.status === "blocked") return "st-wait";
  if (job.status === "in_progress") return "st-live";
  if (job.status === "done") return "st-done";
  return "st-idle";
}

/** 点交付物 / 证据：一律进内置预览，不再拉起外部关联程序 */
export type OpenPreview = (taskId: string, ref: string) => void;

export function fmtTokens(n: number): string {
  /**
   * 完整数字，不折 K（2026-11-20 用户拍板）：同一屏上曾出现 216.0K / 247.5K / 297K / 326K
   * 四套写法，而且折成 K 之后连服务商后台的个位都对不上。现在一律 349,300 这种写法，
   * 千分位用逗号——等宽字体下宽度稳定，扫一眼也知道量级。
   */
  if (!Number.isFinite(n) || n <= 0) return "0";
  return Math.round(n).toLocaleString("en-US");
}

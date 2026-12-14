/**
 * Lynn 类型化 IPC 契约（唯一契约，单一来源）。
 * 渲染层与主进程只通过两个通道通信：
 *   1. `lynn:rpc`     —— JSON-RPC 语义：invoke(method, params) → result
 *   2. `lynn:event`   —— 主进程推送：流式 delta / 工具调用 / 完成 / 错误
 * 内核已接 Pi 运行时（JSON-RPC over stdio），直连降级仍走 OpenAI 兼容协议；
 * 两条路径共用本契约，契约保持不变。
 */

import type { UiSlot } from "./ui-plugin";

// ---------- 基础枚举 ----------

export type PermissionMode = "plan" | "ask" | "auto" | "full";

/** 工单状态（§4.10.4 七态，权威字段；界面阶段全由它驱动） */
export type TaskStatus =
  | "backlog" // 待受理
  | "todo" // 待派单
  | "in_progress" // 执行中
  | "in_review" // 待审查
  | "blocked" // 卡住
  | "done" // 已归档
  | "canceled"; // 已取消

export type MemberStatus = "running" | "delivered" | "idle" | "stuck";

// ---------- 截图（壳层能力，M2-13 消费侧） ----------

/** 选区矩形；坐标一律是选区窗口内的 DIP，物理像素换算在主进程做 */
export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CaptureSize {
  width: number;
  height: number;
}

/** 自动识别到的窗口（选区窗内 DIP 坐标，按面积升序） */
export interface CaptureWindow {
  x: number;
  y: number;
  width: number;
  height: number;
  title: string;
}

/** 一张已裁好的截图：直接进本轮随附条，不写临时文件、不自动发送 */
export interface CaptureShot {
  /** 事件与待取队列双通道共用，渲染层按 id 去重 */
  id: string;
  name: string;
  /** data:image/png;base64,...（已含标注） */
  data: string;
  width: number;
  height: number;
  /** 捕获 + 合成编码耗时（毫秒），如实回显，不冒充端到端耗时 */
  ms: number;
  /** 是否真的写进了系统剪贴板（失败如实标 false） */
  copied?: boolean;
}

export interface CaptureStatus {
  /** 原生捕获引擎是否可用（缺平台二进制时如实为 false） */
  engine: boolean;
  engineError?: string;
  hotkey: string;
  /** 全局快捷键是否真的注册上了（被别的程序占用时为 false） */
  registered: boolean;
  active: boolean;
  note: string;
}

// ---------- 模型配置（用户自配，§4.4） ----------


/** 渲染层可见的模型配置（永不含 apiKey 明文） */
export interface ModelConfigView {
  configured: boolean;
  provider: string;
  baseUrl: string;
  model: string;
  apiKeySet: boolean;
}

/** 模型库里一条的脱敏视图（编辑 / 删除 / 设为默认 / 用于当前对话） */
export interface ModelEntryView {
  id: string;
  label: string;
  provider: string;
  baseUrl: string;
  model: string;
  apiKeySet: boolean;
  isDefault: boolean;
  isThreadModel: boolean;
  updatedAt: string;
  /** 端点风险：本机/局域网、非 HTTPS、普通远程 */
  riskLevel: "local" | "insecure" | "remote";
  /** 用户是否已勾选风险确认（本机/非 HTTPS 保存前必须） */
  riskAccepted: boolean;
}

/** 本机免费/本地网关探测结果 */
export interface GatewayView {
  id: string;
  name: string;
  baseUrl: string;
  needsKey: boolean;
  docsUrl: string;
  note: string;
  status: "running" | "down" | "needs_key";
  latencyMs?: number;
  modelCount?: number;
  error?: string;
}

// ---------- 成员（书面岗位，§4.10.2） ----------

export interface Member {
  name: string;
  role: string;
  goal: string;
  status: MemberStatus;
  statusNote: string;
  progress: number;
  /** 累计消耗 token（整数，不折算成 K；2026-11-20 起） */
  budgetUsed: number;
  /** 本单 token 上限（整数） */
  budgetTotal: number;
  /** 累计命中的缓存输入 token（整数）；看板用，没跑过就是 0 */
  cacheUsed?: number;
  /** 累计缓存命中率（%，prompt 口径）；没数据时缺省 undefined——不造假数 */
  hitRate?: number;
  rejections: number;
  rejectionLimit: number;
  toolWhitelist: string[];
  /** 本单实际授权（§4.10.3）：派单时落 assignments 的 tools；未派单/读不到时缺省=模板 */
  effectiveTools?: string[];
  color: string;
  /** 头像库 id：和岗位档案一致，成员卡/设置页/工具卡用同一张脸 */
  avatarId?: string;
  /** 成员默认模型（§4.10.2） */
  model?: string;
  /** 轮次上限（§4.10.3，界面必显项） */
  turnLimit?: number;
  /** 最近一步动作（"正在跑什么命令 / 写了哪个文件"）：进度条回答不了"在干什么" */
  lastStep?: string;
  /** 常驻验收员岗位（2026-11-15）：只做验收、不参与执行；风铃据此把验收下沉给成员 */
  acceptor?: boolean;
}

export interface Team {
  id: string;
  name: string;
  status: "active" | "paused" | "dissolved";
  members: Member[];
  /**
   * 这支队属于哪个群（会话 id）。2026-11-12：右栏要按群分家，
   * 否则 12 支队平铺成一列，用户看不出哪支队是谁的。
   * 空 = 游离队（谁都能用）。
   */
  threadId?: string;
}

/** 编制管理（用户手动）：带岗位说明正文，设置页按需拉，不塞进每轮快照 */
export interface TeamAdminMember {
  name: string;
  role: string;
  /** 单一目标（成员收敛行为的依据） */
  goal: string;
  /** 岗位说明 / 角色提示词正文（Markdown） */
  body: string;
  /** 工具白名单（这里只读：扩权必须走风铃/模板导入的收窄校验） */
  tools: string[];
  model: string;
  /** 头像库 id：设置页里挑的那张，读出来才能让选择器高亮当前项 */
  avatarId?: string;
  /** 语气（设置页的选择器读它才能高亮当前项；缺省=随岗位） */
  voice?: string;
}

/** MCP 服务器实况（mcp.status / mcp.reload）：配置一条不少，连没连上照实说 */
export interface McpServerView {
  id: string;
  command: string;
  enabled: boolean;
  lazy: boolean;
  connected: boolean;
  tools: number;
  error?: string;
  /** 工具面被压缩时的如实说明（第三方 server 的描述过长会截断，不静默） */
  note?: string;
}

export interface McpStatusView {
  servers: McpServerView[];
  /** 全局配置路径（~/.lynn/mcp.json） */
  globalFile: string;
  /** 项目级配置路径（<project>/.lynn/mcp.json） */
  projectFile: string;
  /** 项目级配置是否被信任（未信任不加载） */
  projectTrusted: boolean;
  /** 配置文件本身读坏了的原因（有就如实报） */
  errors?: string[];
}

export interface TeamAdminView {
  id: string;
  name: string;
  status: "active" | "paused" | "dissolved";
  createdAt: string;
  members: TeamAdminMember[];
}

// ---------- 指挥频道卡片（§3.8 证据链卡） ----------

export type CardKind =
  | "user" // 你的指令
  | "lynn" // 她的话（流式组装）
  | "tool" // 工具调用卡（组队/派单/回报/审查/汇报/问询）
  | "system"; // 系统提示（未配置模型等）

// ---------- 群聊：谁在说话、@了谁（2026-11-12） ----------

/**
 * 卡片作者：群里"谁在说话"。
 * 与 kind 正交——kind 说的是"这是一类什么消息"（你/她/工具/系统），
 * author 说的是"这一条具体是谁说的"（成员有名字、有脸、有岗位）。
 * 旧卡没有 author，渲染层按 kind 回退旧语义（向后兼容，不改既有行为）。
 */
export type AuthorKind = "user" | "lynn" | "member" | "system";

export interface FeedAuthor {
  kind: AuthorKind;
  /** 成员名（member）/ "风铃"（lynn） */
  name?: string;
  /** 成员唯一键 = 名字（team-store 的派单匹配键与战绩主键） */
  memberId?: string;
  teamId?: string;
  /** 岗位（能力域），显示在成员名下 */
  role?: string;
  /** 头像库 id（a01…），没存的老档案按名字兜底 */
  avatarId?: string;
  /** 说话的样子（2026-11-20）：一句自由文本（≤40 字），群里名字后面的徽章显示它的前几个字 */
  voice?: string;
  /**
   * 消息来源渠道（P20-1）：`飞书` / `QQ` / `钉钉` / `企业微信` / `微信`。
   *
   * 空 = 用户在本应用里自己输入的。
   *
   * 为什么需要：手机问的和本地敲的**看起来一模一样**（都标「你」），
   * 回到电脑上分不清哪句是自己手打的。有它就能在气泡上标出来。
   */
  source?: string;
}

/** 被 @ 的人：群里定向诉求的落点（"不 @" = 只有风铃看见） */
export interface FeedMention {
  kind: "member" | "lynn";
  name: string;
  memberId?: string;
}


/** 回合阶段（唯一真相源：前端只渲染它，不自己推） */
export type TurnPhase =
  | "idle"
  | "accepted" // 已收到，正在拆解
  | "planning" // 正在组队/派单
  | "awaiting_plan" // 计划已给出，等你确认
  | "working" // 成员在跑
  | "review" // 待你裁决
  | "done" // 已归档
  | "failed";

export interface TurnState {
  phase: TurnPhase;
  busy: boolean;
  /** 排队中的输入条数（只算本群：别群的排队不占这个数） */
  pending: number;
  /**
   * 这条回合状态属于哪个会话（2026-11-20 串群修复）。
   * 内核是单例，但「A 群在跑、用户在看 B 群」时两边的 busy 必须分开：
   * 快照里的 turn 只描述**当前视图这一群**，A 群的回合通过 `busyElsewhere` 如实告知。
   */
  threadId?: string;
  taskId?: string;
  startedAt?: string;
  /** 正在跑的成员与进度（0–100），给编制表实时显示 */
  member?: string;
  progress?: number;
  /** 当前在做什么：模型在生成 / 某个工具在执行（渲染层据此显示状态行，避免长时间静默） */
  activity?: "model" | "tool";
  /** activity 的具体名字（工具名）；模型生成时为空 */
  activityName?: string;
  /** activity 的起始毫秒时间戳，渲染层用来算已用时 */
  activityAt?: number;
  /** 本轮写过哪些文件；canUndo=true 表示可以整体撤销 */
  canUndo?: boolean;
  changedFiles?: string[];
  /**
   * 静默 idle（2026-11-19）：切群时的 busy=false 带此标记，
   * 表示"只是切显示、不是本轮真的结束"。IM 的 waitTurn 与账本据此忽略，
   * 避免桌面切群被当成飞书轮次结束、提前收轮拿到半截正文。
   */
  silent?: boolean;
}

/** 用量读数：轮/会话两层 + 上下文占比（都由后端算，前端不估） */
export interface UsageView {
  turnIn: number;
  turnOut: number;
  /** 未命中缓存的输入 token（= 实际计费输入；不含缓存读/写） */
  sessionIn: number;
  sessionOut: number;
  /** 缓存命中 token（复用已有缓存，不再重新计费） */
  cacheRead: number;
  /** 缓存写入 token（本次新写入缓存，下一轮可复用；不含 DeepSeek 的 miss，它已在 sessionIn 里） */
  cacheWrite: number;
  /** 本轮缓存命中率（%）：只算这一轮的 prompt，不拿会话累计值冒充 */
  turnHitRate?: number | null;
  /** 累计费用（模型定价货币；未知价时为 0，不估假费用） */
  cost: number;
  contextTokens: number;
  contextWindow: number;
  /** 上下文占用百分比（0–100；压缩后首条回复前可能为 null = 未知，不显示假数） */
  contextPercent?: number | null;
  /**
   * 端点有没有上报缓存相关字段（prompt_cache_hit_tokens / cached_tokens 等）。
   * false = 端点压根没报 → 命中率"不可判读"，界面必须显示「—」而不是 0%
   * （否则用户会以为"缓存完全没用上/很浪费"，实际是端点数都没给）。
   * undefined = 老数据/未知，按"能算就算"的老行为处理。
   */
  cacheFieldsReported?: boolean;
  /**
   * 后台用量（2026-12-14）：巡检/心跳/成员回报处理等 **internal 轮**消耗的 token（本会话累计）。
   * 与"对话用量"（sessionIn/Out 等）分开——否则用户真实对话很少、后台轮很多时，
   * 明细面板看不到数、顶栏却有大数，自相矛盾（实机「用量没有显示」）。含缓存读。
   */
  backgroundIn?: number;
  backgroundOut?: number;
  backgroundCacheRead?: number;
}

/**
 * 缓存命中率（%）：命中 / (未命中输入 + 命中 + 写入)。
 * prompt 为 0 时返回 undefined，界面据此隐藏命中率而不是显示假 0。
 */
export function cacheHitRate(v: UsageView): number | undefined {
  // 端点明确没报缓存字段 → 命中率不可判读，返回 undefined（界面显示「—」而不是 0%）。
  // 2026-11-22 修：以前只判 prompt>0，端点不报时报出 0%，用户误以为缓存没命中。
  if (v.cacheFieldsReported === false) return undefined;
  const prompt = v.sessionIn + v.cacheRead + v.cacheWrite;
  return prompt > 0 ? (v.cacheRead / prompt) * 100 : undefined;
}

/**
 * 输入合计（含缓存）：这才是"喂进模型多少 token"的正确答案。
 *
 * 2026-11-19 修正：原来界面把 `sessionIn` 直接标成「输入·计费」，而它只统计
 * **未命中缓存**的那部分。实机一例：sessionIn 160.1K + cacheRead 711.0K，
 * 真实输入是 871.1K，界面却只说 160.1K —— 少报 5.4 倍，拿去估成本会严重偏低。
 */
export function totalPromptInput(v: UsageView): number {
  return v.sessionIn + v.cacheRead + v.cacheWrite;
}

/**
 * 缓存写入是否"未知"而不是"确定为零"。
 *
 * DeepSeek 这类渠道不回报 cache_write，我们照抄成 0，界面就写「0」——
 * 那是"确定没写"的语义，而事实是"对方没告诉我们"。这种情况一律显示「—」。
 */
export function cacheWriteUnknown(v: UsageView): boolean {
  return v.cacheWrite === 0 && v.cacheRead > 0;
}

/**
 * 上下文占用：**只认上游给的 percent**，并用它反推 token，两个数字必须同源。
 *
 * 2026-11-19 修正：原实现里 `contextTokens` 是我们自己累加的
 * （promptTokens + completionTokens，那是"本轮吞吐"不是"上下文占用"），
 * 而 `contextPercent` 是 Pi SDK 自己算的。两个数放同一行 → 实机出现
 * 「4% · 44.7K」这种 44.7K/128K 其实该是 35% 的自相矛盾。
 *
 * 规则：有 percent 就以 percent 为准，token 用 percent × window 反推；
 * 没有 percent 时退回我们自己的累加值，但明确标出来（estimated）。
 */
export function contextUsage(v: UsageView): { percent: number | null; tokens: number | null; estimated: boolean } {
  const win = v.contextWindow > 0 ? v.contextWindow : 0;
  if (typeof v.contextPercent === "number" && win > 0) {
    return { percent: v.contextPercent, tokens: Math.round((v.contextPercent / 100) * win), estimated: false };
  }
  // 没有上游百分比：退回自累加值，并标 estimated（界面加「≈」）
  if (v.contextTokens > 0 && win > 0) {
    return { percent: (v.contextTokens / win) * 100, tokens: v.contextTokens, estimated: true };
  }
  return { percent: null, tokens: null, estimated: false };
}

export interface QueueItem {
  id: string;
  text: string;
  at: string;
  /**
   * 这条排队属于哪个会话（2026-11-20）。
   * 用户可以在 A 群执行时去 B 群打字：那条消息必须排在 B 群，
   * 不能在 A 群收轮时被当成 A 群的输入发出去。
   */
  threadId?: string;
}

/** 任务契约（派单前给她与你的同一份说明） */
export interface TaskPlan {
  taskId: string;
  title: string;
  goal: string;
  acceptance: string[];
  member?: string;
  tools?: string[];
  /** 证据策略：required 才强制；缺省 optional（2026-11-11，普通任务不再被证据卡死） */
  evidencePolicy?: "required" | "optional";
  budgetTokens?: number;
  deadline?: string;
  /** 派单时所在的项目名（2026-11-12）：契约卡上写「项目 · 名字」 */
  projectName?: string;
  /** 成员实际干活的目录（契约卡上让用户看清单子落在哪） */
  workspaceRoot?: string;
}

export type ToolCardBadge =
  | "组队"
  | "派单"
  | "回报"
  | "审查"
  | "汇报"
  /** 常驻验收员开工验收（2026-11-15）：验收下沉给成员 */
  | "验收"
  /** 独立模型的审阅意见（2026-11-14）：只提会返工的问题，不改状态 */
  | "顾问"
  | "需要你拍板"
  | "工具"
  /** 纵深防御拦下了一条命令 */
  | "已拦截"
  /** 出站命令（已审计） */
  | "出站"
  /** 日程到点提醒（M2-01） */
  | "提醒"
  /** 成员执行中的跟踪进度（按时间追加到对话流底部，20 秒内折成一张卡） */
  | "进度"
  /** 轮次/预算用尽后自动加轮次续跑（2026-12-07）：不是失败，是继续 */
  | "续跑"
  /** 成员受阻后换人/换做法继续（2026-12-07） */
  | "换策略"
  /**
   * 成员在群里的一次中途发言（2026-11-16，post_message）：
   * 进展 / 结论 只落群不打断人；疑问 / 风险 会叫醒风铃。与「进度」区分：
   * 进度是内核自动摘的工具流水，这些是成员自己说的话。
   */
  | "进展"
  | "结论"
  | "疑问"
  | "风险"
  /** 成员被用户停掉 */
  | "已停止"
  /** 成员跑完但没有交出回报 */
  | "未完成"
  /** 心跳巡检（M3-01） */
  | "心跳"
  /** 风铃沉淀记忆（M3-01） */
  | "记忆"
  /** 成员执行崩溃 */
  | "崩溃"
  /** 成员到墙钟硬截止停下（P1，2026-11-26）：保留最后结论与已写文件 */
  | "超时"
  /** 删除类命令的低风险自清理：系统自动放行，不需要用户点头（留痕可回看） */
  | "放行";

/** 内置预览读文件的结果：kind 决定渲染层走哪条视图，永远不把路径交回前端 */
export interface PreviewReadResult {
  ok: boolean;
  /**
   * office：docx/xlsx/pptx 的原始字节（base64），渲染层用开源库
   * （docx-preview / @js-preview/excel / pptx-preview，全部懒加载）保真渲染。
   * audio / video：常见音视频直接给 data URL，渲染层用原生 <audio>/<video> 播放（2026-11-15）。
   */
  kind: "text" | "image" | "audio" | "video" | "binary" | "empty" | "missing" | "office" | "pdf";
  text?: string;
  /** 图片走 data URL，避免Electron file:// 协议与 CSP 打架 */
  dataUrl?: string;
  /**
   * office：文件原始字节（Uint8Array，走 IPC 结构化克隆）。
   * 2026-11-15 修正：原 lynn-asset:// 令牌方案在渲染层被 Chromium 拦死——
   * file:// 页面 fetch 自定义 scheme 一律 "blocked by CORS policy: Cross origin requests
   * are only supported for protocol schemes: chrome, chrome-extension, chrome-untrusted,
   * data, http, https"（实测，非配置问题）。改为直接传 TypedArray，仍避免 base64 膨胀 33%。
   */
  dataBytes?: Uint8Array;
  ext?: string;
  bytes?: number;
  /** 超大文本只取开头一段，界面要如实标注 */
  truncated?: boolean;
  error?: string;
}

export interface FeedCard {
  id: string;
  /**
   * 逻辑顺序（P1-E，2026-11-22）：前端**按 seq 排序**，而不是按数组物理位置。
   * 落卡时=自增序号；"结论挪到末尾/进度贴底"这类搬卡只改 seq，不再依赖物理 splice 正确性。
   * 缺省（老卡）→ 前端回退用数组顺序。
   */
  seq?: number;
  /** 归属群 id（2026-11-22 串群兜底）：展示层据此按当前群过滤，别群的卡不画到本群 */
  threadId?: string;
  kind: CardKind;
  createdAt: string;
  /** user / lynn / system 的文本 */
  text?: string;
  /** 是否正在流式生成（lynn 卡） */
  streaming?: boolean;
  /**
   * 同一张单反复撞同一堵墙（如权限拦截）时聚合计数：
   * 13 次"已拦截"只占一行，展开看最后一次的原因。0/1 不显示。
   */
  count?: number;
  /**
   * 思考过程（reasoning 模型才有；来自 Pi 的 thinking_delta）。
   * 跟正文分开存、分开渲染：正文只装 text_delta，思考单独成块、默认收起。
   */
  thinking?: string;
  /** tool 卡 */
  badge?: ToolCardBadge;
  title?: string;
  /** 系统消息类别：标签、图标与底色各不同（2026-11-12）；缺省 notice */
  systemTone?: "cleanup" | "budget" | "recover" | "patrol" | "auth" | "notice" | "error";
  meta?: string;
  body?: string;
  /**
   * 沙箱执行信息（2026-11-19）：成员命令在哪个沙箱档跑的、工作目录在哪。
   * 前端在 tool 卡上显示这枚徽章，用户一眼看到"这条命令是被隔离执行的吗、哪个档"。
   * 缺省 = 没走沙箱（裸跑，旧行为）。
   */
  sandbox?: {
    /** 档位：appcontainer（仅工作区写+断网）/ restricted（标准用户级写隔离）/ jobonly（仅资源上限） */
    mode: "appcontainer" | "restricted" | "jobonly" | "off";
    /** 命令执行的工作目录（相对/绝对，界面短显示） */
    cwd?: string;
  };
  members?: { name: string; role: string; color: string; avatarId?: string }[];
  /** 归属工单（「往来」页签按它过滤；空 = 频道） */
  jobId?: string;
  /** 错误码：前端按码给动作，不拼后端原文 */
  code?: string;
  /** 错误卡附带的一个可执行动作（stopRunning：新会话时"还有单在跑"，一键全停） */
  action?: "settings" | "retry" | "logs" | "reload" | "stopRunning" | "none";
  /** 汇报卡的四段（一段不省） */
  report?: { conclusion: string; evidence: string; unfinished: string; decision: string };
  /**
   * 推进式进度（P1-D，2026-11-22）：成员 update 回报的结构化四格。
   * 渲染层把它画成一条紧凑进度条（已完成/下一步/预计/困难），不是整段正文。
   */
  progress?: { done?: string; next?: string; eta?: string; blockedBy?: string };
  /**
   * 谁在说话（群聊模式）。缺省时按 kind 回退旧语义：
   * user → 你、lynn → 风铃、tool → 工具卡、system → 系统提示。
   */
  author?: FeedAuthor;
  /** 这条消息 @ 了谁（群里定向）。空 = 没有定向诉求 */
  mentions?: FeedMention[];
  /**
   * 产物清单（验收/汇报卡）：ref 指向卷宗里的副本，点一下走内置预览。
   * 只有 ref 不点开就等于让用户自己去找文件——实机她只给了绝对路径字符串。
   */
  artifacts?: { label: string; ref: string; bytes?: number }[];
  /**
   * 语音播报的现成一句人话（可选，界面不渲染）。
   *
   * 有些卡在界面上是给眼睛看的（标题只有工单号、正文是路径与工具清单），
   * 按字段推导只能念出「阿计 回报 · task-mf3k9x2a-1」这种没有信息量的句子。
   * 落卡时顺手写一句能听懂的话（「我把「Q3 订单核对」交给阿计了」），
   * 语音优先用它；仍然会过 cleanSpeechText 与有效性判定，写坏了就不播。
   *
   * 2026-11-26 起**同时作为界面主文本**：用户看到的对话必须是人话，
   * 技术原文（text/body）移到 detail 折叠。见下方 detail 字段。
   */
  speak?: string;
  /**
   * 技术细节原文（2026-11-26，原型 B 强制分流）：
   * 落卡时的完整正文/回报/工具流水放这里，界面默认折叠成"查看详情"，
   * 主文本只显示 speak（人话）。用户看到干净的对话，需要时再展开看依据。
   */
  detail?: string;
}

// ---------- 指挥板（§3.8） ----------

export interface TaskTrackItem {
  id: string;
  teamId: string;
  title: string;
  status: TaskStatus;
  statusNote: string;
  /**
   * 阶段账摘要（2026-11-15）：走到第几段、当前段叫什么、是否已收尾。
   * 用户要"随时看得见进展"——阶段由代码持有，界面直接读，不靠模型描述。
   */
  stage?: { done: number; total: number; current?: string; finalized?: boolean };
  /** 当前承办人（最近一次派单/回报的成员） */
  member?: string;
  /** 最近一次记录时间（ISO） */
  at?: string;
  /** 证据条数（界面证据链读数；无证据 = 0） */
  evidenceCount?: number;
  /** 乐观并发版本（权威工单记录才有） */
  version?: number;
  /** 单亲：拆解产出的子任务挂父工单 */
  parentId?: string;
  /** 打回轮次（权威工单记录才有） */
  rejectRounds?: number;
  /**
   * 验收人：lynn = 派给成员的活，风铃自己验（她点头即归档，不弹给用户）；
   * user = 风铃交付给用户的最终结果，只有用户能拍板。缺省按 user。
   */
  reviewer?: "lynn" | "user";
  /** 真实证据索引（可点开验证）；空数组=还没有证据 */
  evidence?: { label: string; ref: string; verified: boolean; at?: string }[];
  /** 这张单所属的项目名（2026-11-13：交付物"查看所属"要报项目，旧单也查得到） */
  projectName?: string;
  /** 交付物（用户要带走的东西；验收后永久保留） */
  deliverables?: {
    /** 交付时相对工作区的路径（也可能是成员交上来的绝对路径） */
    path: string;
    ref: string;
    bytes?: number;
    /** 固化时刻：判断"同一个文件后来被哪张单更新过"用它，比工单时间准（2026-11-13） */
    at?: string;
  }[];
  /** 她预填的打回三要素（来自最近一次打回） */
  rejectDraft?: { what: string; expect: string; deadline: string };
  /** 这张单是在哪个会话里派的（跨会话追溯） */
  threadId?: string;
  /** 本单第几轮：由卷宗派单/重做事件推导，只读展示（阶段状态机的数据底座） */
  round?: number;
  /** 卷宗时间线尾部（最新若干条）；全量仍在磁盘 timeline.jsonl，这里只供展示 */
  timeline?: { at: string; kind: string; text: string }[];
  /** 本单的只读授权目录（用户显式授予；空 = 只能读工作区） */
  readRoots?: string[];
  /** 成员的读写工作区（= 派单时会话的项目目录；可写，删除需用户点头） */
  workspaceRoot?: string;
  /** 验收看板（2026-11-20）：pass=已归档；pending=待审/在办；blocked=卡住/同一卡点停手；n/a=取消 */
  verdict?: "pass" | "pending" | "blocked" | "n/a";
  /** 卡点原因（blocked 时）：blockedReason 或 statusNote */
  blocker?: string;
  /** 同一卡点连续次数（>=2 表示按规则已停止返工） */
  blockerStreak?: number;
  /** 本轮只重做这几条（打回后） */
  reworkFocus?: string[];
  /** GUI 验收截图（工作区相对路径，按时间倒序） */
  guiEvidence?: string[];
}

/** 删除类命令的"族"（2026-11-14）：用户可以"这一类以后都允许"，粒度按族不按单条命令 */
export type CommandFamily = "delete" | "move" | "git-clean" | "git-reset";

export interface Decision {
  id: string;
  from: string;
  title: string;
  detail: string;
  /** question=她问你；plan=任务契约待确认；approval=工具调用等你批准；plugin=第三方 L1/L2 启用等你批准（P0-#4） */
  kind?: "question" | "plan" | "approval" | "plugin";
  /** 只对 plugin 有意义：等批准启用的插件 id */
  plugin?: { id: string };
  jobId?: string;
  /** 这张卡是哪个群在等你拍板（2026-11-15）：新建群不该看见别群的问题/契约/审批 */
  threadId?: string;
  at?: string;
  checks?: { ok: boolean; text: string }[];
  plan?: TaskPlan;
  /** 只对 approval 有意义：这条审批属于哪一族删除（界面据此显示"这类以后都允许"） */
  family?: CommandFamily;
}

export interface BoardData {
  teams: Team[];
  track: TaskTrackItem[];
  decisions: Decision[];
  /** 本次会话累计 token（来自 API usage；取不到就为 0，不造假数） */
  tokensUsed: number;
}

/**
 * 上下文容量（2026-11-21）：一张卡回答「一个任务的上下文与 token 消耗在哪里」。
 *
 * 口径纪律（与 UsageDetail 同源，不另起一套）：
 *  · 窗口（window）是**此刻**装进模型的上下文上限；占用（used/percent）是这一刻的值；
 *  · 成员的 tokens 是**本单累计吞吐**（含命中缓存的输入），不是"此刻占用的窗口"——
 *    两者在卡上分开列，绝不把累计吞吐冒充窗口占用（那是实机出过的自相矛盾读数）；
 *  · systemTokens/toolTokens 等按字符估算（CJK 一字≈1 token，其余≈4 字符 1 token，
 *    与 prompt-size 脚本同口径），界面一律标「≈」；估算只用于"谁在吃预算"，不用于计费。
 */
export interface ContextCapacity {
  /** 上下文窗口（token）：取不到就是 0，界面显示「未知」而不是编一个数 */
  window: number;
  /** 此刻上下文占用（%）：压缩后首条回复前可能为 null = 未知 */
  percent: number | null;
  /** 此刻上下文占用（token）：由上游 percent 反推，缺 percent 时为 null */
  used: number | null;
  /** 系统提示词估算 token（≈） */
  systemTokens: number;
  /** 系统（管理型内置）工具估算 token（≈）：本轮实际发出的那套工具 */
  toolTokens: number;
  /** MCP 工具估算 token（≈） */
  mcpTokens: number;
  /** 技能正文估算 token（≈）：当轮激活技能注入的那段 */
  skillTokens: number;
  /** 消息（历史）估算 token（≈）：已扣除技能段，避免与技能重复计 */
  messageTokens: number;
  /** 其他（≈）：其余未单列的部分（L1 插件工具、估算残差），恒 ≥ 0 用来对平到 100% */
  otherTokens: number;
  /** 本轮工具件数（内置 + L1 + MCP） */
  toolCount: number;
  /** 风铃本会话累计吞吐（含命中缓存的输入 + 输出） */
  lynnTotal: number;
  /** 每个成员本单累计消耗（含命中缓存的输入）：全员都在，没跑过的消耗为 0 */
  members: { name: string; teamId: string; tokens: number; cacheRead: number; hitRate: number | null; cacheReported: boolean }[];
  /** 全部成员累计消耗合计（含命中缓存的输入） */
  memberTotal: number;
  /** 风铃 + 全部成员的 token 总量（= 用户要"统计全部的"那个数） */
  grandTotal: number;
  /** 是否真的有成员跑过（false 时界面不画成员区，不画假的 0） */
  memberHasData: boolean;
}

// ---------- 会话快照 ----------

/** 更新器状态（M1-23） */
export interface UpdateStatusView {
  supported: boolean;
  reason?: string;
  feedUrl?: string;
  version: string;
  latest?: string;
  phase: "idle" | "available" | "downloading" | "downloaded" | "none";
  percent?: number;
  error?: string;
}

/** 运行台账（P3 UI，2026-11-26）：内核 ledgerView 的只读投影，供左栏「台账」消费 */
export interface SessionLedgerTask {
  id: string;
  title: string;
  member?: string;
  status: TaskStatus;
  phase?: string;
  attempt: number;
  rejectRounds: number;
  evidence: { verified: number; total: number };
  acceptance?: string[];
  progress?: number;
  stage?: string;
  lastReport?: string;
  notDone: string[];
  nextSteps?: string[];
  updatedAt: string;
}

export interface SessionLedger {
  objective: string;
  tasks: SessionLedgerTask[];
  nextAction?: string;
  generatedAt: string;
  /** 刚压缩过、下一轮会用完整台账重锚（界面给一条轻提示） */
  reanchorPending?: boolean;
}

export interface SessionSnapshot {
  workspace: {
    project: string;
    subdir: string;
    /** 会话主根（空 = 这次不用工作区） */
    primary?: string;
    /** 项目身份（2026-11-12）：显示名可改，改了跟着项目走 */
    projectId?: string;
    projectName?: string;
    /** 会话附加根（只读/可写）；目录名太长，界面显示 label 或末段 */
    extras?: { path: string; mode: "rw" | "ro"; label?: string }[];
  };
  /** 当前项目：项目级扩展只在 trusted 时加载（M1-13） */
  project: {
    root: string;
    trusted: boolean;
    hasMcp: boolean;
    /** 这个目录里"被信任才生效"的东西（2026-11-13）：两项都 false = 无所谓信不信 */
    gated?: { mcp: boolean; skills: boolean };
  };
  /** 当前会话线程与线程列表（M1-14） */
  thread: {
    id: string;
    title: string;
    projectRoot?: string;
    projectId?: string;
    projectName?: string;
    /** 本群被用户「终止任务」了（2026-11-15）：后台一切停手，发新消息才恢复 */
    halted?: boolean;
  };
  /** C3：会话行显示"这个会话派出过多少单"（后端按 task.threadId 汇总） */
  threads: {
    id: string;
    title: string;
    updatedAt: string;
    projectRoot?: string;
    counts?: { active: number; archived: number };
    /** 置顶（群列表排最前） */
    pinned?: boolean;
    /** 最近一条消息摘要（微信式群列表） */
    lastPreview?: string;
    /** 最近一次有消息的时刻 */
    lastAt?: string;
    /** 未读：没看的这段时间这个群又发生了多少事（切进去即清零） */
    unread?: number;
    /** 群公告（全局段） */
    announcement?: string;
    /** 这个群在做哪个项目（2026-11-12） */
    projectId?: string;
    projectName?: string;
    /** 这个群被用户终止了（2026-11-15）：列表上要看得出来，别以为是它在闲着 */
    halted?: boolean;
  }[];
  /** 真在跑的成员单（不只 status=in_progress：卡住但没在跑的不能算） */
  running?: string[];
  /**
   * 无主单：threadId 指向已删会话的工单（老版本删会话不级联留下的）。
   * 不为 0 时界面要给一键清理出口，否则这些单永远留在台账里，谁也删不掉。
   */
  orphans?: number;
  permission: PermissionMode;
  model: ModelConfigView;
  feed: FeedCard[];
  board: BoardData;
  /** 运行台账（P3）：目标 / 在办单 / 下一步；老快照缺省时界面不画 */
  ledger?: SessionLedger;
  /** 当前视图这一群的回合状态（别群在跑时这里是空闲，见 busyElsewhere） */
  turn: TurnState;
  /**
   * 另一个群正在执行（2026-11-20）：本群空闲、但内核正被别的群占用。
   * 界面据此告诉用户「你的消息会排在本群」而不是假装什么都没发生。
   */
  busyElsewhere?: { id: string; title: string };
  usage: UsageView;
  /** 上下文容量卡（2026-11-21）：上下文构成 + 全员（含成员）token 消耗；老快照没有时界面不画 */
  capacity?: ContextCapacity;
  /** 当前视图这一群的排队（别群的排队不串进来） */
  queue: QueueItem[];
  prefs: {
    autoStart: boolean;
    trayOnClose: boolean;
    notify: boolean;
    lang: "zh" | "en";
    /** D3：会话级软预算（0 = 未配置，界面不假装有预算） */
    softBudgetTokens?: number;
    /** 桌面壁纸：只存路径；渲染层按路径走 app.readWallpaper 取图 */
    wallpaper?: string;
    /** 壁纸整体透出强度（50–100） */
    wallpaperStrength?: number;
    /** 壁纸分层：侧栏/中栏/卡片不透明度 + 模糊 */
    wallpaperLayers?: { rail?: number; paper?: number; blur?: number };
    /** 默认工作区（设置 → 数据）：工作区菜单里的「使用默认工作区」读它 */
    defaultWorkspace?: string;
    /** 语音播报（M4-语音）：旧快照可能没有，渲染层一律按缺省兜底 */
    voiceEnabled?: boolean;
    voiceId?: string;
    voiceRate?: string;
    voiceVolume?: string;
    voiceScope?: "brief" | "detail";
    voiceMaxChars?: number;
    voiceWhenHidden?: boolean;
    voiceProxy?: string;
    /**
     * 写作规则插件（2026-11-15 重做）：开 = 把规则注入系统提示词。
     * 缺省视为开；插件没装时注入空串，不影响任何输出。
     */
    humanizer?: boolean;
  };
}

/**
 * ---------- 写作规则插件（2026-11-15）：外部包 humanizer-stream 的状态 ----------
 *
 * 这一版插件不放「输出过滤器」，只提供规则文本；状态里报的是「注入了多少字的约束」。
 */
export interface HumanizerStatus {
  /** 用户在设置里是否勾选 */
  enabled: boolean;
  /** 插件是否真的加载成功（没装 / 版本不匹配 → false，界面要如实说） */
  loaded: boolean;
  /** 插件目录（loaded 时才有） */
  dir: string | null;
  version: string | null;
  /** 实际注入系统提示词的规则字数（0 = 没注入） */
  chars: number;
}

// ---------- 事件流（主进程 → 渲染层） ----------

export type KernelEvent =
  /** 流式补字：text 是正文，thinking 是思考（两者互斥更新，渲染层分开落） */
  | { type: "delta"; text?: string; thinking?: string; cardId?: string; threadId?: string }
  /** 壳层窗口事件（自绘标题栏）：最大化状态变化 */
  | { type: "window"; maximized: boolean }
  /** 截图完成：图片进输入框的「本轮随附」，用户自己决定发不发 */
  | { type: "capture"; shot: CaptureShot }
  | {
      type: "card";
      card: FeedCard;
      /** 这张卡属于哪个会话：前端只把它 upsert 进正在看的那一群 */
      threadId?: string;
      /** 只在增量事件里出现的对账序号；前端按 id upsert */
      replaced?: boolean;
    }
  | {
      type: "tool";
      badge: ToolCardBadge;
      title: string;
      meta?: string;
      body?: string;
      members?: FeedCard["members"];
      jobId?: string;
      report?: FeedCard["report"];
      artifacts?: FeedCard["artifacts"];
      /** 群聊：这张动作卡是谁做的（风铃派单 / 成员回报） */
      author?: FeedAuthor;
      /** 群聊：这张动作卡点名了谁（工具层强制 @，模型忘了写也补上） */
      mentions?: FeedMention[];
      /** 语音播报用的一句人话（不渲染），见 FeedCard.speak */
      speak?: string;
      /** 技术细节原文（不进正文，前端"查看依据"展开），见 FeedCard.detail */
      detail?: string;
    }
  | { type: "turn"; turn: TurnState; threadId?: string }
  /** 另一个会话有新动静（后台成员回报写回了它的出发会话）：前端只刷新，不 upsert */
  | { type: "thread"; threadId: string }
  | { type: "done"; tokens: number; threadId?: string }
  /** 更新状态变化（2026-12-14）：主界面据此显示「有新版本」横幅。 */
  | { type: "update"; state: UpdateStatusView }
  | { type: "error"; code?: string; message: string; action?: FeedCard["action"]; threadId?: string };

/**
 * 语音播报走独立 IPC 通道（lynn:voice），不塞进 KernelEvent：
 * 内核事件有 3 个消费者，加变体会让无关界面无谓重拉快照。
 * audio 是 MP3 的 data URL，短句合成后直接送渲染层，不落临时文件。
 */
export type VoicePlayEvent =
  | { type: "play"; id: string; audio: string; text: string; priority: "high" | "normal" | "low"; voice: string }
  | { type: "stop" };

// ---------- RPC 方法表 ----------

export interface RpcContracts {
  "session.snapshot": {
    params: void;
    result: SessionSnapshot;
  };
  "permission.set": {
    params: { mode: PermissionMode };
    result: { ok: true; mode: PermissionMode };
  };
  /**
   * 发送一条消息；回复经事件流推送，本调用只回执。
   * mode: steer=插话（改变当前方向）；queue=排队（本轮结束后执行，默认）
   */
  "feed.send": {
    params: {
      text: string;
      mode?: "steer" | "queue";
      /**
       * 这条消息要发进哪个群（2026-11-20）：界面必带当前群 id。
       * 切群与发送之间可能隔着一次快照刷新，内核按它兜底对齐，
       * 绝不能把用户在 B 群打的字塞进正在跑的 A 群。
       */
      threadId?: string;
      /** 本轮随附（M1-16）：文件为项目工作区相对路径，图片为 data URL */
      attachments?: { files?: string[]; images?: { name: string; data: string }[] };
      /**
       * 群内 @成员（名字）。只是提示：内核按"本群成员名单"二次校验，
       * 陌生名字一律丢弃（防模型/前端报一个不存在的人）。
       */
      mentions?: { name: string }[];
    };
    result: {
      ok: boolean;
      queued: boolean;
      queueId?: string;
      /** ok=false 时的原因（比如这个群已经删了） */
      error?: string;
      /** 别群正在执行：这条已排进本群，等内核空出来先发本群的 */
      deferred?: boolean;
    };
  };
  /** 项目工作区文件检索（@ 提及补全，M1-16） */
  "files.search": {
    params: { q: string; limit?: number };
    result: { files: { path: string; size: number }[] };
  };
  /**
   * 区域截图（壳层能力，M2-13 消费侧）：先冻结光标所在显示器，再由选区窗裁剪。
   * 截好的图只进「本轮随附」，不自动发送、不自动进剪贴板。
   */
  "capture.status": {
    params: void;
    result: CaptureStatus;
  };
  "capture.start": {
    params: void;
    result: { ok: boolean; error?: string };
  };
  /** 选区窗加载后取冻结帧 + 可自动识别的窗口矩形（不二次抓屏，也不会拍到选区窗自己） */
  "capture.frame": {
    params: void;
    /** view 是选区窗内容区的 DIP 尺寸；主进程已把冻结帧裁到这块，坐标口径完全对齐 */
    result: { ok: boolean; data?: string; width: number; height: number; view: CaptureSize; windows: CaptureWindow[]; error?: string };
  };
  /**
   * 完成：dataUrl 是选区窗把「冻结帧 + 标注」合成后按 rect 裁好的 PNG。
   * action: attach=进本轮随附条（并复制）、copy=只复制、save=另存为（不关闭选区窗）。
   * 主进程会核对 PNG 尺寸与 rect 是否一致，防止界面和落盘结果错位。
   */
  "capture.commit": {
    params: { rect: CaptureRect; dataUrl: string; action: "attach" | "copy" | "save" };
    result: { ok: boolean; error?: string; path?: string };
  };
  "capture.cancel": {
    params: void;
    result: { ok: true };
  };
  /** 事件丢失兜底：窗口刚起来或重新获得焦点时，取回并清空未消费的截图 */
  "capture.pending": {
    params: void;
    result: { shots: CaptureShot[] };
  };
  /** persona.md 语气人设（M1-17） */
  "persona.get": {
    params: void;
    result: { text: string };
  };
  "persona.save": {
    params: { text: string };
    result: { ok: boolean; versionId: string; /** 是否已热同步到运行中的 Pi worker（false = 无 worker 或直连，自然生效） */ hot: boolean };
  };
  "persona.versions": {
    params: void;
    result: { versions: { id: string; savedAt: string; chars: number }[] };
  };
  "persona.rollback": {
    params: { id: string };
    result: { ok: boolean; text: string; hot: boolean };
  };
  /** 更新器（M1-23）：supported=false 时 reason 说明原因（开发环境/未配置源），不假装检查成功 */
  "update.status": {
    params: void;
    result: {
      supported: boolean;
      reason?: string;
      feedUrl?: string;
      version: string;
      latest?: string;
      phase: "idle" | "available" | "downloading" | "downloaded" | "none";
      percent?: number;
      error?: string;
    };
  };
  "update.check": {
    params: void;
    result: UpdateStatusView;
  };
  "update.download": {
    params: void;
    result: UpdateStatusView;
  };
  "update.install": {
    params: void;
    result: UpdateStatusView;
  };
  /** 会话记忆两层（M2-05）：kind = user（永远保留）| memory（可 diff/回滚） */
  "memory.get": {
    params: { kind: "user" | "memory" };
    result: { text: string };
  };
  "memory.save": {
    params: { kind: "user" | "memory"; text: string };
    result: { ok: boolean; versionId: string; hot: boolean };
  };
  "memory.versions": {
    params: { kind: "user" | "memory" };
    result: { versions: { id: string; savedAt: string; chars: number }[] };
  };
  "memory.diff": {
    params: { kind: "user" | "memory"; versionId?: string };
    result: { changes: { t: "same" | "add" | "del"; line: string }[] };
  };
  "memory.rollback": {
    params: { kind: "user" | "memory"; versionId: string };
    result: { ok: boolean; text: string; hot: boolean };
  };
  /** ---------- 技能管理（M2-10）：发现/启停（禁用清单持久化在 prefs.disabledSkills） ---------- */
  "skills.list": {
    params: void;
    result: {
      skills: {
        name: string;
        description: string;
        allowedTools: string[];
        level: "user" | "project" | "plugin";
        dir: string;
        disabled: boolean;
        warnings: string[];
      }[];
      /** 解析失败/重名等诊断（不拦列表） */
      errors: string[];
    };
  };
  "skills.toggle": {
    params: { name: string; enabled: boolean };
    result: { ok: true; enabled: boolean } | { ok: false; error: string };
  };
  /** ---------- 能力中心（2026-11-15）：插件 / MCP / 技能 / 自动化 / 外部应用的统一入口 ---------- */
  "cap.presets": {
    params: void;
    result: {
      presets: {
        kind: "mcp" | "plugin" | "skill" | "schedule";
        id: string;
        name: string;
        summary: string;
        /** 开源项目 / 官方包名（可追溯） */
        source?: string;
        license?: string;
        /** 先决条件（node / uv / 网络） */
        requires?: string;
        icon?: string;
        /** 配套提示词技能名（插件与 MCP 预置都带一个，风铃建团队时按需命中） */
        skill?: string;
        /** 已落地成本机配置（磁盘/配置为准，不看内存态） */
        installed: boolean;
        /** 该技能现在是否已进运行时技能表 */
        skillReady?: boolean;
      }[];
    };
  };
  /** 预装（幂等）：mcp 写 mcp.json、plugin 写插件目录、skill 写 SKILL.md、schedule 交给调度器 */
  "cap.install": {
    params: { kind: "mcp" | "plugin" | "skill" | "schedule"; id: string };
    result: { ok: boolean; detail: string; id: string; skill?: string; created: boolean };
  };
  /** 外部应用连接（GitHub / Gitee / AtomGit / 邮箱 / 网盘 / SSH）：凭据加密落盘，明文不回渲染层 */
  "connectors.list": {
    params: void;
    result: {
      items: {
        id: string;
        enabled: boolean;
        configured: boolean;
        /** 非密文字段（主机/端口/账号/路径） */
        values: Record<string, string>;
        /** 密文字段是否已填（只有布尔，没有值） */
        hasSecret: Record<string, boolean>;
        updatedAt?: string;
        checkedAt?: string;
        checkOk?: boolean;
        checkDetail?: string;
      }[];
      catalog: {
        id: string;
        name: { zh: string; en: string };
        category: "code" | "mail" | "drive" | "server";
        icon: string;
        summary: { zh: string; en: string };
        detail: { zh: string; en: string };
        docUrl: string;
        authType: "token" | "basic" | "ssh";
        fields: {
          key: string;
          label: { zh: string; en: string };
          hint?: { zh: string; en: string };
          placeholder?: string;
          secret?: boolean;
          required?: boolean;
        }[];
        /** 配套的提示词技能名 */
        skill: string;
      }[];
      /** 本机能否安全加密（false 时保存密钥必须显式勾选明文风险） */
      canEncrypt: boolean;
    };
  };
  "connectors.save": {
    params: { id: string; values?: Record<string, string>; clear?: string[]; plaintextOk?: boolean; enable?: boolean };
    result: { ok: boolean; enabled?: boolean; error?: string };
  };
  "connectors.toggle": {
    params: { id: string; enabled: boolean };
    result: { ok: boolean; enabled?: boolean; error?: string };
  };
  /** 删掉某个连接的凭据与状态（不留残影） */
  "connectors.forget": {
    params: { id: string };
    result: { ok: boolean };
  };
  /** 真探测（发一次真实请求/连一次端口）：失败如实带原因 */
  "connectors.test": {
    params: { id: string };
    result: { ok: boolean; detail: string };
  };
  /** 多 provider（M2-12）：预设只是推荐值；models.yaml 增删厂商不改主程序 */
  "providers.presets": {
    params: void;
    result: {
      presets: { id: string; name: string; baseUrl: string; models: string[]; contextWindow: number; pricing?: { input: number | null; output: number | null; note?: string } }[];
    };
  };
  "providers.list": {
    params: void;
    result: { providers: { id: string; name?: string; baseUrl: string; models: string[] }[]; error?: string };
  };
  "providers.save": {
    params: { providers: { id: string; name?: string; baseUrl: string; models: string[]; contextWindow?: number }[] };
    result: { ok: boolean };
  };
  "providers.discover": {
    params: { baseUrl: string; apiKey?: string; /** 本机/局域网/非 HTTPS 端点必须显式确认（与 model.discover 同一道闸） */ riskAccepted?: boolean };
    result: { models: string[]; error?: string };
  };
  /** 本地日历（M2-01）：自然语言录入；解析不了如实报，不猜 */
  "calendar.add": {
    params: { text: string; remindLead?: number };
    result: { ok: boolean; event?: { id: number; title: string; at: string }; matched?: string; defaultedTime?: boolean; error?: string };
  };
  "calendar.list": {
    params: { includePast?: boolean };
    result: { events: { id: number; title: string; at: string; status: string }[]; backend: "sqlite" | "json" };
  };
  "calendar.finish": {
    params: { id: number; status?: "done" | "canceled" };
    result: { ok: boolean };
  };
  "calendar.todo.add": {
    params: { text: string };
    result: { ok: boolean; id: number };
  };
  "calendar.todo.list": {
    params: void;
    result: { todos: { id: number; text: string; due?: string }[] };
  };
  "calendar.todo.finish": {
    params: { id: number };
    result: { ok: boolean };
  };
  "calendar.scan": {
    params: void;
    result: { ok: boolean };
  };
  "schedule.tick": {
    params: void;
    result: { ok: boolean };
  };
  /** 知识库（M2-04）：markdown 权威 + FTS5 trigram 中文检索 */
  "kb.search": {
    params: { q: string; limit?: number };
    result: { hits: { file: string; title: string; snippet: string; score: number }[]; error?: string };
  };
  "kb.list": {
    params: void;
    result: { docs: { file: string; title: string; chars: number }[]; backend: string };
  };
  "kb.read": {
    params: { file: string };
    result: { ok: boolean; title?: string; body?: string; error?: string };
  };
  "kb.reindex": {
    params: void;
    result: { indexed: number; removed: number; docs: number; dbBytes: number };
  };
  /** office 引擎健康（M2-06）：csv 永远可用；xlsx 看引擎 */
  "office.health": {
    params: void;
    result: { found: boolean; kind: string; version?: string; sofficePath?: string; detail: string; csv: boolean; xlsx: boolean };
  };
  /** 视觉/OCR 模型（M2-13）：与对话模型解耦，独立配置 */
  "config.vision.get": {
    params: void;
    result: { configured: boolean; provider?: string; baseUrl?: string; model?: string; updatedAt?: string };
  };
  "config.vision.save": {
    params: { provider: string; baseUrl: string; model: string; apiKey?: string; /** safeStorage 不可用时明文落盘需显式确认 */ plaintextOk?: boolean };
    result: { ok: boolean; error?: string };
  };
  "config.vision.clear": {
    params: void;
    result: { ok: boolean };
  };
  /** 停一张正在跑的成员单（不能只靠"解散全队"止损） */
  "task.cancel": {
    params: { taskId: string };
    result: { ok: boolean; error?: string };
  };
  /** 停掉所有在跑的成员单（C4：新会话时"还有 N 张单在跑"的一键止损） */
  "task.cancelAll": {
    params: void;
    result: { ok: boolean; stopped: number };
  };
  /** 内核构建信息（版本握手：前端据此判断"后台是不是旧版本"） */
  /**
   * 选一张桌面壁纸（2026-11-19）。
   *
   * 返回 dataURL 而不是只给路径：渲染层是 http/file 混合环境，直接用 file:// 会被安全策略挡；
   * 同时返回路径，prefs 只存路径（几 MB 的 base64 不该进 prefs），重开时用 app.readWallpaper 再读一次。
   */
  "app.pickWallpaper": {
    params: { title?: string } | undefined;
    result:
      | { canceled: true }
      | { ok: true; path: string; dataUrl: string; kind: "image" | "video" }
      | { ok: false; error: string };
  };

  /** 内置壁纸清单（2026-11-20）：随应用发布的图片与视频，设置页直接选 */
  "app.builtinWallpapers": {
    params: void;
    result: { items: { id: string; label: string; kind: "image" | "video"; bytes: number }[] };
  };

  /** 按 prefs 里存的路径重新读一次壁纸（重启后恢复用）；失败只回 ok:false，不抛 */
  "app.readWallpaper": {
    params: { path?: string };
    result: { ok: true; dataUrl: string; kind: "image" | "video" } | { ok: false };
  };

  "app.info": {
    params: void;
    result: {
      buildAt: string;
      /** 构建号（审计 #19）：git 提交计数（git-N）或时间戳回落（t-…）；可单调比较 */
      buildId?: string;
    };
  };
  /** 一键重启应用（壳层 app.relaunch）：改了代码没重启时，用户不必自己去托盘翻 */
  "app.restart": {
    params: void;
    result: { ok: boolean };
  };
  /**
   * 只读授权：允许这张单的成员**读**某个目录（写仍然只能在工作区）。
   * 只由用户在界面上发起（右键 → 授权只读目录），模型不能自我扩权。
   */
  "task.grantRead": {
    /** dir 兼容旧调用；dirs 支持一次授权多个；allowDriveRoot = 用户已确认整盘只读 */
    params: { taskId: string; dir?: string; dirs?: string[]; allowDriveRoot?: boolean };
    result: { ok: boolean; roots?: string[]; error?: string };
  };
  "task.revokeRead": {
    params: { taskId: string; dir?: string };
    result: { ok: boolean; roots?: string[]; error?: string };
  };
  /** 选目录（壳层原生对话框），只给授权入口用 */
  "app.pickDir": {
    params: { title?: string };
    result: { path?: string; canceled?: boolean };
  };
  /** 一次选多个目录（只读授权用；多选是常态，不再一个个点） */
  "app.pickDirs": {
    params: { title?: string };
    result: { paths?: string[]; canceled?: boolean };
  };
  /**
   * 选一个插件包（P9-4）：`.zip` 文件**或**插件目录。
   *
   * 为什么单独一个 RPC 而不是复用 `app.pickDir`：导入需要同时支持两种来源，
   * 而原生对话框一次只能开一种模式（文件 or 目录）。所以开两个按钮、
   * 走同一个 RPC、用 `mode` 区分——界面上是"选 zip"和"选目录"两个入口。
   */
  "app.pickPluginPackage": {
    params: { mode: "file" | "dir"; title?: string };
    result: { path?: string; canceled?: boolean };
  };
  /**
   * 审查快照：把这张单的工作区（只读看过/要跑测试的项目）复制进任务沙箱，
   * 之后成员在副本里跑构建测试，原项目不动。
   */
  "task.snapshotProject": {
    params: { taskId: string };
    result: { ok: boolean; error?: string; root?: string; bytes?: number };
  };
  /** 导出任务卷宗 zip（task.json / timeline / summary / artifacts / 交付清单） */
  "task.export": {
    params: { taskId: string };
    result: { ok: boolean; error?: string; path?: string };
  };
  /** 用系统程序打开一个路径（仅限数据根内，防止被当成任意文件执行器） */
  "app.openPath": {
    params: { path: string };
    result: { ok: boolean; error?: string };
  };
  /** 取消一张单（→ canceled，进归档带；在跑的会先停成员） */
  "task.dismiss": {
    params: { taskId: string };
    result: { ok: boolean; error?: string };
  };
  /**
   * 从台账彻底删掉一张单（连同 tasks/<id>/ 目录；在跑的不许删）。
   * removed = 实际删掉的东西；kept = 没有动的路径（用户项目 / 跨任务共享的工作区）。
   */
  "task.remove": {
    params: { taskId: string };
    result: { ok: boolean; error?: string; removed?: string[]; kept?: string[] };
  };
  /**
   * 清掉无主单：threadId 指向已删会话的工单（老版本删会话只删了对话记录）。
   * 没有 threadId 的历史单不算无主——那可能是早于会话归属的记录，不猜、不删。
   */
  "task.purgeOrphans": {
    params: void;
    result: { ok: boolean; removed: number; kept: number };
  };
  /** 建团队（§4.10.3 修正）：用户只给名字，ID 由系统生成 */
  "team.create": {
    params: { name?: string };
    result: { ok: boolean; id?: string; name?: string; error?: string };
  };
  /** 编制管理：列出全部团队与成员岗位（含岗位说明正文） */
  "team.list": {
    params: void;
    result: { teams: TeamAdminView[]; error?: string };
  };
  /** 单个成员战绩：成员卡按需拉，不塞进每轮快照（快照每几秒一次，扫卷宗太贵） */
  "team.member.record": {
    params: { teamId: string; name: string };
    result: { tasks: number; accepted: number; rejected: number; escalations: number };
  };
  /** 改成员岗位：角色 / 单一目标 / 提示词正文 / 头像库 id / 语气（不给扩工具权限） */
  "team.member.save": {
    params: {
      teamId: string;
      name: string;
      role?: string;
      goal?: string;
      body?: string;
      avatarId?: string;
      /** 说话的样子（一句 ≤40 字，见 shared/member-voice）；不传=不改 */
      voice?: string;
    };
    result: { ok: true } | { ok: false; error: string };
  };
  /** 删成员：只删岗位档案（派单/回报记录留作审计资产）；手上有单先停 */
  "team.member.remove": {
    params: { teamId: string; name: string };
    result: { ok: true } | { ok: false; error: string };
  };
  /** 解散团队：档案保留为资产、不能再派活；手上有单先停 */
  "team.dissolve": {
    params: { teamId: string };
    result: { ok: true } | { ok: false; error: string };
  };
  /** 模板导出/导入（M2-15）：导入白名单只收窄（越权工具剥掉并告警） */
  "team.exportTemplate": {
    params: { name: string; outFile: string };
    result: { ok: boolean; file?: string; error?: string };
  };
  "team.importTemplate": {
    params: { json: string };
    result: {
      ok: boolean;
      name?: string;
      members?: number;
      proposal?: { name: string; members: { name: string; role: string; tools: string[] }[]; warnings: string[] };
      error?: string;
    };
  };
  // msg.* 已于 2026-11-18 移除：原实现只能发不能收，IM 能力改由插件（外部网关）提供
  /** MCP 扩展服务器（L2）：配置里有什么 + 实际连上没连上，两个都如实报 */
  "mcp.status": {
    params: void;
    result: McpStatusView;
  };
  /** 立刻重连（不重启应用）：返回重连后的实况 */
  "mcp.reload": {
    params: void;
    result: McpStatusView & { ok: true };
  };
  /** 单个 server 启停（改 mcp.json 的 enabled 并重连；界面上的开关走这里） */
  "mcp.toggle": {
    params: { id: string; enabled: boolean };
    result: { ok: boolean; error?: string };
  };
  /** 定时任务（M2-02）：调度器在核心里；单飞/补跑/陈旧清理，lastStatus 如实 */
  "schedule.add": {
    params: { name: string; prompt: string; kind: "once" | "daily" | "interval"; at?: string; time?: string; intervalMin?: number };
    /** 失败要能说清原因（时间格式 / 缺字段），不要只回 ok:false */
    result: { ok: true; task: { id: string; name: string; nextRun?: string } } | { ok: false; error: string };
  };
  "schedule.list": {
    params: void;
    result: { tasks: { id: string; name: string; kind: string; enabled: boolean; nextRun?: string; lastRun?: string; lastStatus?: string }[] };
  };
  "schedule.remove": {
    params: { id: string };
    result: { ok: boolean };
  };
  "schedule.toggle": {
    params: { id: string };
    result: { ok: boolean; enabled?: boolean; error?: string };
  };
  /** 停止当前这一轮（保留已产出文本） */
  "session.abort": {
    params: void;
    result: { ok: boolean; aborted: boolean };
  };
  /** 重建运行时进程（下一条消息重新起；上下文从会话文件恢复） */
  "session.reload": {
    params: void;
    result: { ok: boolean };
  };
  /** 项目信任（M1-13）：未信任不加载项目级 mcp.json 与项目级技能 */
  "trust.set": {
    params: { trusted: boolean };
    result: { ok: boolean; trusted?: boolean; root?: string; reloading?: boolean; error?: string };
  };
  /** 会话线程（M1-14） */
  "thread.list": {
    params: void;
    result: { id: string; title: string; updatedAt: string }[];
  };
  "thread.new": {
    params: { title?: string };
    result: { ok: boolean; thread: { id: string; title: string } };
  };
  "thread.switch": {
    params: { id: string };
    result: { ok: boolean; thread: { id: string; title: string } };
  };
  "thread.rename": {
    params: { id: string; title: string };
    result: { ok: boolean; title: string };
  };
  /**
   * 删会话。会话是任务容器：连同它名下的工单一并撤掉（在跑的先停），
   * `removedTasks` 是真正清掉的单数，`keptTasks` 是因目录占用等原因留在台账里的。
   */
  "thread.remove": {
    params: { id: string };
    /** threadsLeft=0 表示刚才删掉的是最后一条：界面进空场，不偷偷补一条新会话 */
    result: { ok: boolean; removedTasks?: number; keptTasks?: number; threadsLeft?: number };
  };
  "thread.search": {
    params: { q: string };
    result: { results: { id: string; title: string; hits: string[] }[] };
  };
  /** 置顶 / 取消置顶（群列表微信式） */
  "thread.pin": {
    params: { id: string; pinned: boolean };
    result: { ok: boolean; pinned: boolean };
  };
  /**
   * 群公告 = 这个群的全局段（整体干什么 / 谁管哪段 / 接缝在哪 / 共享写入点归谁）。
   * 风铃每轮都能看见它——接缝没人接是并行协作的头号事故。
   */
  "thread.announcement": {
    params: { id: string; text: string };
    result: { ok: boolean; text: string };
  };
  /**
   * 终止本群所有进行中的工作（2026-11-15）：在跑的成员停机、当前回合中断、排队清空、
   * 心跳/巡检/验收叫醒全部停手——直到用户在这个群发出新消息才恢复。
   */
  "thread.halt": {
    params: { id?: string };
    result: { ok: boolean; stopped: number; threadId: string; error?: string };
  };
  /**
   * 成员档案全量（群聊模式：右键成员看"他是谁"）。
   * 岗位说明书 + 战绩 + 手上那张单。
   */
  "team.member.detail": {
    params: { teamId: string; name: string };
    result: {
      ok: boolean;
      error?: string;
      profile?: {
        name: string;
        role: string;
        /** 显式声明的注册角色 id（有就用它，没有才按岗位名推断） */
        roleId?: string;
        goal: string;
        boundaries: string[];
        tools: string[];
        model: string;
        limits: { maxTurns: number; budgetTokens: number; wallClockMin: number };
        outputContract: { deliverable: string; evidence: string[]; acceptance: string[] };
        escalateWhen: string;
        body: string;
        avatarId?: string;
      };
      record?: { tasks: number; accepted: number; rejected: number; escalations: number };
      job?: { id: string; title: string; status: string };
      /**
       * 角色识别结果（2026-11-20）：这个岗位名最终会被当成哪个注册角色、
       * 用哪个模板、置信多少。用户据此判断"这个成员的角色建得对不对"。
       */
      resolvedRole?: {
        roleId: string;
        name: string;
        domains: string[];
        /** 岗位模板相对路径（prompts/ 下）；自研角色为 null（走档案正文） */
        template: string | null;
        /** declared=显式声明 / inferred=按岗位名推断 / fallback=没匹配上，回落通用 */
        source: "declared" | "inferred" | "fallback";
        confidence: number;
        mixed: boolean;
        hits: string[];
      };
    };
  };
  /**
   * 工单详情（群聊模式：右键成员看"他在做什么"）。
   * 目标 / 完成标准 / 状态 / 工作区 / 交付物 / 卷宗时间线尾部。
   */
  "task.detail": {
    params: { taskId: string };
    result: {
      ok: boolean;
      error?: string;
      detail?: {
        id: string;
        title: string;
        member?: string;
        teamId: string;
        status: string;
        statusNote: string;
        goal?: string;
        acceptance: string[];
        brief?: string;
        workspaceRoot?: string;
        /** 派单时所在的项目名（冻结快照，2026-11-12） */
        projectName?: string;
        deliverables: { label: string; ref: string; bytes?: number }[];
        timeline: { at: string; kind: string; text: string }[];
      };
    };
  };
  /**
   * 用户催办（群聊模式：右键成员"催一下"）。
   * 催办本身不越权：话照转给成员（下一轮生效），由风铃决定要不要返工或改口径。
   */
  "task.nudge": {
    params: { taskId: string; note?: string };
    result: { ok: boolean; error?: string; member?: string };
  };
  /**
   * 某张工单的往来。工单在 A 会话派出、用户切到 B 会话后，
   * 当前 feed 里没有它的卡，只能按 task.threadId 回原会话读。
   */
  "task.feed": {
    params: { taskId: string };
    result: { cards: FeedCard[]; threadId?: string; threadTitle?: string };
  };
  /** 撤销上一轮的文件改动（检查点回滚：改过的还原、新建的删掉） */
  "session.undo": {
    params: Record<string, never>;
    result: { ok: boolean; restored?: number; removed?: number; error?: string };
  };
  /** 记住当前主题底色（首帧用，避免白闪/错色闪） */
  "app.appearance": {
    params: { mode: string; desk: string };
    result: { ok: boolean };
  };
  /** 打开一条证据（限定在该工单工作区内；越界拒绝） */
  "evidence.open": {
    params: { taskId: string; ref: string };
    result: { ok: boolean; error?: string };
  };
  /** 在系统文件管理器里定位一个交付物/证据（右键菜单"打开所在目录"，2026-11-13） */
  "app.revealPath": {
    params: { taskId: string; ref: string };
    result: { ok: boolean; error?: string };
  };
  /** 把一个卷宗内的 ref 解析成绝对路径（右键"复制路径"用，守卫同 evidence.open） */
  "app.resolveRef": {
    params: { taskId: string; ref: string };
    result: { ok: boolean; path?: string; exists?: boolean; error?: string };
  };
  /**
   * 从交付箱移除一条交付物（2026-11-13）。
   * deleteFile=true 时连磁盘文件一起删（只允许删本任务工作区内的原件，或本任务卷宗里的副本）。
   */
  "task.removeDeliverable": {
    params: { taskId: string; ref: string; deleteFile?: boolean };
    result: { ok: boolean; removedFile?: boolean; error?: string };
  };
  /**
   * 内置预览：主进程读文件内容，渲染层自己排版/高亮，不启动外部关联程序。
   * 路径守卫与 evidence.open 一致：只在 tasks/<taskId>/ 内解析。
   */
  "preview.read": {
    params: { taskId: string; ref: string };
    result: PreviewReadResult;
  };
  /** PDF 预览：在应用内开一个独立窗口用内置阅读器看（路径守卫与 preview.read 一致） */
  "preview.pdfWindow": {
    params: { taskId: string; ref: string };
    result: { ok: boolean; error?: string };
  };
  /** 打开数据目录 / 日志目录（系统文件管理器） */
  "app.openData": {
    params: { kind: "data" | "logs" };
    result: { ok: boolean; path: string };
  };
  /**
   * 排队输入（2026-11-20 扩展）：
   *  - list/clear/remove：查看 / 清空本群 / 撤回一条
   *  - update：改写一条排队内容
   *  - now：立即发送——停掉本群当前这一轮，把这条排到最前先发
   */
  "session.queue": {
    params: { action: "list" | "clear" | "remove" | "update" | "now"; id?: string; text?: string };
    result: { items: QueueItem[]; ok?: boolean; error?: string };
  };
  /**
   * 回答她升级上来的问题 / 对任务契约做决定。
   * question: answer 必须带 text；plan: start=开工、revise=带 text 改一版、reject=先不做
   */
  "decision.resolve": {
    params: {
      id: string;
      action: "answer" | "start" | "revise" | "reject";
      text?: string;
      /** 只对 deletion 审批有意义：批准并把这一族加入"以后都允许"（2026-11-14） */
      always?: boolean;
    };
    result: { ok: true } | { ok: false; error: string };
  };
  /** 你对工单的裁决（印章区）：验收归档 / 打回重做（§4.10.5 的"用户显式拍板"） */
  "task.decide": {
    params: {
      taskId: string;
      /** reopen = 把已归档的单拉回执行中（风铃代验判错时的唯一退路，只有用户能开） */
      action: "approve" | "reject" | "reopen";
      reason?: { what: string; expect: string; deadline: string };
    };
    result:
      | { ok: true; status: TaskStatus; escalated?: boolean }
      | { ok: false; error: string };
  };
  "config.get": {
    params: void;
    result: ModelConfigView;
  };
  "config.save": {
    params: {
      provider: string;
      baseUrl: string;
      model: string;
      apiKey?: string;
      /** 本机/局域网/非 HTTPS 端点必须显式确认风险 */
      riskAccepted?: boolean;
      /** safeStorage 不可用时明文落盘需显式确认 */
      plaintextOk?: boolean;
    };
    /** 换端点却留空 Key 时如实拒绝（旧 Key 不能带到新服务商） */
    result: { ok: true } | { ok: false; error: string };
  };
  "config.test": {
    params: { baseUrl: string; apiKey: string; model: string; riskAccepted?: boolean };
    result: { ok: true; latencyMs: number } | { ok: false; error: string };
  };

  // ---------- 模型库：多条配置 / 全局默认 / 每对话覆盖 ----------

  "model.list": {
    params: void;
    result: {
      models: ModelEntryView[];
      defaultModelId: string | null;
      threadModelId: string | null;
      activeModelId: string | null;
      threadTitle: string;
      /** 本机能否安全加密存 Key（false = 界面要展示「明文存储」确认框，审计 #9） */
      canEncrypt?: boolean;
    };
  };
  "model.save": {
    /** 不带 id = 新增；带 id = 编辑那条。apiKey 留空 = 沿用该条已保存的 Key */
    params: {
      id?: string;
      label: string;
      provider: string;
      baseUrl: string;
      model: string;
      apiKey?: string;
      /** 本机/局域网/非 HTTPS 端点必须显式勾选 */
      riskAccepted?: boolean;
      /** safeStorage 不可用（系统密钥环缺失）时明文落盘需显式勾选（审计 #9） */
      plaintextOk?: boolean;
    };
    result: { ok: true; id: string } | { ok: false; error: string };
  };
  "model.remove": {
    params: { id: string };
    result: { ok: true; defaultModelId: string | null } | { ok: false; error: string };
  };
  "model.setDefault": {
    params: { id: string };
    result: { ok: true } | { ok: false; error: string };
  };
  /** null = 这个对话跟随全局默认 */
  "model.setThread": {
    params: { id: string | null };
    result: { ok: true } | { ok: false; error: string };
  };
  "model.test": {
    /** 传 id 测已保存的 Key；不传 id 用表单里临时填的 Key 测 */
    params: { id?: string; baseUrl?: string; apiKey?: string; model?: string; riskAccepted?: boolean };
    result: { ok: true; latencyMs: number } | { ok: false; error: string };
  };
  /** 自定义 OpenAI 兼容端点：拉 /v1/models，不消耗 token */
  "model.discover": {
    params: {
      id?: string;
      baseUrl: string;
      apiKey?: string;
      /** 本机/局域网/非 HTTPS 端点必须显式确认风险，才允许把 Key 发过去探测 */
      riskAccepted?: boolean;
    };
    result:
      | { ok: true; models: { id: string; ownedBy?: string; created?: number }[]; latencyMs: number; url: string }
      | { ok: false; error: string };
  };
  /** 端点健康检查：/models 优先，失败再退回一次最小 chat 探针 */
  "model.health": {
    params: { id?: string; baseUrl?: string; apiKey?: string; model?: string; riskAccepted?: boolean };
    result:
      | { ok: true; latencyMs: number; modelCount?: number; via: "models" | "chat" }
      | { ok: false; error: string; latencyMs?: number };
  };
  /** 本机常见免费/本地网关探测（只 GET /models，不发 Key，不自动启动进程） */
  "gateway.list": {
    params: void;
    result: { gateways: GatewayView[] };
  };
  /** 打开外部说明页（只允许 http/https） */
  "app.openExternal": {
    params: { url: string };
    result: { ok: boolean; error?: string };
  };

  /** 偏好设置（M2-11 加软预算与备用模型；M3-08 加界面语言；截图加快捷键；M3-01 加心跳；语音播报 2026-11-13） */
  "config.prefs": {
    params: {
      autoStart: boolean;
      trayOnClose?: boolean;
      notify?: boolean;
      softBudgetTokens?: number;
      fallbackModel?: string;
      lang?: "zh" | "en";
      captureHotkey?: string;
      heartbeat?: boolean;
      /** 去 AI 味插件开关（2026-11-15）：只影响展示层文本，不动上下文与 token */
      humanizer?: boolean;
      voiceEnabled?: boolean;
      voiceId?: string;
      voiceRate?: string;
      voiceVolume?: string;
      voiceScope?: "brief" | "detail";
      voiceMaxChars?: number;
      voiceWhenHidden?: boolean;
      voiceProxy?: string;
      /** 顾问审阅（2026-11-14）：成员交回报后用另一个模型独立审一遍 */
      advisorEnabled?: boolean;
      /** 角色模型：值为模型库条目 id（advisor 已用；worker/smol/tiny 留位） */
      modelRoles?: Partial<Record<"worker" | "smol" | "advisor" | "tiny", string>>;
      /** 进度账本开关（2026-12-13）：默认 ON */
      ledgerOn?: boolean;
      /** 作战计划模式（2026-12-13）：auto=多步走规划员/单步跳过；inline=风铃自己出；off=关 */
      planMode?: "auto" | "inline" | "off";
      /** 风铃单轮工具轮次上限（4–80；触顶只总结不硬停） */
      maxAgentRounds?: number;
      /** 桌面壁纸路径（空 = 不用）；只存路径，图片内容走 app.readWallpaper */
      wallpaper?: string;
      /** 壁纸整体强度（50–100，下限锁死防止文字压不住对比度） */
      wallpaperStrength?: number;
      /** 壁纸分层配置：各表面不透明度百分比与模糊像素 */
      wallpaperLayers?: { rail?: number; paper?: number; blur?: number };
    };
    result: {
      ok: true;
      autoStart: boolean;
      trayOnClose: boolean;
      notify: boolean;
      softBudgetTokens: number;
      fallbackModel: string;
      lang: "zh" | "en";
      captureHotkey: string;
      heartbeat: boolean;
      /** 去 AI 味开关（2026-11-15）：与 humanizer.status 的 loaded 一起看才知道是否真生效 */
      humanizer?: boolean;
      voiceEnabled: boolean;
      voiceId: string;
      voiceRate: string;
      voiceVolume: string;
      voiceScope: "brief" | "detail";
      voiceMaxChars: number;
      voiceWhenHidden: boolean;
      voiceProxy: string;
      advisorEnabled: boolean;
      modelRoles?: Partial<Record<"worker" | "smol" | "advisor" | "tiny", string>>;
      maxAgentRounds: number;
    };
  };
  /** 语音：可选音色（Edge 神经音色 ID） */
  "voice.voices": {
    params: void;
    result: { voices: { id: string; label: string; locale: string }[] };
  };
  /** 语音：用户主动试听，绕过播报白名单与节流，失败如实回报 */
  "voice.preview": {
    params: { text: string; voiceId?: string; rate?: string; volume?: string; proxy?: string };
    result: { ok: boolean; error?: string };
  };
  /** 语音：立刻静音（设置里关开关 / 停止对话时也会自动触发） */
  "voice.stop": { params: void; result: { ok: boolean } };
  "voice.status": {
    params: void;
    result: { enabled: boolean; queued: number; lastError: string | null };
  };
  /** M3-08：当前界面语言的合并字典（内置 + 启用的语言包插件覆盖），渲染层按 lang 变化拉取 */
  "i18n.get": {
    params: void;
    result: {
      lang: "zh" | "en";
      strings: Record<string, string>;
      /** 参与合并的语言包插件 id（如实说明文案来源） */
      sources: string[];
    };
  };
  /** 清除已保存的 API Key（保留端点与模型） */
  "config.clearKey": {
    params: void;
    result: { ok: boolean };
  };
  /**
   * 去 AI 味插件状态（2026-11-15）：外部包 humanizer-stream 的真实加载情况。
   * 界面必须区分「用户关了」「没装」「在跑」三种——不装却显示"已启用"是最坏的一种谎。
   */
  "humanizer.status": {
    params: void;
    result: HumanizerStatus;
  };
  "session.new": {
    /** projectRoot：这个会话的工作区（开会话时选；不传 = 沿用当前） */
    params: { projectRoot?: string };
    result: { ok: true; threadId?: string };
  };
  /** 换当前会话的工作区：影响 @ 检索、附件、Pi 的 cwd、项目级插件与 MCP */
  "project.setRoot": {
    params: { root: string };
    result: {
      ok: boolean;
      root?: string;
      trusted?: boolean;
      /** 这个目录里"被信任才生效"的东西（2026-11-13）：空 = 信任与否无差别，不该报警 */
      gated?: { mcp: boolean; skills: boolean };
      /** 未信任且带项目级 MCP 时给出 server 清单全文（审计 #7：信任确认页要展示会跑什么命令，不只说"有配置"） */
      mcpServers?: { id: string; command: string; args: string[]; envKeys: string[] }[];
      error?: string;
      project?: { id: string; name: string };
    };
  };
  /** 这次不用工作区（临时对话）：主根清空，任务产出落卷宗沙箱 */
  "project.clearRoot": {
    params: void;
    result: { ok: boolean; error?: string };
  };
  /** 项目列表（2026-11-12）：同一个目录 = 同一个项目，跨群共享身份 */
  "project.list": {
    params: void;
    result: {
      projects: { id: string; name: string; path: string }[];
      current?: { id: string; name: string; path: string };
    };
  };
  /** 改项目显示名：所有绑在它上面的群一起变 */
  "project.rename": {
    params: { id: string; name: string };
    result: { ok: boolean; id?: string; name?: string; error?: string };
  };
  /** 当前群切到某个项目：主根跟着项目目录走 */
  "project.use": {
    params: { id: string };
    result: { ok: boolean; id?: string; name?: string; root?: string; error?: string };
  };
  /** 全局工作区偏好：默认主根 + 常用只读根（L0） */
  "workspace.prefs": {
    params: void;
    result: { defaultWorkspace?: string; knownReadRoots: string[] };
  };
  "workspace.savePrefs": {
    params: { defaultWorkspace?: string | null; knownReadRoots?: string[] };
    result: { ok: boolean; error?: string; defaultWorkspace?: string; knownReadRoots?: string[] };
  };
  /** 数据用量与保留策略（清理只碰过程文件，交付物与证据永久） */
  "data.usage": {
    params: void;
    result: {
      usage: {
        totalBytes: number;
        tasksBytes: number;
        scratchBytes: number;
        artifactsBytes: number;
        sandboxBytes: number;
        logsBytes: number;
        checkpointsBytes: number;
      };
      retention: { scratchDays: number; checkpointDays: number; logDays: number };
    };
  };
  "data.cleanup": {
    params: { retention?: { scratchDays?: number; checkpointDays?: number; logDays?: number } };
    result: { ok: true; freedBytes: number; removed: number };
  };
  /** 当前会话的根集合（主根 + 附加根）；readable/writable 是派生结果 */
  "workspace.get": {
    params: void;
    result: {
      primary?: string;
      extras: { path: string; mode: "rw" | "ro"; scope: string; label?: string }[];
      readable: string[];
      writable: string[];
    };
  };
  /** 给当前会话加一个附加根（rw 只能由用户入口调用；模型没有这个能力） */
  "workspace.addRoot": {
    params: {
      path: string;
      mode?: "rw" | "ro";
      scope?: "session" | "team" | "task";
      label?: string;
      /** 整盘只读需要用户显式确认 */
      allowDriveRoot?: boolean;
    };
    result: { ok: boolean; error?: string; roots?: string[] };
  };
  "workspace.removeRoot": {
    params: { path: string };
    result: { ok: boolean; error?: string; roots?: string[] };
  };
  /** 自绘标题栏（frame:false）：最小化 / 最大化还原 / 关闭（关闭尊重"关窗进托盘"设置） */
  "window.control": {
    params: { action: "minimize" | "maximize" | "close" | "query" };
    result: { ok: true; maximized: boolean };
  };
  /** 桌宠模式（P2）：独立透明置顶小窗，单击唤回主界面 */
  "pet.open": { params: void; result: { ok: boolean; error?: string } };
  "pet.close": { params: void; result: { ok: true } };
  "pet.focus": { params: void; result: { ok: true } };
  /** 已装插件（L0 可加载；L1/L2 先列出、标记待接入） */
  "plugins.list": {
    params: void;
    result: {
      plugins: {
        id: string;
        name: string;
        version: string;
        tier: string;
        enabled: boolean;
        loadable: boolean;
        description?: string;
        theme?: { name?: string; dark?: Record<string, string>; light?: Record<string, string> };
        /** L0 形态层：插件内 CSS 原文（渲染层注入 <style>，不经脚本求值） */
        style?: string;
        /**
         * L0 图标覆盖：图标名 → SVG 内联路径串。
         * 主进程已过 checkIconsFile（元素/事件/外链白名单），渲染层只当标记用。
         */
        icons?: Record<string, string>;
        /** M3-08：L0 语言包插件才有 */
        langs?: { lang: "zh" | "en"; strings: Record<string, string> }[];
        /** 占用的卡槽（设置页据此标注「全景台视图」等） */
        slots?: string[];
        /** 占内置视图卡槽时指名的视图 id */
        view?: string;
      }[];
      errors: string[];
    };
  };
  /**
   * IM 渠道（P14-2）：读状态 / 存飞书配置。
   *
   * **只回传"有没有配过 secret"，不回传明文**——凭据不下发渲染层是项目既有约定。
   */
  "im.status": {
    params: void;
    result: {
      bridgeEnabled: boolean;
      feishu: {
        appId: string;
        secretSet: boolean;
        allowOpenIds: string[];
        allowGroup: boolean;
        enabled: boolean;
        /** 见过的发送者（P18-2）：被白名单拒掉的也会记在这里 */
        seenSenders: { openId: string; chatType: string; at: string; inAllowList: boolean }[];
      } | null;
    };
  };
  /**
   * 飞书自检（P14-3）：用当前配置真连一次，把能查的都查掉。
   *
   * 返回逐步结果，界面直接展示——用户不用开命令行就能知道哪里配错了。
   */
  "im.checkFeishu": {
    params: { appId?: string; appSecret?: string };
    result: {
      steps: { label: string; ok: boolean; detail: string }[];
      /** 机器人的 open_id（提醒用户白名单要填自己的，不是这个） */
      botOpenId?: string;
      /**
       * 候选 open_id（P17-1）：open_id **按应用隔离**，别处抄来的必然对不上。
       * 这里用官方 API 列出机器人所在会话的成员，让用户直接选。
       */
      candidates?: { openId: string; source: string; maybeBot?: boolean }[];
      /** 给人看的诊断（权限没开、机器人没进会话等） */
      notes?: string[];
    };
  };
  /**
   * 其余国内渠道（P19-2）：钉钉 / QQ / 企业微信 / 微信。
   *
   * 它们共用一个形状，所以一个 RPC 管四个渠道——`channel` 决定写哪一格。
   * **只回传"有没有配过 secret"，不回传明文**（与飞书同一纪律）。
   */
  "im.statusSimple": {
    params: void;
    result: {
      channels: {
        channel: "dingtalk" | "qq" | "wecom" | "weixin";
        primary: string;
        secretSet: boolean;
        enabled: boolean;
        ownerUserId?: string;
        baseUrl?: string;
        approvedSenders?: string[];
      }[];
    };
  };
  "im.saveSimple": {
    params: {
      channel: "dingtalk" | "qq" | "wecom" | "weixin";
      primary: string;
      /** 空 = 不修改已存的 secret */
      secret?: string;
      enabled?: boolean;
      ownerUserId?: string;
      baseUrl?: string;
      approvedSenders?: string[];
    };
    result: { ok: boolean; error?: string };
  };
  "im.saveFeishu": {
    params: {
      appId: string;
      /** 空 = 不修改已存的 secret（用户只改别的字段时不必重输） */
      appSecret?: string;
      allowOpenIds: string[];
      allowGroup?: boolean;
      enabled?: boolean;
    };
    result: { ok: boolean; error?: string };
  };
  /**
   * 插件版本（P12-1）：列出历史版本 / 回滚到某一版。
   * 更新走 `plugins.import` 带 `override: true`（会先归档旧版）。
   */
  "plugins.versions": {
    params: { id: string };
    result: {
      versions: { dir: string; version: string; at: string; bytes: number }[];
      keep: number;
    };
  };
  /**
   * 插件详情「文件」页（2026-11-20）：列插件目录里的真实文件。
   * 只读、只列目录内文件、跳过 `state/` 这类私有运行态。
   */
  "plugins.files": {
    params: { id: string };
    result: {
      ok: boolean;
      error?: string;
      files: { path: string; bytes: number }[];
      /** 文件太多被截断（界面要如实说，不假装完整） */
      truncated?: boolean;
    };
  };
  /** 读插件里的一个文本文件（代码 / README / manifest）；二进制与超大文件如实拒绝 */
  "plugins.file": {
    params: { id: string; path: string };
    result: { ok: boolean; error?: string; text?: string; bytes?: number; truncated?: boolean };
  };
  /** 回滚到某个历史版本（注意：与插件集快照的 `plugins.rollback` 是两件事） */
  "plugins.rollbackVersion": {
    params: { id: string; versionDir: string };
    result: { ok: boolean; version?: string; issues: { stage: string; message: string }[] };
  };
  /**
   * 插件斜杠命令（P11-1）：指令台里选中后把 prompt 填进输入台。
   * 命令不执行代码，只提供一段预置文本。
   */
  "plugins.commands": {
    params: void;
    result: {
      commands: { id: string; name: string; description: string; prompt: string; pluginId: string; pluginName: string }[];
      errors: string[];
    };
  };
  /**
   * 导入插件包（P9-2）：`.zip` 文件或插件目录。
   * 失败时 issues 里给**具体到字段**的原因（不是笼统的"导入失败"）。
   */
  "plugins.import": {
    params: { path: string; override?: boolean };
    result: {
      ok: boolean;
      id?: string;
      issues: { stage: string; message: string }[];
    };
  };
  "plugins.toggle": {
    params: { id: string; enabled: boolean };
    /** pending=true：第三方 L1/L2 的启用已转成决策卡，等用户拍板，此刻尚未启用（P0-#4） */
    result: { ok: true; pending?: boolean };
  };
  /** 隔离试装：一次性进程里跑起来、调用一次、再杀干净（L2 走真实 MCP 握手） */
  "plugins.probe": {
    params: { id: string };
    result: { ok: boolean; detail: string };
  };
  /** 插件集指纹 / 安全模式 / 快照列表 */
  "plugins.status": {
    params: void;
    result: {
      fingerprint: string;
      count: number;
      safeMode: boolean;
      safeModeReason?: string;
      snapshots: { file: string; at: string; reason: string; count: number }[];
    };
  };
  /** 一键回滚：恢复启用状态快照（不动用户数据） */
  "plugins.rollback": {
    params: { file?: string };
    result: { ok: boolean; detail: string };
  };
  /** 安全模式开关：连续崩溃自动进入，退出只能由用户显式点（人与机器各一侧的闸门） */
  "plugins.safeMode": {
    params: { on: boolean };
    result: { ok: true };
  };
  /** ---------- M3-07 插件工坊：规格 → 草稿区 → 准入 → 启用（§4.11） ---------- */
  "workshop.create": {
    params: { title: string; kind: "L0" | "L1" | "L2"; spec: string; taskId?: string };
    result: {
      draftId: string;
      title: string;
      kind: "L0" | "L1" | "L2";
      taskId?: string;
      spec: string;
      createdAt: string;
      status: "draft" | "reviewed" | "enabled";
    };
  };
  "workshop.list": {
    params: void;
    result: {
      drafts: {
        draftId: string;
        title: string;
        kind: "L0" | "L1" | "L2";
        taskId?: string;
        createdAt: string;
        status: "draft" | "reviewed" | "enabled";
      }[];
    };
  };
  /** 准入审查（静态流水线）：manifest / 禁项 / 冲突 / 自研追溯，分档强度 */
  "workshop.review": {
    params: { draftId: string };
    result: {
      ok: boolean;
      verdict: "approved" | "rejected";
      tier: "L0" | "L1" | "L2";
      findings: { ok: boolean; text: string }[];
      /** Q6 定稿 C：只有 L0 允许她自启用 */
      selfEnable: boolean;
    };
  };
  /** 迁入插件库：L1/L2 必须 byUser=true（用户点启用）；L0 可由风铃自启用（记审计） */
  "workshop.promote": {
    params: { draftId: string; byUser: boolean };
    result: { ok: true; id: string; tier: "L0" | "L1" | "L2"; byUser: boolean };
  };
  "workshop.discard": {
    params: { draftId: string };
    result: { ok: true };
  };
  /** 磁盘上的 U 档插件（渲染层只拿 manifest + iframe 文档，不碰文件系统） */
  "ui.plugins": {
    params: void;
    result: {
      plugins: {
        id: string;
        name: string;
        version: string;
        slots: UiSlot[];
        source: "official" | "third-party";
        sandbox: boolean;
        description?: string;
        /** iframe 文档内容（已按白名单校验过 manifest） */
        html?: string;
        /**
         * iframe 文档的 `lynn-plugin://` 地址（渲染层优先用它，html 只作兜底）。
         * 为什么不再用 srcDoc：srcdoc 继承宿主 CSP，插件内联脚本会被整段拦掉。
         */
        url?: string;
        /** 独立工作台（U 档）：title/icon/entry + 文档内容与协议地址 */
        workbench?: {
          title: string;
          icon: string;
          entry: string;
          sidebar: true;
          html: string;
          url?: string;
        };
        /** 声明 stage.console 时的内置视图 id（渲染层注册表里的键） */
        view?: string;
        /** 插件档位 */
        tier?: string;
        /** 启用状态（主进程 _state.json 唯一真相） */
        enabled?: boolean;
      }[];
      errors: string[];
    };
  };

  /**
   * 工作台动作（U 档插件 iframe → 内核的白名单动作闸口）。
   *
   * iframe 拿不到 L1 工具，只能经这里申请：内核把动作收敛到白名单，并每次都重新确认
   * 相关插件仍处于启用态——停用后残留的 iframe 也动不了内核。
   */
  "ui.panelAction": {
    params: {
      requestId?: string;
      /** 发起动作的 U 档插件 id（当前只有官方清理面板） */
      plugin: string;
      /** 白名单动作：只读扫描 / 干跑 / 真清 / 任务产物深清理 / 资源报告 */
      action: "scan" | "dryRun" | "clean" | "deepClean" | "report";
    };
    result:
      | { ok: true; requestId?: string; value: unknown }
      | {
          ok: false;
          error: string;
          requestId?: string;
          /** tool_disabled = 配套 L1 工具未启用，工作台应显示「去启用」入口 */
          errorCode?: "tool_disabled" | "plugin_disabled" | "unauthorized";
        };
  };
}

export type RpcMethod = keyof RpcContracts;

/** 渲染层 preload 暴露的调用签名 */
export type RpcClient = <M extends RpcMethod>(
  method: M,
  ...args: RpcContracts[M]["params"] extends void ? [] : [RpcContracts[M]["params"]]
) => Promise<RpcContracts[M]["result"]>;

export interface LynnBridge {
  rpc: RpcClient;
  /** 订阅内核事件；返回取消订阅函数 */
  onEvent: (cb: (ev: KernelEvent) => void) => () => void;
  /** 语音播报专用通道（合成好的 MP3 或停止信号）；返回取消订阅函数 */
  onVoice: (cb: (ev: VoicePlayEvent) => void) => () => void;
  /**
   * 渲染层异常上报（可选）：白屏时代没有现场，报错只能靠猜。
   * 上报内容落 `<数据根>/logs/renderer.log`，一行一个 JSON。
   */
  logError?: (payload: { kind: "error" | "rejection" | "react"; message: string; stack?: string; source?: string }) => void;
}

declare global {
  interface Window {
    lynn: LynnBridge;
  }
}

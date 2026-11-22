/**
 * stage.view 数据桥协议（2026-11-21 契约升级）。
 *
 * `stage.view` 是 M0 冻结白名单里"第三方可注册"的整屏舞台卡槽，但渲染层一直没实现它——
 * 插件声明了也无处挂载。本次把它做实：U 档插件自带 iframe 文档，铺满主舞台，
 * 与任务台 / 全景台（stage.console）并列出现在视图切换器里。这不算破约：
 * 卡槽名与"第三方可注册"的语义都是 v1 冻结承诺里的原文，本次只是把承诺兑现。
 *
 * 数据从哪来（与 ConsoleViewProps 同一条纪律——视图不自己取数）：
 *  - 快照与事件订阅在 App 里已经拉好，iframe **拿不到 window.lynn**，也永远拿不到通用 RPC；
 *  - 宿主把 Desk 模型（与任务台/全景台同一份只读数据）按帧推给 iframe，内核事件原样转发；
 *  - 插件 → 宿主只有一条 `stage-ready`（晚启动的脚本用它让宿主补发一次 init + 快照）。
 *
 * 消息一律带 `lynn: true` 与 `plugin` id；宿主校验 e.source 与 id 才收，插件侧同理。
 * 纯逻辑模块：主进程不参与（桥在渲染层 iframe 与宿主之间），node 测试直接覆盖消息形状。
 */

/** iframe → 宿主：插件文档就绪，请求补发一次 init + 快照 */
export type StageReadyMsg = { lynn: true; type: "stage-ready"; plugin: string };

/**
 * iframe → 宿主：请求退回任务台。
 *
 * 为什么必须有这条（2026-11-21 实测踩到）：整屏舞台视图会随 Desk 一起换掉顶栏切换器，
 * 插件若忘记自备退出钮，用户就被困在插件视图里——composer 卸载、命令面板也随 Desk
 * 卸载，唯一出口是去能力中心停用插件，而能力中心也在 Desk 里。死路。
 * 插件视图必须自带「退回任务台」钮，经此消息请宿主切换。
 */
export type StageExitMsg = { lynn: true; type: "stage-exit"; plugin: string };

/**
 * iframe → 宿主：请求执行一个**已申报**的动作（2026-11-21 功能通道）。
 *
 * 只读的桥写不了东西，整屏视图就只是海报。动作走申报制：manifest 里
 * `contributes.actions` 逐项申报（安装时展示给用户，与 L1 permissions 同一哲学），
 * 宿主只放行「已申报 ∧ 在注册表里」的动作，参数经注册表整形后才进真实 RPC。
 * 插件永远拿不到通用 RPC——它能调的只有这张表。
 */
export type StageActionMsg = {
  lynn: true;
  type: "stage-action";
  plugin: string;
  action: string;
  requestId: string;
  params?: Record<string, unknown>;
};

/** 宿主 → iframe：动作回执（requestId 一一对应） */
export type StageActionResultMsg = {
  lynn: true;
  type: "stage-action-result";
  plugin: string;
  requestId: string;
  ok: boolean;
  value?: unknown;
  error?: string;
};

/** 宿主 → iframe 的全部消息 */
export type StageHostMsg = StageInitMsg | StageSnapshotMsg | StageEventMsg | StageActionResultMsg;

/** 宿主 → iframe：身份 + 主题令牌整表（主题变化时重发，插件据此重涂画布） */
export type StageInitMsg = {
  lynn: true;
  type: "stage-init";
  plugin: string;
  /** 与 workbench 同一套令牌名；bg 是"整屏画布该涂的底色"（= --desk） */
  theme: Record<string, string>;
};

/** 宿主 → iframe：Desk 模型整帧（结构化克隆直传；宿主侧按 STAGE_SNAPSHOT_DEBOUNCE_MS 合并） */
export type StageSnapshotMsg = { lynn: true; type: "stage-snapshot"; plugin: string; desk: unknown };

/** 宿主 → iframe：内核事件原样转发（流式补字等还没合并进快照的增量靠它保实时） */
export type StageEventMsg = { lynn: true; type: "stage-event"; plugin: string; ev: unknown };

/** 快照推送的合并窗口：与任务台 DELTA 帧节奏同量级，流式正文不至于一字一帧 */
export const STAGE_SNAPSHOT_DEBOUNCE_MS = 150;

/** 宿主 → iframe 的三条消息 */
export function stageInitMsg(plugin: string, theme: Record<string, string>): StageInitMsg {
  return { lynn: true, type: "stage-init", plugin, theme };
}

export function stageSnapshotMsg(plugin: string, desk: unknown): StageSnapshotMsg {
  return { lynn: true, type: "stage-snapshot", plugin, desk };
}

export function stageEventMsg(plugin: string, ev: unknown): StageEventMsg {
  return { lynn: true, type: "stage-event", plugin, ev };
}

export function stageActionResultMsg(
  plugin: string,
  requestId: string,
  ok: boolean,
  value?: unknown,
  error?: string,
): StageActionResultMsg {
  return { lynn: true, type: "stage-action-result", plugin, requestId, ok, ...(value !== undefined ? { value } : {}), ...(error ? { error } : {}) };
}

/**
 * 宿主收消息的白名单：只认 stage-ready / stage-exit，且 plugin id 必须对上。
 * 调用方必须先校验 e.source 是自己的 iframe；来源不对的消息一律忽略。
 */
export function isStageReadyMsg(d: unknown, pluginId: string): d is StageReadyMsg {
  if (typeof d !== "object" || d === null) return false;
  const m = d as Record<string, unknown>;
  return m.lynn === true && m.type === "stage-ready" && m.plugin === pluginId;
}

/** 白名单第二条：stage-exit（退回任务台）。目标固定 desk——视图间互切是切换器的职责 */
export function isStageExitMsg(d: unknown, pluginId: string): d is StageExitMsg {
  if (typeof d !== "object" || d === null) return false;
  const m = d as Record<string, unknown>;
  return m.lynn === true && m.type === "stage-exit" && m.plugin === pluginId;
}

/**
 * 白名单第三条：stage-action（已申报动作）。requestId 必须是字符串（回执一一对应靠它）。
 */
export function isStageActionMsg(d: unknown, pluginId: string): d is StageActionMsg {
  if (typeof d !== "object" || d === null) return false;
  const m = d as Record<string, unknown>;
  return (
    m.lynn === true &&
    m.type === "stage-action" &&
    m.plugin === pluginId &&
    typeof m.action === "string" &&
    typeof m.requestId === "string" &&
    (m.params === undefined || (typeof m.params === "object" && m.params !== null && !Array.isArray(m.params)))
  );
}

/**
 * 已开放的动作注册表（契约的一部分，冻结在测试里）。
 *
 * 开放原则：只开「任务台/全景台本来就会做、且结果能从快照看出来」的动作；
 * 参数在宿主侧整形 + 收紧（trim、截断、枚举校验），插件传什么都不能注入别的意图。
 * 新增动作 = 在这张表加一行 + 文档登记，绝不开"任意 RPC 透传"的口子。
 */
export interface StageActionDef {
  id: string;
  /** 目标 RPC（渲染层宿主持有 window.lynn.rpc，主进程不经手） */
  rpc: string;
  /** 粗粒度整形 + 校验；返回 null = 参数不合法，直接回执失败 */
  shape: (params: Record<string, unknown>) => Record<string, unknown> | null;
}

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

export const STAGE_ACTION_DEFS: Record<string, StageActionDef> = {
  /** 下令 / 发消息进当前群（mode 只认 queue | steer） */
  send: {
    id: "send",
    rpc: "feed.send",
    shape: (p) => {
      const text = str(p.text, 4000);
      if (!text) return null;
      const mode = p.mode === "steer" ? "steer" : "queue";
      return { text, mode };
    },
  },
  /** 处理挂起的裁决（问题 / 契约 / 审批）：answer | start | revise | reject */
  "decision.resolve": {
    id: "decision.resolve",
    rpc: "decision.resolve",
    shape: (p) => {
      const id = str(p.id, 200);
      const action = p.action;
      if (!id || (action !== "answer" && action !== "start" && action !== "revise" && action !== "reject")) return null;
      const text = str(p.text, 2000);
      return { id, action, ...(text ? { text } : {}) };
    },
  },
  /** 验收 / 打回（打回必须带三要素，后端会校验） */
  "task.decide": {
    id: "task.decide",
    rpc: "task.decide",
    shape: (p) => {
      const taskId = str(p.taskId, 200);
      const action = p.action;
      if (!taskId || (action !== "approve" && action !== "reject")) return null;
      const r = p.reason as Record<string, unknown> | undefined;
      const reason =
        r && typeof r === "object" && typeof r.what === "string" && typeof r.expect === "string" && typeof r.deadline === "string"
          ? { what: str(r.what, 500), expect: str(r.expect, 500), deadline: str(r.deadline, 200) }
          : undefined;
      return { taskId, action, ...(reason ? { reason } : {}) };
    },
  },
  /** 停一张在跑的单 */
  "task.cancel": {
    id: "task.cancel",
    rpc: "task.cancel",
    shape: (p) => {
      const taskId = str(p.taskId, 200);
      return taskId ? { taskId } : null;
    },
  },
  /** 停止当前回合 */
  abort: { id: "abort", rpc: "session.abort", shape: () => ({}) },
};

/** 动作 id 清单（manifest 申报与校验都用它） */
export const STAGE_ACTION_IDS: readonly string[] = Object.keys(STAGE_ACTION_DEFS);

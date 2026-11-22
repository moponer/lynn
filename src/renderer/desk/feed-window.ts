/**
 * 对话流的渲染窗口（2026-11-17 P6-2 / 18 章 F2 的 C1/C2/C3/C5）。
 *
 * 为什么把这些从组件里抽出来：它们是**纯逻辑**，却住在 `FeedView` 的渲染体里，
 * 于是既没法单测（项目还没有 RTL），也没法 memo。抽成纯函数之后：
 *  - C1「两个错误同时存在会丢一个」——可以用用例直接钉住；
 *  - C2「visibleCount 无上限」——可以断言到顶就不再涨；
 *  - C3「每帧从尾扫」——现在只依赖 (cards, collapseHistory)，可记忆；
 *  - C5「awaitingLynn 渲染内算」——同样变成可记忆的纯函数。
 * 组件只负责把这些结果画出来。
 */

import type { FeedCard } from "../../shared/contract";

/**
 * 按 seq 稳定排序（P1-E，2026-11-22）。
 *
 * 为什么：卡片物理位置会被"结论挪末/进度贴底"搬动，顺序不能只信数组位置。
 * seq 是落卡/搬卡时赋予的逻辑序；缺 seq 的卡（老数据）用其原索引兜底。
 * 稳定：seq 相同（如贴 live 的进度卡与 live）保持原数组顺序。
 */
export function orderBySeq<T extends { seq?: number }>(cards: readonly T[]): T[] {
  return [...cards]
    .map((c, i) => ({ c, i }))
    .sort((a, b) => {
      const sa = typeof a.c.seq === "number" ? a.c.seq : a.i;
      const sb = typeof b.c.seq === "number" ? b.c.seq : b.i;
      if (sa !== sb) return sa - sb;
      return a.i - b.i;
    })
    .map((x) => x.c);
}

/** 一页补回多少条 */
export const FEED_PAGE_SIZE = 80;
/** 渲染窗口上限（C2）：到顶后不再加，防止 DOM 里挂着全部历史 */
export const FEED_MAX_VISIBLE = 400;
/** 最多钉几张可行动错误卡（C1）：原来只钉 1 张，两个错误同时存在时会丢一个 */
export const FEED_MAX_PINNED = 3;

/** 分割点 = 最后一条「你」的消息（C3：只依赖 cards 与开关，可记忆） */
export function feedSplitIndex(cards: readonly FeedCard[], collapseHistory: boolean | undefined): number {
  if (!collapseHistory) return -1;
  for (let i = cards.length - 1; i >= 0; i -= 1) {
    if (cards[i].kind === "user") return i;
  }
  return -1;
}

/** 群里被 @ 的消息是否还没人接（C5）：出错的卡不算回应 */
export function feedAwaitingLynn(visible: readonly FeedCard[]): Set<string> {
  const set = new Set<string>();
  let answered = false;
  for (let i = visible.length - 1; i >= 0; i -= 1) {
    const c = visible[i];
    if (c.code) continue;
    if (c.author?.kind === "lynn" || (c.kind === "lynn" && (c.text ?? "").trim())) {
      answered = true;
      continue;
    }
    if (c.kind === "user" && c.mentions?.length && !answered) set.add(c.id);
  }
  return set;
}

export interface FeedWindow {
  /** 折叠点（-1 = 不折叠） */
  split: number;
  /** 折叠起来的历史条数 */
  historyCount: number;
  /** 当前窗口的底座（折叠生效时是 cards 的后半段） */
  base: readonly FeedCard[];
  /** 窗口内最近 N 条 */
  recent: readonly FeedCard[];
  /** 钉在顶部的可行动错误卡（≤3，且不与 recent 重复） */
  pinned: readonly FeedCard[];
  /** 真正渲染的列表 = pinned + recent */
  visible: readonly FeedCard[];
  /** 渲染窗口是否已到上限（到了就不再加页） */
  capped: boolean;
  /** 还能再补多少条（到上限后为 0） */
  moreAvailable: number;
}

export interface FeedWindowOptions {
  collapseHistory?: boolean;
  showHistory?: boolean;
  visibleCount: number;
}

/**
 * 算一次窗口。纯函数：给定同样的输入永远同样的输出（因此可以被 memo / 单测）。
 */
export function feedWindow(cards: readonly FeedCard[], opts: FeedWindowOptions): FeedWindow {
  // P1-E：先按 seq 排成权威顺序，再做窗口切分（切分点/最近 N 条都基于正确顺序）。
  const ordered = orderBySeq(cards);
  const split = feedSplitIndex(ordered, opts.collapseHistory);
  const historyCount = split > 0 ? split : 0;
  const base =
    opts.collapseHistory && !opts.showHistory && split > 0 ? ordered.slice(split) : ordered;
  const capped = opts.visibleCount >= FEED_MAX_VISIBLE;
  const recent = base.slice(-Math.min(opts.visibleCount, FEED_MAX_VISIBLE));

  /**
   * C1：可行动的错误卡即使被折进「历史」也要留在屏上（用户刚发新消息，上一条 429/5xx 的
   * 重试入口不能凭空消失）。原来 `slice(-1)` 只留最后一张 —— 两个错误并存时**丢一个**。
   * 现在取最近 3 张，并且跳过已经在 recent 里的（不重复渲染）。
   */
  const recentIds = new Set(recent.map((c) => c.id));
  const pinned = ordered
    .filter((c) => c.kind === "system" && Boolean(c.code) && Boolean(c.action) && c.action !== "none")
    .filter((c) => !recentIds.has(c.id))
    .slice(-FEED_MAX_PINNED);

  const visible = pinned.length ? [...pinned, ...recent] : recent;
  return {
    split,
    historyCount,
    base,
    recent,
    pinned,
    visible,
    capped,
    moreAvailable: Math.max(0, Math.min(base.length - opts.visibleCount, FEED_MAX_VISIBLE - opts.visibleCount)),
  };
}

/** 下一窗口的条数：有上限，到顶就不再涨（C2） */
export function nextVisibleCount(current: number): number {
  return Math.min(FEED_MAX_VISIBLE, current + FEED_PAGE_SIZE);
}

/**
 * 合并连续的系统消息（2026-11-20）。
 *
 * 为什么：心跳巡检、群公告、清理提示这类系统事件常连着来两三条，
 * 每条都占一行"系统 + 时间 + 正文"，把真正的对话挤得没地方 —— 那是纯噪音。
 *
 * 规则（保守，不改语义）：
 *  · 只有**相邻**且**同 tone** 的系统消息合并；
 *  · 合并后保留第一条的 id / 时间，正文用换行拼接；
 *  · 带 action 的**不合并**（它可能有"去处理"按钮，合并会让按钮指向不明）；
 *  · 错误（bad）不合并 —— 每条错误都要单独看见。
 */
/**
 * 终态索引表（P1-#17② 渲染热修，2026-11-22）：jobId → 该 job 最后一张「非进度」卡的下标。
 *
 * 为什么：进度卡的"执行中"判定（F1）要知道"同一 job 在**本卡之后**是否已出现终态卡
 * （回报/审查/拦截等）。原实现是每张进度卡 mergedVisible.slice(i+1).some(...) ——
 * 流式期每 80ms 全量 reconcile，每张卡各扫一遍尾部，卡多时是 O(n²)。
 * 现在每帧建一次表 O(n)，组件查表 O(1)：
 *   hasLaterFinal = (map.get(jobId) ?? -1) > i
 *
 * 语义与原扫描**逐条等价**：任何带相同 jobId 且 badge≠"进度"（badge 缺省按"工具"）的卡
 * 都算终态；没有 jobId 的卡不入表。正序遍历、后写覆盖，留下的自然是最后一条的下标。
 * 纯函数：只依赖 cards，可被 useMemo 记忆、可被单测钉住。
 */
export function buildFinalIndexMap(cards: readonly FeedCard[]): Map<string, number> {
  const map = new Map<string, number>();
  for (let i = 0; i < cards.length; i += 1) {
    const c = cards[i];
    if (c.jobId != null && (c.badge ?? "工具") !== "进度") map.set(c.jobId, i);
  }
  return map;
}

export function mergeSystemCards(cards: readonly FeedCard[]): FeedCard[] {
  const out: FeedCard[] = [];
  for (const c of cards) {
    const prev = out[out.length - 1];
    const mergeable =
      c.kind === "system" &&
      prev?.kind === "system" &&
      (prev.systemTone ?? "notice") === (c.systemTone ?? "notice") &&
      !c.code &&
      !prev.code &&
      (!c.action || c.action === "none") &&
      (!prev.action || prev.action === "none");
    if (mergeable) {
      out[out.length - 1] = { ...prev, text: `${prev.text ?? ""}\n${c.text ?? ""}` };
      continue;
    }
    out.push(c);
  }
  return out;
}
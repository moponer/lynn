/**
 * 对话流卡片的 id / seq 归一化（2026-11-22）。
 *
 * ## 为什么需要它
 *
 * 实机症状：同一个群里消息「两条两条」地重复显示，重启界面后就不见了；整个对话流
 * 顺序也是乱的。查盘发现根因是**卡片 id 重复**：
 *
 *  - 内核每起一轮 `submitTurn` 都把当时的 `cardSeq` 拷进 `activeTurn`。轮次内部的卡
 *    走 `activeTurn.cardSeq` 自增，可 `this.cardSeq` 一直没跟着走；轮次收尾只清掉
 *    `activeTurn`，**从不把计数写回** `this.cardSeq`。于是下一轮又从同一个旧值起算，
 *    每轮都产出 c-1, c-2, c-3…… 同一个 feed 里出现多组相同 id。
 *  - `moveCardToEnd`（收轮时把她的结论挪到末尾）还会把 `card.id` 改成 `c-<新 seq>`，
 *    而别的轮次恰好也可能用这个号 —— id 再次相撞。
 *  - renderer 用 `key={card.id}`，重复 key 会让 React 把同一张卡渲染成两条；
 *    `orderBySeq` 又按重复的 seq 排序，把不同轮次的消息穿插在一起 —— 这就是"脏"。
 *
 * ## 这个模块做什么
 *
 * 纯函数、确定性：同一份输入永远得到同一份输出。
 *  - **丢掉完全相同的重复条目**（同 id + 同内容 + 同时间 + 同 seq）：那是同一张卡被
 *    重复落进了数组；
 *  - **id 有重复**：按数组顺序重发唯一 id / seq（同一份文件每次读都得到同样的结果，
 *    所以反复 load 不会漂移）；
 *  - **只有 seq 重复**：id 不动，只把 seq 重排成 1..N，保住"按 seq 排序"的语义。
 *
 * 这样即使老盘里已经写进了撞车的数据，重启一次也会被修干净；新数据则由内核
 * `nextSeqIn()` 从 feed 里现算下一号，不再依赖会和 feed 分叉的计数器。
 */
import type { FeedCard } from "./contract";

/** 从 `c-123` 取出数字序号；不是这个形状就是 0（老卡/手写 id） */
export function cardNum(card: { id?: string; seq?: number }): number {
  const n = Number(/^c-(\d+)$/.exec(String(card?.id ?? ""))?.[1] ?? 0);
  const s = typeof card?.seq === "number" && Number.isFinite(card.seq) ? card.seq : 0;
  return Math.max(n, s);
}

/** 一张卡的内容指纹：用来识别"同一张卡被重复落盘"（不含 id/seq —— 那两个正是坏掉的字段） */
function contentSignature(c: FeedCard): string {
  return [
    c.kind,
    c.badge ?? "",
    c.title ?? "",
    c.text ?? "",
    c.body ?? "",
    c.createdAt ?? "",
    c.jobId ?? "",
    c.author?.kind ?? "",
    c.author?.name ?? "",
  ].join("\u0001");
}

/** 有没有相同 id（同一 id 出现两次以上） */
function hasDuplicateIds(cards: readonly FeedCard[]): boolean {
  const seen = new Set<string>();
  for (const c of cards) {
    if (seen.has(c.id)) return true;
    seen.add(c.id);
  }
  return false;
}

/** 有没有相同 seq（只统计真正的数字 seq） */
function hasDuplicateSeqs(cards: readonly FeedCard[]): boolean {
  const seen = new Set<number>();
  for (const c of cards) {
    if (typeof c.seq !== "number") continue;
    if (seen.has(c.seq)) return true;
    seen.add(c.seq);
  }
  return false;
}

/**
 * 归一化一组 feed 卡片（纯函数，不改入参）。
 * 返回新数组；已经干净时原样返回（同一引用，便于 memo / 快速判断）。
 */
export function normalizeFeedCards(cards: readonly FeedCard[]): FeedCard[] {
  // 0) 快速判脏：只做一次 id/seq 的 Set 扫描（不拼字符串），干净就直接返回原引用。
  //    这一步必须便宜——它挂在高频的 deskFromSnapshot 上（流式期每秒十几次）。
  const idSeen = new Set<string>();
  const seqSeen = new Set<number>();
  let dirty = false;
  for (const c of cards) {
    if (idSeen.has(c.id)) { dirty = true; break; }
    idSeen.add(c.id);
    if (typeof c.seq === "number") {
      if (seqSeen.has(c.seq)) { dirty = true; break; }
      seqSeen.add(c.seq);
    }
  }
  if (!dirty) return cards as FeedCard[];

  // 1) 脏数据才走重活：先丢掉"完全相同的重复条目"（同 id + 同内容指纹）。
  const seen = new Set<string>();
  const deduped: FeedCard[] = [];
  for (const c of cards) {
    const key = `${c.id ?? ""}\u0000${contentSignature(c)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(c);
  }

  const dupId = hasDuplicateIds(deduped);
  const dupSeq = hasDuplicateSeqs(deduped);
  if (!dupId && !dupSeq) {
    return deduped.length === cards.length ? (cards as FeedCard[]) : deduped;
  }

  // 2) 按数组顺序重排 seq = 1..N（数组顺序就是实际追加/搬卡后的顺序）。
  //    有重复 id 时连 id 一起重发（id 是 React key 与渲染层 upsert 的身份，必须唯一）。
  return deduped.map((c, i) => {
    const seq = i + 1;
    const next: FeedCard = { ...c, seq };
    if (dupId) next.id = `c-${seq}`;
    return next;
  });
}

/** 卡片列表里的最大序号（id 与 seq 都算），新卡据此 +1，保证不撞 */
export function maxCardNum(cards: readonly FeedCard[]): number {
  let max = 0;
  for (const c of cards) {
    const n = cardNum(c);
    if (n > max) max = n;
  }
  return max;
}

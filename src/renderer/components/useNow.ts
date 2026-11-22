import { useCallback, useSyncExternalStore } from "react";

/**
 * 共享节拍器（2026-11-21）。
 *
 * 病灶：全景台的时钟此前是 ConsoleDesk 自己的 `useState(clock)` + 1s interval。
 * 结果是**每秒把整棵三栏树重渲染一遍**（战局卡片、产出柜、球面外层全跟着跑），
 * 流式期再叠上 80ms 一次的快照，主线程直接打满 —— 这就是"切过去卡一下"的余震。
 *
 * 现在：同一个间隔的订阅者共用一个 interval，各自只重渲染自己那一小块。
 *  · 时钟 / 已用时 → 1000ms（同一个桶，共用一条定时器）
 *  · 卡住时长 → 30000ms（分钟级信息，没必要每秒算）
 * 没有订阅者时定时器自动停（切走视图不留空转 interval）。
 *
 * 为什么用 useSyncExternalStore 而不是 useState：快照就是桶里的 `at`，
 * 同一帧内多次读必须给出同一个值，否则 React 会认为外部数据不稳定。
 */
interface Bucket {
  at: number;
  subs: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
}

const buckets = new Map<number, Bucket>();

function bucketOf(ms: number): Bucket {
  let b = buckets.get(ms);
  if (!b) {
    b = { at: Date.now(), subs: new Set(), timer: null };
    buckets.set(ms, b);
  }
  return b;
}

/**
 * 订阅一个节拍。返回退订函数。
 *
 * 导出它是为了让测试能**真的**验证"同间隔共用一个定时器 / 没人订阅就停"，
 * 而不是对着源码正则猜。渲染层只通过 useNow 用它。
 */
export function subscribeTicks(ms: number, cb: () => void): () => void {
  // ms <= 0 = 暂停：不建桶、不建定时器，回调永不被叫
  if (ms <= 0) return () => {};
  const b = bucketOf(ms);
  b.subs.add(cb);
  if (b.timer === null) {
    b.at = Date.now();
    b.timer = setInterval(() => {
      b.at = Date.now();
      for (const f of b.subs) f();
    }, ms);
  }
  return () => {
    b.subs.delete(cb);
    if (b.subs.size === 0 && b.timer !== null) {
      clearInterval(b.timer);
      b.timer = null;
    }
  };
}

/** 当前桶的时刻；ms <= 0 时给一个固定值（暂停态不该随渲染变化） */
export function tickSnapshot(ms: number): number {
  if (ms <= 0) return SERVER_NOW;
  return bucketOf(ms).at;
}

/** 正在跑几个定时器（测试用；也方便排查"切走之后还有没有空转"） */
export function activeTickTimers(): number {
  let n = 0;
  for (const b of buckets.values()) if (b.timer !== null) n += 1;
  return n;
}

/** SSR 测试只取一次固定值：返回变化的 Date.now() 会让 React 判定快照不稳定 */
const SERVER_NOW = Date.now();

/**
 * 当前时刻（毫秒），按 `ms` 共享节拍刷新。
 * @param ms 节拍间隔；`<= 0` 表示暂停（视图不可见时别空转），同值订阅者共用一个 interval
 */
export function useNow(ms = 1000): number {
  const sub = useCallback((cb: () => void) => subscribeTicks(ms, cb), [ms]);
  const snap = useCallback(() => tickSnapshot(ms), [ms]);
  return useSyncExternalStore(sub, snap, () => SERVER_NOW);
}

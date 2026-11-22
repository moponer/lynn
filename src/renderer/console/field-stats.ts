import { useCallback, useSyncExternalStore } from "react";

/**
 * 态势球读数（节点 / 链路）的外部小仓库（2026-11-21）。
 *
 * 病灶：`<Field onStats={setStats} />` 把读数 setState 在 ConsoleDesk 上，
 * 而 Field 每 900ms 上报一次 —— 于是**每 0.9 秒整棵三栏树重渲染一次**，
 * 只为了更新右下角那三个数字。
 *
 * 现在：Field 写进这个模块级仓库，只有真正显示读数的那个小节点订阅它。
 * 与 useNow 同一套理由（useSyncExternalStore 保证同一帧读到同一个快照）。
 */
export interface FieldStats {
  nodes: number;
  links: number;
}

const EMPTY: FieldStats = { nodes: 0, links: 0 };
let current: FieldStats = EMPTY;
const subs = new Set<() => void>();

/** Field 每 900ms 调一次；值没变就不通知（避免无意义重渲染） */
export function setFieldStats(next: FieldStats): void {
  if (next.nodes === current.nodes && next.links === current.links) return;
  current = next;
  for (const cb of subs) cb();
}

/** 视图卸载时清零：下次进来先显示 0，等第一帧上报（不沿用上一个群的读数） */
export function resetFieldStats(): void {
  if (current === EMPTY) return;
  current = EMPTY;
  for (const cb of subs) cb();
}

/** 订阅读数变化（导出给测试与需要读一次的地方用） */
export function subscribeFieldStats(cb: () => void): () => void {
  subs.add(cb);
  return () => {
    subs.delete(cb);
  };
}

/** 读一次当前值（测试断言"值没变不通知"时要用） */
export function readFieldStats(): FieldStats {
  return current;
}

export function useFieldStats(): FieldStats {
  const snap = useCallback(() => current, []);
  return useSyncExternalStore(subscribeFieldStats, snap, () => EMPTY);
}

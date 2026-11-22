import { useCallback, useSyncExternalStore } from "react";

/**
 * 「当前哪个舞台在屏幕上」的外部小仓库（2026-11-21）。
 *
 * 为什么不用 props：舞台改成了 keep-alive（切走的视图不卸载），隐藏那一栏被
 * <Freeze> 冻住 —— 它的 props 不再更新（这正是省掉重渲染的目的）。但"我被藏起来了"
 * 这条信号必须**穿得过冻结**：画布要停 rAF、时钟要停跳。
 *
 * 外部仓库 + useSyncExternalStore 正好满足：订阅者会绕过 memo / 冻结元素自己重渲染。
 * 与 useNow / field-stats 同一套理由。
 */
/**
 * 初值取本地记的视图（与 App 的 STAGE_KEY 同一个键）。
 *
 * 为什么在这里读而不是等 App 的 effect：首帧就要正确 —— 否则用户记着全景台，
 * 启动那一刻任务台的动效层会先按"可见"跑起来，再被 effect 改成不可见，白烧几帧。
 * 键名是渲染层内部的约定，两处必须一致（这里只读不写）。
 */
function initialStage(): string {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem("lynn.stage.view") || "desk" : "desk";
  } catch {
    return "desk";
  }
}

let current = initialStage();
const subs = new Set<() => void>();

export function setVisibleStage(id: string): void {
  if (current === id) return;
  current = id;
  for (const cb of subs) cb();
}

function subscribe(cb: () => void): () => void {
  subs.add(cb);
  return () => {
    subs.delete(cb);
  };
}

/** 这个舞台现在是否在屏幕上。SSR（组件测试）里恒为 true：没有"隐藏"这回事 */
export function useStageVisible(id: string): boolean {
  const sub = useCallback((cb: () => void) => subscribe(cb), []);
  const snap = useCallback(() => current === id, [id]);
  return useSyncExternalStore(sub, snap, () => true);
}

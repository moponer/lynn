import { useRef, type ReactNode } from "react";

/**
 * 冻结子树（2026-11-21，keep-alive 的配套件）。
 *
 * 舞台 keep-alive 之后，隐藏的那一栏仍然挂在树上。问题不是"占内存"，而是
 * **它还会跟着 desk 快照一起重渲染**：全景台在后台时，每来一帧快照照样要把
 * 战局卡、产出柜、流水全部重算一遍 —— 优化等于没做。
 *
 * 实现是最朴素的"同一份元素引用"：React 在父级重渲染时，如果拿到的子元素
 * 与上一次**是同一个对象**（===），就跳过这棵子树的渲染。冻结时把元素锁进 ref，
 * 外面 desk 怎么变都传不进来；解冻时立刻换回最新的那棵。
 *
 * 为什么不用 React 的 <Offscreen>/<Activity>：两者都还没进稳定公开 API
 * （unstable_ 前缀，且随小版本改名），桌面端不能押在上面。
 *
 * 边界（如实写清）：被冻住的子树**自己的** effect / 定时器 / rAF 照常运行。
 * 所以隐藏的舞台必须自己停画布与时钟 —— 那部分由 components/stage-visibility
 * 的外部仓库负责（订阅能绕过冻结触发重渲染）。
 */
export function Freeze({ frozen, children }: { frozen: boolean; children: ReactNode }) {
  const cached = useRef<ReactNode>(children);
  if (!frozen) cached.current = children;
  return <>{cached.current}</>;
}

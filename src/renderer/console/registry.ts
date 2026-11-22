import { lazy, type ComponentType } from "react";
import type { ConsoleViewProps } from "./types";

/**
 * 内置全景台视图注册表（`stage.console` 卡槽的唯一出口）。
 *
 * 为什么不收插件代码：整屏主视图要读快照、订阅事件、画 Canvas，这些都在宿主进程里，
 * iframe 沙箱（U 档）拿不到。所以插件只在 manifest 里写「占这个卡槽 + 用哪个视图」，
 * 组件永远来自这张表——插件换成注册表里不存在的 view id 就渲染空，不回落也不报错。
 *
 * 新增视图 = 在下面加一行（注册表是唯一改点，卡槽与插件格式都不用动）。
 *
 * 按需加载（P1-#18，2026-11-22）：ConsoleDesk 约 88 KB 且只有装了官方全景台插件、
 * 用户切到 console 视图才渲染，改 React.lazy 拆出独立块，不再压进入口 chunk。
 * **渲染方必须包 <Suspense>**（App.tsx 的 ConsoleHost 处已包，fallback 是全景台骨架）；
 * 以后往这张表加视图，同样用 lazy + 渲染处 Suspense，别改回静态 import。
 */
const ConsoleDesk = lazy(() => import("./ConsoleDesk").then((m) => ({ default: m.ConsoleDesk })));

export const CONSOLE_VIEWS: Record<string, ComponentType<ConsoleViewProps>> = {
  console: ConsoleDesk,
};

/** 取视图组件；未知 id 返回 null（调用方渲染空，等价于没装插件） */
export function consoleViewOf(id: string | undefined): ComponentType<ConsoleViewProps> | null {
  if (!id) return null;
  return CONSOLE_VIEWS[id] ?? null;
}

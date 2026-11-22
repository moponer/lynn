/**
 * 上下文容量卡（2026-11-21）组件测试。
 *
 * 只测 SSR 结构与内容（无 RTL，见 helpers/render-ssr.mjs 头注）：
 *  · 触发按钮必须渲染出来，且带可访问名（纯图标按钮，屏幕阅读器靠 aria-label 读）；
 *  · 卡片是 createPortal 弹层，SSR 下未展开时 portal 不渲染内容——所以这里只断言按钮，
 *    内容断言放到 kernel 计算的单测里（contextCapacity 的数值口径才是关键）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { loadModule, render, textOf } from "./helpers/render-ssr.mjs";

const mod = await loadModule("src/renderer/components/ContextCapacityCard.tsx");

const cap = {
  window: 1000190,
  percent: 4.7,
  used: 47090,
  systemTokens: 2200,
  toolTokens: 8500,
  mcpTokens: 1200,
  skillTokens: 300,
  messageTokens: 18000,
  otherTokens: 0,
  toolCount: 27,
  lynnTotal: 47090,
  members: [{ name: "小陈", teamId: "team-1", tokens: 12000, cacheRead: 9000, hitRate: 75 }],
  memberTotal: 12000,
  grandTotal: 59090,
  memberHasData: true,
};

test("上下文容量卡：渲染出带可访问名的触发按钮", () => {
  const html = render(mod.ContextCapacityCard, { capacity: cap });
  // SSR 下没有 i18n Provider，t() 回退到 key 本身（所以断言 key，不断言译文）
  assert.match(html, /aria-label="ctxcap\.open"/, "纯图标按钮必须有 aria-label");
  assert.match(html, /ctxcap/, "外层容器要有 ctxcap 类");
  assert.match(html, /<svg/, "按钮里要有图标");
});

test("上下文容量卡：空数据也不崩（members 为空、percent 未知）", () => {
  const empty = { ...cap, percent: null, used: null, members: [], memberTotal: 0, grandTotal: cap.lynnTotal, memberHasData: false };
  const html = render(mod.ContextCapacityCard, { capacity: empty });
  assert.match(html, /aria-label="ctxcap\.open"/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { loadModule, render, textOf } from "./helpers/render-ssr.mjs";

/**
 * 对话流顶部摘要条（Stage 3，2026-11-26）：只测 SSR 结构与内容。
 * 用户抱怨"没重点没层次"，这条摘要条负责把目标/在办/待拍板固定在第一屏。
 */

const { FeedSummaryBar } = await loadModule("src/renderer/desk/FeedSummaryBar.tsx");
const { I18nProvider } = await loadModule("src/renderer/i18n.tsx");

const withI18n = (child) => render(I18nProvider, { strings: {}, children: child });

const ledger = {
  objective: "把桌面端做出来并能跑",
  generatedAt: "2026-11-26T00:00:00.000Z",
  tasks: [
    { id: "t-1", title: "骨架", status: "in_progress", attempt: 1, rejectRounds: 0, evidence: { verified: 0, total: 0 }, notDone: [], updatedAt: "" },
    { id: "t-2", title: "验收", status: "in_review", attempt: 1, rejectRounds: 0, evidence: { verified: 1, total: 1 }, notDone: [], updatedAt: "" },
    { id: "t-3", title: "旧单", status: "done", attempt: 1, rejectRounds: 0, evidence: { verified: 1, total: 1 }, notDone: [], updatedAt: "" },
  ],
};

test("摘要条：目标 + 在办 2（done 不计）+ 跑 1 + 待拍板 1", () => {
  const text = textOf(
    withI18n(
      createElement(FeedSummaryBar, {
        ledger,
        pendingCount: 1,
        runningCount: 1,
        onOpenLedger: () => {},
        onOpenPending: () => {},
      }),
    ),
  );
  assert.match(text, /把桌面端做出来并能跑/);
  assert.match(text, /在办 2/, "done 不该计入在办");
  assert.match(text, /跑 1/);
  assert.match(text, /待你拍板 1/);
});

test("摘要条：空群且无待拍板 → 不渲染", () => {
  const html = withI18n(createElement(FeedSummaryBar, { ledger: undefined, pendingCount: 0, runningCount: 0 }));
  assert.equal(html, "", "空群不占地方");
});

test("摘要条：有目标但无待拍板 → 不显示拍板 chip", () => {
  const text = textOf(withI18n(createElement(FeedSummaryBar, { ledger, pendingCount: 0, runningCount: 0 })));
  assert.match(text, /在办 2/);
  assert.ok(!text.includes("待你拍板"), "没有待拍板就不显示 chip");
});

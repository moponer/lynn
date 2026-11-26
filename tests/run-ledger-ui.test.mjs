import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { loadModule, render, textOf } from "./helpers/render-ssr.mjs";

/**
 * 运行台账面板（P3，2026-11-26）：只测 SSR 结构与内容（无 RTL）。
 * 数据形状与内核 SessionLedger 一致：目标 / 在办单 / 下一步 / 重锚提示。
 */

const { RunLedger } = await loadModule("src/renderer/desk/RunLedger.tsx");
const { I18nProvider } = await loadModule("src/renderer/i18n.tsx");

const ledger = {
  objective: "给 C 盘三份材料出对账表",
  generatedAt: "2026-11-26T00:00:00.000Z",
  reanchorPending: true,
  nextAction: "先处理 t-2 的缺口",
  tasks: [
    {
      id: "t-2",
      title: "核对表 A",
      member: "阿岚",
      status: "in_review",
      attempt: 2,
      rejectRounds: 0,
      evidence: { verified: 2, total: 3 },
      notDone: ["缺日期列"],
      updatedAt: "2026-11-26T00:00:00.000Z",
    },
  ],
};

function withI18n(child) {
  return render(I18nProvider, { strings: {}, children: child });
}

test("RunLedger：目标 / 在办单 / 下一步 / 重锚提示", () => {
  const text = textOf(withI18n(createElement(RunLedger, { ledger, onSelect: () => {} })));
  assert.match(text, /给 C 盘三份材料出对账表/);
  assert.match(text, /核对表 A/);
  assert.match(text, /阿岚/);
  assert.match(text, /第 2 次/);
  assert.match(text, /1 项未完成：缺日期列/);
  assert.match(text, /先处理 t-2 的缺口/);
  assert.match(text, /重锚/);
  assert.match(text, /2\/3/, "证据计数要露出来");
});

test("RunLedger：空台账给空态，不画假目标", () => {
  const text = textOf(withI18n(createElement(RunLedger, { ledger: undefined, onSelect: () => {} })));
  assert.match(text, /还没有运行台账/);
});

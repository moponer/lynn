import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { loadModule, render, textOf } from "./helpers/render-ssr.mjs";

/**
 * 待拍板独立条（Stage 3，2026-11-26）：只测 SSR 结构与内容。
 * 把「等你拍板」从对话流水里提出来、固定在输入框上方。
 */

const { PendingStrip } = await loadModule("src/renderer/desk/PendingStrip.tsx");
const { I18nProvider } = await loadModule("src/renderer/i18n.tsx");
const withI18n = (child) => render(I18nProvider, { strings: {}, children: child });

const decision = (id, q) => ({ id, kind: "question", who: "风铃", at: "", question: q, checks: [] });
const job = (id, title) => ({ id, teamId: "t", title, status: "in_review", statusLabel: "", group: "review", action: "accept" });

test("待拍板条：裁决 + 待验收合并计数，只露前 2 条 + 还有 N 件", () => {
  const text = textOf(
    withI18n(
      createElement(PendingStrip, {
        decisions: [decision("d1", "要不要拆单"), decision("d2", "选哪个端点")],
        jobs: [job("j1", "核对表 A"), job("j2", "核对表 B")],
        onOpen: () => {},
      }),
    ),
  );
  assert.match(text, /待你拍板 4 件/);
  assert.match(text, /要不要拆单/);
  assert.match(text, /选哪个端点/);
  assert.match(text, /另有 2 件/);
  assert.match(text, /去处理/);
});

test("待拍板条：什么都没有 → 不渲染", () => {
  assert.equal(withI18n(createElement(PendingStrip, { decisions: [], jobs: [], onOpen: () => {} })), "");
});

test("待拍板条：只有待验收（无裁决）也显示", () => {
  const text = textOf(
    withI18n(createElement(PendingStrip, { decisions: [], jobs: [job("j1", "只有验收")], onOpen: () => {} })),
  );
  assert.match(text, /待你拍板 1 件/);
  assert.match(text, /只有验收/);
});

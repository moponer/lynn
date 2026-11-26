import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { loadModule, render, textOf, countOf } from "./helpers/render-ssr.mjs";

/** 技术细节折叠渲染：正文是人话，原文挂在"查看依据"里默认收起 */

const feedMod = await loadModule("src/renderer/desk/Feed.tsx");
const { I18nProvider } = await loadModule("src/renderer/i18n.tsx");
const withI18n = (child) => render(I18nProvider, { strings: {}, children: child });

test("detail：有 detail 时渲染折叠入口，原文在 details 内", () => {
  const card = {
    id: "c1",
    kind: "tool",
    badge: "汇报",
    title: "测试",
    createdAt: "2026-11-26T19:31:00.000Z",
    text: "看完了，是空壳。",
    detail: "【完成】详见 F:\\proxy\\facts\\a.md，第 8 轮。",
  };
  const html = withI18n(createElement(feedMod.FeedView, { cards: [card] }));
  assert.match(textOf(html), /看完了，是空壳/);
  assert.match(textOf(html), /查看依据/);
  assert.ok(countOf(html, "detail-fold") >= 2, "要有 detail-fold 容器");
});

test("detail：没有 detail 时不渲染折叠入口", () => {
  const card = {
    id: "c1",
    kind: "lynn",
    createdAt: "2026-11-26T19:31:00.000Z",
    text: "看完了。",
  };
  const html = withI18n(createElement(feedMod.FeedView, { cards: [card] }));
  assert.ok(!textOf(html).includes("查看依据"));
});

test("detail 默认收起：details 无 open 属性", () => {
  const card = {
    id: "c1",
    kind: "tool",
    badge: "汇报",
    title: "测试",
    createdAt: "2026-11-26T19:31:00.000Z",
    text: "人话结论",
    detail: "技术原文一段很长的内容……",
  };
  const html = withI18n(createElement(feedMod.FeedView, { cards: [card] }));
  const m = /<details class="detail-fold"([^>]*)>/.exec(html);
  assert.ok(m, "要有 detail-fold");
  assert.ok(!/open/.test(m[1]), "默认不能展开");
});

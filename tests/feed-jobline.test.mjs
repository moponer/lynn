import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { loadModule, render, textOf, countOf } from "./helpers/render-ssr.mjs";

/**
 * 任务线分组（Stage 3，2026-11-26）：同一 jobId 的多张卡前插一条「任务线 · 标题」线头，
 * 让对话流有层次，而不是一堆同宽同色的卡连成一片。
 * 只有 ≥2 张卡的线才画线头，避免散卡也顶着分隔。
 */

const feedMod = await loadModule("src/renderer/desk/Feed.tsx");
const { I18nProvider } = await loadModule("src/renderer/i18n.tsx");
const withI18n = (child) => render(I18nProvider, { strings: {}, children: child });

const card = (id, jobId, text) => ({
  id,
  kind: "lynn",
  badge: "汇报",
  createdAt: "2026-11-26T12:00:00.000Z",
  jobId,
  text,
});

const renderFeed = (cards, jobTitles) =>
  withI18n(
    createElement(feedMod.FeedView, {
      cards,
      jobTitles,
      collapseHistory: false,
    }),
  );

test("任务线：同一 jobId 的 3 张卡 → 1 条线头显示标题", () => {
  const cards = [card("c1", "j1", "第一张"), card("c2", "j1", "第二张"), card("c3", "j1", "第三张")];
  const html = renderFeed(cards, { j1: "桌面端骨架" });
  const text = textOf(html);
  assert.match(text, /任务线/);
  assert.match(text, /桌面端骨架/);
  assert.equal(countOf(html, 'class="feed-jobline"'), 1, "3 张同线只画一条线头");
});

test("任务线：2 个 jobId 各 2 张 → 2 条线头", () => {
  const cards = [
    card("c1", "j1", "A1"),
    card("c2", "j1", "A2"),
    card("c3", "j2", "B1"),
    card("c4", "j2", "B2"),
  ];
  const html = renderFeed(cards, { j1: "任务甲", j2: "任务乙" });
  const text = textOf(html);
  assert.match(text, /任务甲/);
  assert.match(text, /任务乙/);
  assert.equal(countOf(html, 'class="feed-jobline"'), 2);
});

test("任务线：只有 1 张卡的 jobId 不画线头（散卡不占地方）", () => {
  const cards = [card("c1", "j1", "孤卡"), card("c2", "j2", "另一孤卡")];
  const html = renderFeed(cards, { j1: "甲", j2: "乙" });
  assert.equal(countOf(html, 'class="feed-jobline"'), 0);
});

test("任务线：没传 jobTitles 也能画线头（回退显示 jobId）", () => {
  const cards = [card("c1", "j1", "一"), card("c2", "j1", "二")];
  const text = textOf(renderFeed(cards));
  assert.match(text, /任务线/);
  assert.match(text, /j1/, "无标题时回退显示 id");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { loadModule, render, textOf, countOf } from "./helpers/render-ssr.mjs";

/**
 * 原型 B 的人话化渲染（2026-11-26）：
 *  - 风铃长话只露结论前两句，其余收进"展开"
 *  - 派单卡展开只给一句"让 X 去 Y"，四段简报收进"查看任务简报"
 * 只测 SSR 结构与内容（无 RTL）。
 */

const feedMod = await loadModule("src/renderer/desk/Feed.tsx");
const { I18nProvider } = await loadModule("src/renderer/i18n.tsx");
const withI18n = (child) => render(I18nProvider, { strings: {}, children: child });

const longSpeech =
  "现状底稿我读了：确认是 Electron 空壳，只有 4 个 IPC，模式/系统代理/TUN 全缺。" +
  "这张单的事实部分可用，未核对的项它自己标了「待补」，我不再让分析师重跑一遍。" +
  "我把缺口并入实现阶段，下一步排两张单——主进程控制面、渲染层分屏。" +
  "另外代理节点的配置我顺手核了一遍，broker 端口是 9097，别跟体检器搞混。" +
  "你点头我就开工；要加减哪块直接说。";

const lynnCard = (text) => ({
  id: "c1",
  kind: "lynn",
  createdAt: "2026-11-26T19:31:00.000Z",
  text,
});

test("风铃长话：默认只露前两句，带展开按钮", () => {
  const html = withI18n(createElement(feedMod.FeedView, { cards: [lynnCard(longSpeech)] }));
  const text = textOf(html);
  assert.match(text, /确认是 Electron 空壳/, "结论要露出来");
  assert.match(text, /展开全文/, "要有展开入口");
  assert.ok(!text.includes("你点头我就开工"), "末句不该默认露出");
});

test("风铃短话：不折叠，全文显示", () => {
  const short = "好。我先让人把现状摸清楚。";
  const text = textOf(withI18n(createElement(feedMod.FeedView, { cards: [lynnCard(short)] })));
  assert.match(text, /我先让人把现状摸清楚/);
  assert.ok(!text.includes("展开全文"), "短话不该有展开");
});

test("派单卡：默认收起，摘要不铺四段简报", () => {
  const card = {
    id: "d1",
    kind: "tool",
    badge: "派单",
    title: "前端现状分析 · task-mwxh1983-1",
    createdAt: "2026-11-26T19:28:00.000Z",
    meta: "工具：read_file、list_dir",
    body:
      "【目标】摸清 desktop-client 与网络体检器的真实现状\n" +
      "【完成标准】产出可核对的现状底稿\n" +
      "【材料与位置】F:\\proxy\\desktop-client\n" +
      "【限制】只读，不改文件",
  };
  const html = withI18n(createElement(feedMod.FeedView, { cards: [card] }));
  // 派单卡默认收起（details），摘要行只给"前端现状分析"
  assert.match(textOf(html), /前端现状分析/);
  assert.ok(!textOf(html).includes("只读，不改文件"), "四段简报不该默认露出");
});

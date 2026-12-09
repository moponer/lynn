import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * 菜单内部滚动不该关掉菜单（2026-12-09 用户：模型列表一滚就消失）。
 *
 * 症状：输入栏的模型菜单模型一多就要滚，可滚轮一动整个菜单当场关闭，
 * 后面的模型永远够不到。
 *
 * 根因：Menu 用 `window.addEventListener("scroll", onClose, true)` 在**捕获阶段**
 * 监听文档滚动，本意是"页面滚了、fixed 菜单坐标失效，所以收起来"。但捕获阶段
 * 连**菜单自己内部**的滚动也会收到——而 `.modelmenu` 正是靠 `overflow-y: auto`
 * 滚的。菜单内滚动时它的 fixed 坐标一点没变，关掉纯属误伤。
 *
 * 为什么用源码断言而不是渲染测试：本机没有 RTL/jsdom（见 AGENTS.md 第 6 节），
 * `react-dom/server` 只出结构、不跑事件，覆盖不了滚动。这类"事件语义"回归
 * 只能钉住实现里那两个关键点，防止有人把监听改回无条件 onClose。
 */

const root = path.resolve(import.meta.dirname, "..");
const menuSrc = fs.readFileSync(path.join(root, "src/renderer/components/Menu.tsx"), "utf-8");
const cssSrc = fs.readFileSync(path.join(root, "src/renderer/styles/dispatch.css"), "utf-8");

test("Menu 的滚动监听放行菜单内部的滚动", () => {
  // 滚动处理必须是带判断的函数，而不是直接把 onClose 挂上去
  assert.match(
    menuSrc,
    /const\s+onScroll\s*=\s*\(e:\s*Event\)\s*=>\s*\{[\s\S]*?box\.current\?\.contains\(node\)[\s\S]*?return;[\s\S]*?\}/,
    "Menu 的 onScroll 必须在事件来自菜单内部时提前返回，否则菜单里一滚就关",
  );
  // 挂的必须是 onScroll；挂回 onClose 就等于退回旧 bug
  assert.match(menuSrc, /addEventListener\("scroll",\s*onScroll,\s*true\)/);
  assert.match(menuSrc, /removeEventListener\("scroll",\s*onScroll,\s*true\)/);
  assert.doesNotMatch(
    menuSrc,
    /addEventListener\("scroll",\s*onClose/,
    "不能把 onClose 直接挂到 scroll 上：捕获阶段会把菜单内部滚动也当成页面滚动",
  );
});

test("模型菜单能滚，且滚到底不把滚轮传导给页面", () => {
  const rule = cssSrc.match(/\.modelmenu\s*\{[^}]*\}/);
  assert.ok(rule, "dispatch.css 里应有 .modelmenu 规则");
  assert.match(rule[0], /overflow-y:\s*auto/, "模型菜单列表要能滚动");
  assert.match(
    rule[0],
    /overscroll-behavior:\s*contain/,
    "滚到底继续滚不能传导给页面，否则又会被当成页面滚动而关闭菜单",
  );
});

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as path from "node:path";

/**
 * 桌面壁纸的层级契约（2026-11-20）。
 *
 * 这一条已经被"修"过两次都没修对：每次都在改 .ledger / .sheet 的不透明度，
 * 而真正挡住壁纸的是更外面那层不透明底板（.scene 整窗外壳、.center 中栏）。
 * 壁纸层是 #root 里的负 z-index 子层，边框底板一抹不透明就整块盖住，
 * 表现就是"上传了壁纸，一点反应都没有"。
 *
 * 这里只锁两条**机制**，不锁具体数值（数值由设置页滑块决定）：
 *   1) 壁纸层沉在内容之下 → #root 必须自建层叠上下文，且 --z-wall 为负；
 *   2) 底板让开 → 开壁纸时 .scene / .center 的底色必须透明。
 */
const root = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf-8");

/** 把样式表切成 { sel, body }（与 check-design.mjs 同一套朴素切法） */
function blocks(text) {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  const out = [];
  let i = 0;
  for (;;) {
    const open = code.indexOf("{", i);
    if (open === -1) return out;
    const sel = code.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    while (j < code.length && depth > 0) {
      if (code[j] === "{") depth += 1;
      else if (code[j] === "}") depth -= 1;
      j += 1;
    }
    out.push({ sel, body: code.slice(open + 1, j - 1) });
    i = j;
  }
}

const dispatch = blocks(read("src/renderer/styles/dispatch.css"));
const tokens = read("src/renderer/styles/tokens.css");

test("壁纸层沉在内容之下：--z-wall 为负，#root 开壁纸时自建层叠上下文", () => {
  const zWall = tokens.match(/--z-wall:\s*(-?\d+)/);
  assert.ok(zWall, "tokens.css 里找不到 --z-wall");
  assert.ok(Number(zWall[1]) < 0, "壁纸层必须是负层级，否则会盖在内容上面");

  const rootRule = dispatch.find(
    (b) => /\[data-wallpaper=["']on["']\]\s+#root$/.test(b.sel.trim()) && /z-index:\s*0/.test(b.body),
  );
  assert.ok(rootRule, "缺少 html[data-wallpaper=on] #root { position: relative; z-index: 0 }：负层会穿透到 body 背景之下");
  assert.match(rootRule.body, /position:\s*relative/, "#root 必须 position: relative 才形成层叠上下文");
});

test("底板让开：.scene 透明；.center 是纸面（2026-11-20 新层次模型）", () => {
  const ruleOf = (base) =>
    dispatch.find(
      (b) =>
        /\[data-wallpaper=["']on["']\]/.test(b.sel) &&
        new RegExp("(?:^|[,\\s>])\\." + base + "(?![\\w-])").test(b.sel),
    );
  const scene = ruleOf("scene");
  assert.ok(scene && /background:\s*transparent/.test(scene.body), "缺少 .scene 透明：整窗外壳会盖住壁纸");
  /**
   * 中栏从「全透」改成了「纸面」（2026-11-20 用户定调）：
   * 正文直接压在照片深色块上读不清，所以 .center 固定 ≥90% 纸色。
   * 这里锁的是"有纸面底色"，不再是"透明"——否则等于把新设计判红。
   */
  const center = ruleOf("center");
  assert.ok(center, "缺少 .center 的纸面规则");
  assert.match(center.body, /background:\s*color-mix\(/, ".center 必须有纸面底色，正文才读得清");
  assert.doesNotMatch(center.body, /background:\s*transparent/, ".center 不许全透：正文会压在壁纸深色块上");
});
test("壁纸/值台的 .right 花名册不会命中控制台数据流", () => {
  // 事故：Stream 的容器类名是 `cs-flow ${side}`，多出一个裸 right；
  // html[data-wallpaper="on"] .right（0,2,1）压过 .cs-map-wrap > .cs-flow（0,2,0），
  // 于是球面右侧的数据流被铺上 78% 底板 + 模糊，看起来像"右侧一块白板挡住地球"。
  // 注释里会引用"旧写法"作为说明，检查前先把注释去掉，避免被注释本身判红
  const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "");
  const stream = stripComments(read("src/renderer/console/Stream.tsx"));
  assert.match(stream, /cs-flow-left/, "左流要用带前缀的侧别类名");
  assert.match(stream, /cs-flow-right/, "右流要用带前缀的侧别类名");
  assert.doesNotMatch(stream, /cs-flow\s+\$\{side\}/, "数据流容器不许再拼裸的 left/right 类名");

  const css = stripComments(read("src/renderer/console/console.css"));
  assert.doesNotMatch(css, /\.cs-flow\.(left|right)\b/, "选择器不许再写 .cs-flow.left / .cs-flow.right（会被 .right 规则连坐）");
});

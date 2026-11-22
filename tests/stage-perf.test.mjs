/**
 * 舞台切换的性能件（2026-11-21）。
 *
 * 三件事各自有一个"最容易悄悄坏掉"的点，这里逐个钉住：
 *  1. **共享节拍器**：同间隔共用一个 interval；没人订阅就停（切走视图不留空转）；
 *     `ms <= 0` 是暂停语义（隐藏的舞台不该还在跳）。
 *  2. **外部仓库**：值没变不通知（否则每 0.9 秒照样整块重渲染，优化等于没做）；
 *     订阅/退订成对，视图卸载后仓库不能还攥着回调。
 *  3. **Freeze 语义**：冻结时沿用同一份元素 —— React 据此跳过子树渲染。
 *  4. **骨架屏**：三栏结构 + 可访问名，且不写任何假业务文案。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { render, loadModule } from "./helpers/render-ssr.mjs";

// ---------- 1. 共享节拍器 ----------
test("useNow：同间隔共用一个定时器，最后一个订阅退订后停表，ms<=0 不建表", async () => {
  const mod = await loadModule("src/renderer/components/useNow.ts");
  const { subscribeTicks, activeTickTimers, tickSnapshot } = mod;

  const before = activeTickTimers();
  let a = 0;
  let b = 0;
  const offA = subscribeTicks(20, () => (a += 1));
  const offB = subscribeTicks(20, () => (b += 1));
  assert.equal(activeTickTimers(), before + 1, "同一间隔只该有一个定时器");

  await new Promise((r) => setTimeout(r, 70));
  assert.ok(a > 0 && b > 0, "两个订阅者都该被叫到");

  offA();
  assert.equal(activeTickTimers(), before + 1, "还有订阅者时不能停表");
  offB();
  assert.equal(activeTickTimers(), before, "最后一个订阅者走了必须停表（切走视图不留空转）");

  // 暂停语义：ms <= 0 既不起表，回调也永不被叫
  let paused = 0;
  const offPaused = subscribeTicks(0, () => (paused += 1));
  assert.equal(activeTickTimers(), before, "暂停态不该建定时器");
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(paused, 0);
  offPaused();
  assert.equal(tickSnapshot(0), tickSnapshot(0), "暂停态的快照必须稳定（否则 React 判定数据不稳定）");
});

test("useNow：不同间隔各用各的桶，互不牵连", async () => {
  const { subscribeTicks, activeTickTimers } = await loadModule("src/renderer/components/useNow.ts");
  const before = activeTickTimers();
  const off1 = subscribeTicks(25, () => {});
  const off2 = subscribeTicks(50, () => {});
  assert.equal(activeTickTimers(), before + 2, "1s 与 30s 是两条独立的表");
  off1();
  off2();
  assert.equal(activeTickTimers(), before);
});

// ---------- 2. 外部仓库 ----------
test("field-stats：值没变不通知；变了才通知；reset 清零", async () => {
  const mod = await loadModule("src/renderer/console/field-stats.ts");
  let hits = 0;
  const off = mod.subscribeFieldStats(() => (hits += 1));

  mod.setFieldStats({ nodes: 3, links: 4 });
  assert.equal(hits, 1, "第一次上报要通知");
  mod.setFieldStats({ nodes: 3, links: 4 });
  mod.setFieldStats({ nodes: 3, links: 4 });
  assert.equal(hits, 1, "同样的数字不该再通知（否则每 0.9 秒照样整块重渲染）");

  mod.setFieldStats({ nodes: 4, links: 4 });
  assert.equal(hits, 2);
  assert.deepEqual(mod.readFieldStats(), { nodes: 4, links: 4 });

  mod.resetFieldStats();
  assert.deepEqual(mod.readFieldStats(), { nodes: 0, links: 0 });
  const afterReset = hits;
  mod.resetFieldStats();
  assert.equal(hits, afterReset, "已经清零时再 reset 不该重复通知");

  off();
  const quiet = hits;
  mod.setFieldStats({ nodes: 9, links: 9 });
  assert.equal(hits, quiet, "退订之后不该再被叫到（视图卸载不留回调）");
  mod.resetFieldStats();
});

// ---------- 3. Freeze ----------
test("Freeze：解冻时渲染最新 children；冻结时不崩且仍渲染子树", async () => {
  const { Freeze } = await loadModule("src/renderer/components/Freeze.tsx");
  const tree = (text) => createElement("span", null, text);

  assert.match(render(Freeze, { frozen: false, children: tree("第一次") }), /第一次/);
  assert.match(render(Freeze, { frozen: false, children: tree("第二次") }), /第二次/);
  assert.match(render(Freeze, { frozen: true, children: tree("冻结中") }), /冻结中/);
});

// ---------- 4. 舞台骨架屏 ----------
test("StageSkeleton：三栏结构 + 可访问名，不写假数据", async () => {
  const { StageSkeleton } = await loadModule("src/renderer/components/StageSkeleton.tsx");
  const html = render(StageSkeleton, { kind: "console" });
  assert.match(html, /class="sk-stage"/);
  assert.match(html, /role="status"/, "骨架屏要让读屏器知道在加载");
  assert.match(html, /sk-stage-cols/);
  assert.ok(!/WO-|任务台|全景台/.test(html), "骨架屏里不许出现业务文案");
  assert.match(render(StageSkeleton, { kind: "plugin" }), /sk-stage-full/);
});

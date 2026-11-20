/**
 * 插件工作台动作端到端（2026-11-20）：验证 ui.panelAction 不是"只注册了没接上"。
 *
 * 守三件事：
 *  ① 白名单插件的白名单动作能真跑到 L1 工具，并返回结构化结果；
 *  ② 非白名单插件 / 未启用插件被拒（iframe 拿不到任意工具）；
 *  ③ 未注册的 U 插件 id 即使伪造也不放行。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-panel-"));
  fs.mkdirSync(path.join(root, "plugins"), { recursive: true });
  // 复制清理插件（L1 工具 + U 工作台）到这个数据根
  for (const [src, name] of [
    ["plugins/junk-cleaner", "lynn.core.junk-cleaner"],
    ["plugins/junk-cleaner/ui", "lynn.core.junk-cleaner.ui"],
  ]) {
    fs.cpSync(path.resolve(src), path.join(root, "plugins", name), { recursive: true });
  }
  return root;
}

const PLUGIN = "lynn.core.junk-cleaner.ui";

test("工作台动作：白名单插件的 scan 能真跑到 L1 工具并返回结构化结果", async () => {
  const root = makeRoot();
  const k = new Kernel(root);
  await k.init();
  // 官方 L1 默认关闭（高信任档安全策略）；工作台依赖它，测试里显式激活
  await k.l1.activate("lynn.core.junk-cleaner");
  try {
    const r = await k.handle("ui.panelAction", { plugin: PLUGIN, action: "scan", requestId: "r1" });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.requestId, "r1");
    assert.ok(r.value && typeof r.value === "object", "scan 应返回扫描结果对象");
    assert.ok(Array.isArray(r.value.categories), "scan 结果要带 categories");
  } finally {
    await k.dispose();
  }
});

test("工作台动作：非白名单插件被拒", async () => {
  const root = makeRoot();
  const k = new Kernel(root);
  await k.init();
  // 官方 L1 默认关闭（高信任档安全策略）；工作台依赖它，测试里显式激活
  await k.l1.activate("lynn.core.junk-cleaner");
  try {
    const r = await k.handle("ui.panelAction", { plugin: "evil.plugin", action: "scan" });
    assert.equal(r.ok, false);
    assert.match(r.error, /未授权/);
  } finally {
    await k.dispose();
  }
});

test("工作台动作：停用后残留 iframe 也动不了内核", async () => {
  const root = makeRoot();
  const k = new Kernel(root);
  await k.init();
  // 官方 L1 默认关闭（高信任档安全策略）；工作台依赖它，测试里显式激活
  await k.l1.activate("lynn.core.junk-cleaner");
  try {
    await k.handle("plugins.toggle", { id: PLUGIN, enabled: false });
    const r = await k.handle("ui.panelAction", { plugin: PLUGIN, action: "scan" });
    assert.equal(r.ok, false);
    assert.match(r.error, /停用/);
  } finally {
    await k.dispose();
  }
});
test("工作台动作：L1 工具未启用时返回 tool_disabled（让面板显示去启用入口）", async () => {
  const root = makeRoot();
  const k = new Kernel(root);
  await k.init();
  try {
    // 不激活 L1 工具，直接调面板动作
    const r = await k.handle("ui.panelAction", { plugin: PLUGIN, action: "scan" });
    assert.equal(r.ok, false);
    assert.equal(r.errorCode, "tool_disabled");
    assert.match(r.error, /启用/);
  } finally {
    await k.dispose();
  }
});

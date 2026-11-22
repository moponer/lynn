/**
 * 第三方 L1/L2 启用人审闸（2026-11-22 架构审查 P0-#4）。
 *
 * 事故背景：install_plugin 与 set_plugin_enabled 都在风铃工具面里，模型可以派成员写一个
 * fs:["**"] 的 L1 包再自装自启，全程无人审——「她不得给自己的产物提权」此前只在工坊一条路成立。
 * 这组测试钉住：第三方 L1/L2 启用必须转决策卡、用户批准才加载；停用永远不闸；L0 不闸。
 * 决策卡跨重启活着（pending.json），与 question/plan 同通道。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// L1 进程内加载（闸逻辑与加载形态无关；避免测试环境起 worker 子进程）
process.env.LYNN_L1_INPROC = "1";
const { Kernel } = await import("../dist/main/kernel.js");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-gate-"));

function seed(root) {
  fs.writeFileSync(
    path.join(root, "settings.json"),
    JSON.stringify({
      model: { provider: "t", baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
    }),
    "utf-8",
  );
}

/** 手工装一个插件（模拟已装）；L2 预置停用，避免 init 时起 MCP 进程 */
function install(root, id, tier, extra = {}) {
  const dir = path.join(root, "plugins", id);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    id,
    name: id,
    version: "1.0.0",
    apiVersion: 1,
    tier,
    engines: { kernel: ">=0.0.1" },
    ...(extra.source ? { source: extra.source } : {}),
    ...(tier === "L1"
      ? { entry: "index.ts", permissions: extra.permissions ?? { fs: [], net: [], proc: false }, contributes: { tools: ["demo_tool"] } }
      : {}),
    ...(tier === "L2" ? { mcp: { recipe: "recipe.json" } } : {}),
    ...(tier === "L0" ? { contributes: { langs: ["lang.json"] } } : {}),
  };
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify(manifest, null, 2), "utf-8");
  if (tier === "L1") fs.writeFileSync(path.join(dir, "index.ts"), "export const tools = [];\n", "utf-8");
  if (tier === "L2") {
    fs.writeFileSync(path.join(dir, "recipe.json"), JSON.stringify({ command: "definitely-not-a-command-xyz", args: [] }), "utf-8");
    const stateFile = path.join(root, "plugins", "_state.json");
    const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf-8")) : {};
    state[id] = false;
    fs.writeFileSync(stateFile, JSON.stringify(state), "utf-8");
  }
  if (tier === "L0") fs.writeFileSync(path.join(dir, "lang.json"), JSON.stringify({ lang: "zh", strings: { "demo.hello": "你好" } }), "utf-8");
  return dir;
}

const enabledOf = (k, id) => k.pluginHost.scan().plugins.find((p) => p.id === id)?.enabled;
const pluginDecisions = async (k) => {
  const snap = await k.handle("session.snapshot", {});
  return snap.board.decisions.filter((d) => d.kind === "plugin");
};

test("第三方 L2 启用：工具面转决策卡，批准前不加载，且跨重启持久化", async () => {
  const root = tmp();
  seed(root);
  install(root, "lynn.test.gate", "L2");
  const k = new Kernel(root);
  try {
    await k.init();
    const out = String(k.runTool("set_plugin_enabled", { id: "lynn.test.gate", enabled: true }));
    assert.match(out, /拍板/, "要告诉模型要等用户确认");
    assert.equal(enabledOf(k, "lynn.test.gate"), false, "批准前绝不能已启用");
    const ds = await pluginDecisions(k);
    assert.equal(ds.length, 1, "要有一张 plugin 决策卡");
    assert.equal(ds[0].plugin.id, "lynn.test.gate");
    assert.match(ds[0].detail, /MCP 进程/, "决策卡要写清这档意味着什么");
    const pending = JSON.parse(fs.readFileSync(path.join(root, "pending.json"), "utf-8"));
    assert.ok(pending.decisions.some((d) => d.kind === "plugin"), "plugin 决策要进 pending.json（跨重启）");
  } finally {
    await k.dispose();
  }
});

test("第三方 L2 启用：驳回保持停用；再启一次、批准才真正加载", async () => {
  const root = tmp();
  seed(root);
  install(root, "lynn.test.gate", "L2");
  const k = new Kernel(root);
  try {
    await k.init();
    k.runTool("set_plugin_enabled", { id: "lynn.test.gate", enabled: true });
    let ds = await pluginDecisions(k);
    await k.handle("decision.resolve", { id: ds[0].id, action: "reject" });
    assert.equal(enabledOf(k, "lynn.test.gate"), false, "驳回后必须保持停用");
    assert.equal((await pluginDecisions(k)).length, 0, "决策卡要被消费掉");

    k.runTool("set_plugin_enabled", { id: "lynn.test.gate", enabled: true });
    ds = await pluginDecisions(k);
    await k.handle("decision.resolve", { id: ds[0].id, action: "start" });
    assert.equal(enabledOf(k, "lynn.test.gate"), true, "用户批准后才启用");
  } finally {
    await k.dispose();
  }
});

test("第三方 L2 启用：RPC plugins.toggle 同闸（界面开关也不能绕过人审）", async () => {
  const root = tmp();
  seed(root);
  install(root, "lynn.test.gate", "L2");
  const k = new Kernel(root);
  try {
    await k.init();
    const r = await k.handle("plugins.toggle", { id: "lynn.test.gate", enabled: true });
    assert.equal(r.ok, true);
    assert.equal(r.pending, true, "要如实回报「待用户拍板」");
    assert.equal(enabledOf(k, "lynn.test.gate"), false);
    assert.equal((await pluginDecisions(k)).length, 1);
  } finally {
    await k.dispose();
  }
});

test("停用永远不闸；L0 启用不闸（声明式数据，不是代码加载）", async () => {
  const root = tmp();
  seed(root);
  install(root, "lynn.test.gate", "L2");
  install(root, "lynn.test.lang", "L0");
  const k = new Kernel(root);
  try {
    await k.init();
    const off = String(k.runTool("set_plugin_enabled", { id: "lynn.test.gate", enabled: false }));
    assert.match(off, /停用/);
    const on = String(k.runTool("set_plugin_enabled", { id: "lynn.test.lang", enabled: true }));
    assert.match(on, /启用/);
    assert.equal((await pluginDecisions(k)).length, 0, "停用与 L0 启用都不该产生决策卡");
    assert.equal(enabledOf(k, "lynn.test.lang"), true);
  } finally {
    await k.dispose();
  }
});

test("第三方 L1 启用：同样转决策卡，且把权限声明摆给用户看", async () => {
  const root = tmp();
  seed(root);
  install(root, "lynn.test.l1", "L1", { permissions: { fs: ["**"], net: ["example.com"], proc: false } });
  const k = new Kernel(root);
  try {
    await k.init();
    const out = String(k.runTool("set_plugin_enabled", { id: "lynn.test.l1", enabled: true }));
    assert.match(out, /拍板/);
    assert.equal(enabledOf(k, "lynn.test.l1"), false);
    const ds = await pluginDecisions(k);
    assert.equal(ds.length, 1);
    assert.match(ds[0].detail, /\*\*/, "全盘读声明必须摆上决策卡");
    assert.match(ds[0].detail, /example\.com/, "出网声明必须摆上决策卡");
  } finally {
    await k.dispose();
  }
});

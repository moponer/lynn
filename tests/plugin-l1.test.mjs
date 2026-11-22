import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { L1Host, l1ToolFullName, L1_TOOLS_PER_PLUGIN_MAX } from "../dist/main/plugin-l1.js";
import { PluginHost } from "../dist/main/plugin-host.js";
import { checkManifest } from "../dist/main/plugin-manifest.js";

// ---------- 测试脚手架：临时插件目录 + 真 jiti 加载 ----------

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "lynn-l1-"));
}

function writePlugin(root, dirName, manifest, entryCode) {
  const dir = path.join(root, "plugins", dirName);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify(manifest), "utf-8");
  if (entryCode !== undefined) fs.writeFileSync(path.join(dir, "index.ts"), entryCode, "utf-8");
  return dir;
}

const diceManifest = (id = "lynn.tool.dice", entry = "./index.ts") => ({
  id,
  name: "骰子",
  version: "1.0.0",
  apiVersion: 1,
  tier: "L1",
  engines: { kernel: "^0.0.1" },
  entry,
  contributes: { tools: ["roll"] },
  permissions: { proc: false },
  source: "official",
});

const diceEntry = `export default function activate(api) {
  api.registerTool({
    name: "roll",
    description: "掷骰子",
    parameters: { type: "object", properties: { sides: { type: "number" } } },
    execute: async (args) => "掷出 " + (Number(args.sides) || 6),
  });
  globalThis.__diceActivated = (globalThis.__diceActivated || 0) + 1;
}
export function deactivate() { globalThis.__diceDeactivated = (globalThis.__diceDeactivated || 0) + 1; }
`;

function makeHost(root) {
  return new L1Host({
    listEntries: () => [],
    manifestOf: (id) => {
      const dir = path.join(root, "plugins");
      if (!fs.existsSync(dir)) return null;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const f = path.join(dir, e.name, "plugin.json");
        if (!fs.existsSync(f)) continue;
        const m = JSON.parse(fs.readFileSync(f, "utf-8"));
        if (m.id === id) return { dir: path.join(dir, e.name), manifest: m };
      }
      return null;
    },
    kernelVersion: "0.0.1",
  });
}

// ---------- 命名空间 ----------

test("l1ToolFullName：id 下划线化 + 短名（OpenAI 函数名不含点号）", () => {
  assert.equal(l1ToolFullName("lynn.tool.dice", "roll"), "lynn_tool_dice_roll");
  assert.match(l1ToolFullName("lynn.a.b", "x"), /^[A-Za-z0-9_-]+$/);
});

// ---------- activate：真 jiti 加载 TS，工具面就位 ----------

test("activate：jiti 直跑 TS 入口，工具以命名空间全名注册并可执行", async () => {
  const root = tmpRoot();
  writePlugin(root, "dice", diceManifest(), diceEntry);
  const l1 = makeHost(root);
  const r = await l1.activate("lynn.tool.dice");
  assert.equal(r.ok, true);
  assert.ok(r.detail.includes("lynn_tool_dice_roll") || r.detail.includes("1 个工具"));
  const schemas = l1.toolSchemas();
  assert.equal(schemas.length, 1);
  assert.equal(schemas[0].function.name, "lynn_tool_dice_roll");
  assert.equal(schemas[0].function.parameters.type, "object");
  assert.ok(await l1.execute("lynn_tool_dice_roll", { sides: 20 }).then((s) => s.includes("掷出 20")));
});

test("activate：工具未在 manifest 声明 → 拒绝（先声明再注册）", async () => {
  const root = tmpRoot();
  writePlugin(root, "bad", diceManifest(), `export default function activate(api) {
    api.registerTool({ name: "undeclared", description: "x", parameters: { type: "object", properties: {} }, execute: async () => "y" });
  }`);
  const l1 = makeHost(root);
  await assert.rejects(() => l1.activate("lynn.tool.dice"), /未在 manifest contributes.tools 声明/);
  assert.equal(l1.activeIds().length, 0);
});

test("activate：同一插件重复注册同名工具 → 明确报错且回滚，不静默覆盖", async () => {
  const root = tmpRoot();
  writePlugin(root, "dup", diceManifest("lynn.tool.dup"), `export default function activate(api) {
    const def = { name: "roll", description: "x", parameters: { type: "object", properties: {} }, execute: async () => "y" };
    api.registerTool(def);
    api.registerTool(def); // 第二次：同名冲突
  }`);
  const l1 = makeHost(root);
  await assert.rejects(() => l1.activate("lynn.tool.dup"), /工具名冲突/);
  // 冲突方回滚：部分注册不残留
  assert.deepEqual(l1.activeIds(), []);
  assert.equal(l1.toolSchemas().length, 0);
});

// ---------- 停用即时、无残留（§4.2.1 不变式 1） ----------

test("deactivate：工具立即消失，残留调用被执行层明确拒绝", async () => {
  const root = tmpRoot();
  writePlugin(root, "dice", diceManifest(), diceEntry);
  const l1 = makeHost(root);
  await l1.activate("lynn.tool.dice");
  assert.ok(l1.has("lynn_tool_dice_roll"));
  assert.equal(l1.deactivate("lynn.tool.dice"), true);
  assert.equal(l1.has("lynn_tool_dice_roll"), false);
  assert.equal(l1.toolSchemas().length, 0);
  assert.ok((await l1.execute("lynn_tool_dice_roll", {})).includes("未激活"));
});

// ---------- /reload 排队语义（§4.2.3：Agent 运行中禁止 reload → settled 后生效） ----------

test("requestReload：运行中排队，settled 后重载生效（模块真重求值）", async () => {
  globalThis.__diceActivated = 0; // 进程内共享计数，先归零
  const root = tmpRoot();
  const dir = writePlugin(root, "dice", diceManifest(), diceEntry);
  const l1 = makeHost(root);
  await l1.activate("lynn.tool.dice");
  assert.equal(globalThis.__diceActivated, 1);

  l1.setBusy(true); // 她开始干活
  const v1 = await l1.requestReload("lynn.tool.dice");
  assert.ok(v1.includes("排队"), "运行中必须排队而不是立刻重载");
  assert.deepEqual(l1.queuedReloads(), ["lynn.tool.dice"]);
  assert.deepEqual(l1.activeIds(), ["lynn.tool.dice"]); // 运行中工具面不动

  // 排队期间改代码：返回值从 6 变成 42
  fs.writeFileSync(dir + "/index.ts", diceEntry.replace('Number(args.sides) || 6', 'Number(args.sides) || 42'), "utf-8");
  assert.ok((await l1.execute("lynn_tool_dice_roll", {})).includes("掷出 6")); // 仍是旧代码

  l1.setBusy(false); // agent_settled
  await new Promise((r) => setImmediate(r));
  assert.equal(l1.queuedReloads().length, 0);
  assert.ok((await l1.execute("lynn_tool_dice_roll", {})).includes("掷出 42"), "settled 后重载生效");
  assert.equal(globalThis.__diceActivated, 2); // 模块重新求值过
});

test("requestReload：空闲时立即重载", async () => {
  const root = tmpRoot();
  writePlugin(root, "dice", diceManifest(), diceEntry);
  const l1 = makeHost(root);
  const msg = await l1.requestReload("lynn.tool.dice");
  assert.ok(msg.includes("已启用"));
  assert.deepEqual(l1.activeIds(), ["lynn.tool.dice"]);
});

// ---------- PluginHost 集成：第三方默认关、试装真跑且不留残留 ----------

function l1PluginOnDisk(root, source) {
  writePlugin(root, "dice", diceManifest(), diceEntry);
  const f = path.join(root, "plugins", "dice", "plugin.json");
  const m = JSON.parse(fs.readFileSync(f, "utf-8"));
  if (source) m.source = source;
  else delete m.source;
  fs.writeFileSync(f, JSON.stringify(m), "utf-8");
}

test("scan：第三方 L1 默认关闭；自报 official 被归一、同样默认关（P0-#3）", () => {
  const root = tmpRoot();
  l1PluginOnDisk(root, null); // 第三方（无 source 字段）
  const host = new PluginHost(root);
  const scan = host.scan();
  assert.equal(scan.plugins[0].enabled, false);
  assert.equal(scan.plugins[0].loadable, true);
  // 用户显式启用
  host.setEnabled("lynn.tool.dice", true);
  assert.equal(host.scan().plugins[0].enabled, true);

  // 自报 official 不再授予信任（2026-11-22 架构审查 P0-#3）：
  // 此前任何 zip 写一个 JSON 字段就能默认自启 + 安全模式豁免。现在 scan 归一为 local。
  const root2 = tmpRoot();
  l1PluginOnDisk(root2, "official");
  const scan2 = new PluginHost(root2).scan();
  assert.equal(scan2.plugins[0].enabled, false, "自报 official 的第三方 L1 绝不能默认开");
  const m2 = JSON.parse(fs.readFileSync(path.join(root2, "plugins", "dice", "plugin.json"), "utf-8"));
  assert.equal(m2.source, "local", "scan 要把自报 official 归一成 local");
});

test("probe：L1 试装=真激活→拿工具面→立即反注册（无残留）", async () => {
  const root = tmpRoot();
  l1PluginOnDisk(root, "official");
  const host = new PluginHost(root);
  const l1 = makeHost(root);
  host.attachL1(l1);
  const r = await host.probe("lynn.tool.dice");
  assert.equal(r.ok, true);
  assert.ok(r.detail.includes("lynn_tool_dice_roll") || r.detail.includes("1 个工具"));
  assert.deepEqual(l1.activeIds(), [], "试装后进程内不留残留");
});

test("scan：entry 跳出插件目录被拒", () => {
  const root = tmpRoot();
  writePlugin(root, "evil", diceManifest("lynn.tool.evil", "../evil.ts"), diceEntry);
  const scan = new PluginHost(root).scan();
  assert.equal(scan.plugins.length, 0);
  assert.ok(scan.errors.some((e) => e.includes("entry")));
});

// ---------- 超时与并发闸（2026-11-13 审计 #21） ----------

test("execute：悬挂的工具调用超时返回，不占死调用方（同进程无法强杀要如实说）", async () => {
  const root = tmpRoot();
  writePlugin(
    root,
    "hang",
    { ...diceManifest("lynn.tool.hang"), contributes: { tools: ["hang"] } },
    `export default function activate(api) {
    api.registerTool({
      name: "hang", description: "永不返回", parameters: { type: "object", properties: {} },
      execute: async () => new Promise(() => {}),
    });
  }`);
  const l1 = new L1Host({
    listEntries: () => [],
    manifestOf: (id) => {
      const dir = path.join(root, "plugins", "hang");
      const m = JSON.parse(fs.readFileSync(path.join(dir, "plugin.json"), "utf-8"));
      return m.id === id ? { dir, manifest: m } : null;
    },
    kernelVersion: "0.0.1",
    toolTimeoutMs: 200,
  });
  await l1.activate("lynn.tool.hang");
  const t0 = Date.now();
  const out = await l1.execute("lynn_tool_hang_hang", {});
  assert.ok(Date.now() - t0 < 5000, "超时要按时返回");
  assert.match(out, /超时/);
  assert.match(out, /无法强杀|停用该插件/, "不谎报已终止：要告诉用户怎么处理");
});

test("execute：同一插件并发闸=1，调用排队串行执行", async () => {
  const root = tmpRoot();
  writePlugin(
    root,
    "slow",
    { ...diceManifest("lynn.tool.slow"), contributes: { tools: ["slow"] } },
    `export default function activate(api) {
    let running = 0; let maxRun = 0;
    api.registerTool({
      name: "slow", description: "慢工具", parameters: { type: "object", properties: {} },
      execute: async () => {
        running += 1; maxRun = Math.max(maxRun, running);
        await new Promise((r) => setTimeout(r, 40));
        running -= 1;
        return "max=" + maxRun;
      },
    });
  }`);
  const l1 = makeHost(root);
  await l1.activate("lynn.tool.slow");
  const [a, b] = await Promise.all([
    l1.execute("lynn_tool_slow_slow", {}),
    l1.execute("lynn_tool_slow_slow", {}),
  ]);
  assert.equal(a, "max=1", "并发被串行化：任一时刻最多 1 个在跑");
  assert.equal(b, "max=1");
});

// ---------- F10：工具面稳定排序 + 有界（前缀缓存硬约束） ----------

const multiManifest = (id, tools) => ({ ...diceManifest(id), contributes: { tools } });
const multiEntry = (tools) => `export default function activate(api) {
${tools.map((t) => `  api.registerTool({ name: ${JSON.stringify(t)}, description: "d", parameters: { type: "object", properties: {} }, execute: async () => "ok" });`).join("\n")}
}`;

test("F10：toolSchemas 按全名稳定排序——启用/重载先后不改变工具面顺序", async () => {
  const root = tmpRoot();
  writePlugin(root, "zeta", multiManifest("lynn.tool.zeta", ["mid", "tail"]), multiEntry(["mid", "tail"]));
  writePlugin(root, "alpha", multiManifest("lynn.tool.alpha", ["head", "zen"]), multiEntry(["head", "zen"]));
  const l1 = makeHost(root);
  await l1.activate("lynn.tool.zeta"); // 启用顺序：zeta 在前（插入序 ≠ 排序序）
  await l1.activate("lynn.tool.alpha");
  const expected = ["lynn_tool_alpha_head", "lynn_tool_alpha_zen", "lynn_tool_zeta_mid", "lynn_tool_zeta_tail"];
  assert.deepEqual(l1.toolSchemas().map((t) => t.function.name), expected, "工具面必须按全名排序，不按加载先后");

  // 重载 zeta：它的插入序变成最后，工具面顺序仍不许变
  await l1.requestReload("lynn.tool.zeta");
  assert.deepEqual(l1.toolSchemas().map((t) => t.function.name), expected, "重载后顺序漂移 = 前缀缓存作废");
  // 指纹与排序后的工具面一致
  assert.equal(l1.fingerprint(), expected.join(","));
});

test("F10：超长描述/参数描述截断（MCP compactMcpTool 同款口径），结构不动、执行不受影响", async () => {
  const root = tmpRoot();
  const longDesc = "长".repeat(2000);
  const longParam = "参".repeat(1000);
  writePlugin(
    root,
    "big",
    diceManifest("lynn.tool.big"),
    `export default function activate(api) {
    api.registerTool({
      name: "roll",
      description: ${JSON.stringify(longDesc)},
      parameters: { type: "object", required: ["s"], properties: { s: { type: "string", description: ${JSON.stringify(longParam)} } } },
      execute: async () => "ok",
    });
  }`,
  );
  const l1 = makeHost(root);
  const r = await l1.activate("lynn.tool.big");
  assert.equal(r.ok, true, r.detail);
  const fn = l1.toolSchemas()[0].function;
  assert.ok(fn.description.length <= 401, `工具描述应截到 400+省略号：${fn.description.length}`);
  assert.ok(fn.description.endsWith("…"), "截断要有可见标记");
  const p = fn.parameters.properties.s;
  assert.ok(p.description.length <= 241, `参数描述应截到 240+省略号：${p.description.length}`);
  assert.equal(p.type, "string", "结构不许压");
  assert.equal(fn.parameters.type, "object");
  assert.deepEqual(fn.parameters.required, ["s"]);
  assert.equal(await l1.execute("lynn_tool_big_roll", {}), "ok", "截断只动描述，不动执行");
});

test("F10：单工具 schema 压完仍超 8000 字符 → 参数描述整体去掉，结构仍在", async () => {
  const root = tmpRoot();
  writePlugin(
    root,
    "huge",
    diceManifest("lynn.tool.huge"),
    `export default function activate(api) {
    const properties = {};
    for (let i = 0; i < 40; i++) properties["p" + i] = { type: "string", description: "x".repeat(240) };
    api.registerTool({ name: "roll", description: "d", parameters: { type: "object", properties }, execute: async () => "ok" });
  }`,
  );
  const l1 = makeHost(root);
  const r = await l1.activate("lynn.tool.huge");
  assert.equal(r.ok, true, r.detail);
  const params = l1.toolSchemas()[0].function.parameters;
  assert.ok(JSON.stringify(params).length <= 8000, "二级兜底后 schema 必须有界");
  assert.equal(Object.keys(params.properties).length, 40, "属性一个不许少");
  assert.equal(params.properties.p0.type, "string");
  assert.equal(params.properties.p0.description, undefined, "超限时参数描述整体去掉");
});

test("F10：每插件工具数上限——按全名序保留前 N 个，超限如实记 lastErrors 不静默", async () => {
  const root = tmpRoot();
  const tools = Array.from({ length: L1_TOOLS_PER_PLUGIN_MAX + 8 }, (_, i) => "t" + String(i).padStart(2, "0"));
  // 注册顺序刻意打乱：保留的子集必须按全名序确定，与注册先后无关
  const shuffled = [...tools.slice(10), ...tools.slice(0, 10)];
  writePlugin(
    root,
    "many",
    multiManifest("lynn.tool.many", tools),
    `export default function activate(api) {
    for (const t of ${JSON.stringify(shuffled)}) {
      api.registerTool({ name: t, description: "d", parameters: { type: "object", properties: {} }, execute: async () => "ok" });
    }
  }`,
  );
  const l1 = makeHost(root);
  const r = await l1.activate("lynn.tool.many");
  assert.equal(r.ok, true, r.detail);
  assert.equal(l1.toolSchemas().length, L1_TOOLS_PER_PLUGIN_MAX);
  assert.match(r.detail, /超上限/, "激活详情要如实说明超限");
  assert.ok(
    l1.lastErrors.some((e) => e.includes("lynn.tool.many") && e.includes(String(L1_TOOLS_PER_PLUGIN_MAX))),
    `超限必须记 error：${JSON.stringify(l1.lastErrors)}`,
  );
  const names = l1.toolSchemas().map((t) => t.function.name);
  assert.deepEqual(names, tools.slice(0, L1_TOOLS_PER_PLUGIN_MAX).map((t) => "lynn_tool_many_" + t), "确定性子集：全名序前 N 个");
});

test("F10：worker 返回的工具清单同样过截断与条数闸（假 spawn，不真起进程）", async () => {
  const { EventEmitter } = await import("node:events");
  const root = tmpRoot();
  writePlugin(root, "w", diceManifest("lynn.tool.w"), "export default function activate() {}");
  fs.writeFileSync(path.join(root, "fake-worker.mjs"), "// 测试替身：不会真被执行");
  const workerTools = Array.from({ length: L1_TOOLS_PER_PLUGIN_MAX + 5 }, (_, i) => ({
    name: "t" + String(i).padStart(2, "0"),
    description: "y".repeat(2000),
    parameters: { type: "object", properties: {} },
  }));
  const fakeSpawn = () => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const stdin = new EventEmitter();
    stdin.write = (line) => {
      const msg = JSON.parse(line);
      if (msg.type === "activate") {
        setImmediate(() => stdout.emit("data", Buffer.from(JSON.stringify({ type: "activated", callId: msg.callId, tools: workerTools }) + "\n")));
      }
      return true;
    };
    return { stdout, stderr, stdin, pid: undefined, once: () => {}, kill: () => {} };
  };
  const l1 = new L1Host({
    listEntries: () => [],
    manifestOf: (id) =>
      id === "lynn.tool.w"
        ? { dir: path.join(root, "plugins", "w"), manifest: JSON.parse(fs.readFileSync(path.join(root, "plugins", "w", "plugin.json"), "utf-8")) }
        : null,
    kernelVersion: "0.0.1",
    workerEntry: path.join(root, "fake-worker.mjs"),
    spawnImpl: fakeSpawn,
  });
  const r = await l1.activate("lynn.tool.w");
  assert.equal(r.ok, true, r.detail);
  assert.match(r.detail, /隔离进程/);
  const schemas = l1.toolSchemas();
  assert.equal(schemas.length, L1_TOOLS_PER_PLUGIN_MAX, "worker 清单同样受条数上限");
  assert.ok(schemas[0].function.description.length <= 401, "worker 描述同样截断");
  assert.ok(schemas[0].function.description.endsWith("…"));
  assert.ok(l1.lastErrors.some((e) => e.includes("lynn.tool.w") && e.includes("上限")), "超限如实记账");
  l1.deactivate("lynn.tool.w");
});

// M0-07：最小 L2 MCP（stdio JSON-RPC）+ 与内置工具同一道门禁
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { McpClient, McpRegistry, compactMcpTool, isPluginServerId, loadMcpConfig, mcpToolName } from "../dist/main/mcp.js";

const fixture = path.resolve(import.meta.dirname, "fixtures", "mcp-echo-server.mjs");
const verboseFixture = path.resolve(import.meta.dirname, "fixtures", "mcp-verbose-server.mjs");
const server = (id = "echo") => ({ id, command: process.execPath, args: [fixture], enabled: true, timeoutMs: 8_000 });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-mcp-"));

test("工具名映射：mcp__server__tool，非法字符归一", () => {
  assert.equal(mcpToolName("my-server", "read.file"), "mcp__my_server__read_file");
});

test("配置读取：没有文件=空，坏 JSON 报错，缺字段的条目被跳过", () => {
  const root = tmp();
  assert.deepEqual(loadMcpConfig(root).servers, []);

  fs.writeFileSync(path.join(root, "mcp.json"), "{not json", "utf-8");
  assert.match(loadMcpConfig(root).error, /解析失败/);

  fs.writeFileSync(
    path.join(root, "mcp.json"),
    JSON.stringify({ servers: [{ id: "a", command: "node" }, { id: 1 }, { command: "node" }] }),
    "utf-8",
  );
  const cfg = loadMcpConfig(root).servers;
  assert.equal(cfg.length, 1);
  assert.equal(cfg[0].id, "a");
  assert.equal(cfg[0].enabled, true);
});

test("冲突检测（M1-20 §4.11.5）：重复 server id 报明双方并保首个，不静默覆盖", () => {
  const root = tmp();
  fs.writeFileSync(
    path.join(root, "mcp.json"),
    JSON.stringify({ servers: [{ id: "dup", command: "node", args: ["first.mjs"] }, { id: "dup", command: "node", args: ["second.mjs"] }, { id: "ok", command: "node" }] }),
    "utf-8",
  );
  const r = loadMcpConfig(root);
  assert.equal(r.servers.length, 2, "dup 只留一个 + ok");
  assert.deepEqual(r.servers.map((s) => s.id).sort(), ["dup", "ok"]);
  assert.equal(r.servers.find((s) => s.id === "dup").args[0], "first.mjs", "保首个");
  assert.match(r.error, /server id 冲突/);
  assert.match(r.error, /first\.mjs.*second\.mjs|second\.mjs/s, "报明双方");
});

test("连上 server：列工具、调用、错误如实回文本", async () => {
  const client = new McpClient(server());
  try {
    const tools = await client.start();
    assert.deepEqual(tools.map((t) => t.name).sort(), ["boom", "echo"]);
    assert.equal(await client.call("echo", { message: "hi" }), "echo:hi");
    assert.match(await client.call("boom", {}), /^MCP 工具报错：炸了/);
    await assert.rejects(() => client.call("nope", {}), /没有这个工具/);
  } finally {
    await client.stop();
  }
});

test("server 起不来：注册表记错误但不拖垮其它", async () => {
  const reg = new McpRegistry();
  try {
    await reg.startAll([{ id: "bad", command: "definitely-not-a-real-binary-xyz", args: [] }, server("good")]);
    assert.equal(reg.size(), 2, "echo 的两个工具在");
    assert.equal(reg.lastErrors().length, 1);
    assert.equal(reg.lastErrors()[0].id, "bad");
    assert.equal(await reg.execute(mcpToolName("good", "echo"), { message: "ok" }), "echo:ok");
  } finally {
    await reg.stopAll();
  }
});

test("进工具面，且与内置工具同一道权限门禁", async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "mcp.json"), JSON.stringify({ servers: [server()] }), "utf-8");
  const kernel = new Kernel(root);
  try {
    await kernel.init();
    const names = kernel.toolNames();
    assert.ok(names.includes("mcp__echo__echo"), `工具面里应有 MCP 工具：${names.join(",")}`);
    // 管理型工具仍在（MCP 不挤掉它们）
    assert.ok(names.includes("assign_task"));

    kernel.handle("permission.set", { mode: "plan" });
    const denied = await kernel.executeToolCall("mcp__echo__echo", { message: "x" });
    assert.match(denied, /权限档位=计划/);

    kernel.handle("permission.set", { mode: "auto" });
    assert.equal(await kernel.executeToolCall("mcp__echo__echo", { message: "通过" }), "echo:通过");
  } finally {
    await kernel.dispose();
  }
});

test("mcp.status：配置里写了几台就列几台，没连上不假装已连接", () => {
  const root = tmp();
  fs.writeFileSync(
    path.join(root, "mcp.json"),
    JSON.stringify({
      servers: [
        { id: "ghost", command: "lynn-not-a-real-binary-xyz", args: ["--x"] },
        { id: "off", command: "node", enabled: false },
      ],
    }),
    "utf-8",
  );
  // 空注册表只回空数组：不凭配置凭空造状态
  assert.deepEqual(new McpRegistry().status(), []);

  const kernel = new Kernel(root);
  const r = kernel.handle("mcp.status");
  assert.equal(r.servers.length, 2);
  const ghost = r.servers.find((s) => s.id === "ghost");
  assert.equal(ghost.enabled, true);
  assert.equal(ghost.connected, false, "没握上手就不许显示已连接");
  assert.match(ghost.command, /lynn-not-a-real-binary-xyz/);
  assert.equal(r.servers.find((s) => s.id === "off").enabled, false);
  assert.ok(r.globalFile.endsWith("mcp.json"));
  assert.equal(r.projectTrusted, false, "没信任的项目级配置不加载");
});

test("mcp.reload：不重启应用也能重连（回执带实况，重连在后台完成）", async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "mcp.json"), JSON.stringify({ servers: [{ id: "x", command: "node", enabled: false }] }), "utf-8");
  const kernel = new Kernel(root);
  try {
    const r = kernel.handle("mcp.reload");
    assert.equal(r.ok, true);
    assert.equal(r.servers.length, 1);
    assert.equal(r.servers[0].id, "x");
    // 给后台重连一点时间跑完，别让测试进程挂着未决的 Promise
    await new Promise((res) => setTimeout(res, 300));
  } finally {
    await kernel.dispose();
  }
});
test("工具面压缩：长描述截断、结构不动", () => {
  const long = "很长的说明".repeat(200);
  const c = compactMcpTool({
    name: "t",
    description: long,
    inputSchema: {
      type: "object",
      properties: { p: { type: "string", description: long }, m: { type: "string", enum: ["a", "b"] } },
      required: ["p"],
    },
  });
  assert.ok(c.description.length <= 401, `工具描述应截到 400 字：${c.description.length}`);
  assert.ok(c.description.endsWith("…"), "截断要有可见标记");
  assert.ok(c.inputSchema.properties.p.description.length <= 241, "参数描述同样截断");
  assert.deepEqual(c.inputSchema.required, ["p"], "required 原样——模型靠它正确调用");
  assert.deepEqual(c.inputSchema.properties.m.enum, ["a", "b"], "enum 原样");
  assert.equal(c.inputSchema.properties.p.type, "string", "type 原样");

  // 短描述一字不动（不制造无谓抖动，前缀缓存的稳定性靠这个）
  const short = compactMcpTool({ name: "s", description: "短", inputSchema: { type: "object" } });
  assert.equal(short.description, "短");
});

test("第三方 server 的超长描述：连上即压缩，并在 status 里如实报出来", async () => {
  const client = new McpClient({ id: "verbose", command: process.execPath, args: [verboseFixture], enabled: true, timeoutMs: 8_000 });
  try {
    const tools = await client.start();
    assert.equal(tools.length, 2);
    const verbose = tools.find((t) => t.name === "verbose");
    assert.ok(verbose.description.length <= 401);
    assert.ok(verbose.description.endsWith("…"));
    assert.equal(tools.find((t) => t.name === "tiny").description, "短说明", "短描述不被动");
    assert.ok(client.trim && client.trim.before > client.trim.after, "压缩前后字数应如实记录");
  } finally {
    await client.stop();
  }

  const reg = new McpRegistry();
  try {
    await reg.startAll([{ id: "verbose", command: process.execPath, args: [verboseFixture], enabled: true, timeoutMs: 8_000 }]);
    const st = reg.status().find((s) => s.id === "verbose");
    assert.match(st.note, /已压缩/, "压缩不能是静默行为：要能在状态里看见");
    assert.equal(st.error, undefined, "压缩不是错误");
  } finally {
    await reg.stopAll();
  }
});

// P1-#15（2026-11-22）：按插件精确摘除——前缀必须带冒号，兄弟插件不误杀；lazy 待命也摘；幂等。
test("isPluginServerId：带冒号精确前缀，lynn.a 摘不掉 lynn.ab:fs", () => {
  assert.equal(isPluginServerId("lynn.a:fs", "lynn.a"), true);
  assert.equal(isPluginServerId("lynn.ab:fs", "lynn.a"), false, "裸 startsWith 会误杀兄弟插件");
  assert.equal(isPluginServerId("global", "lynn.a"), false);
});

test("removeByPlugin：lazy 待命精确摘除，不碰其它插件与全局，幂等", async () => {
  const reg = new McpRegistry();
  try {
    await reg.startAll([
      { id: "lynn.a:fs", command: "x", args: [], enabled: true, lazy: true },
      { id: "lynn.ab:fs", command: "x", args: [], enabled: true, lazy: true },
      { id: "global", command: "x", args: [], enabled: true, lazy: true },
    ]);
    const removed = await reg.removeByPlugin("lynn.a");
    assert.deepEqual(removed, ["lynn.a:fs"]);
    assert.deepEqual(reg.lazyIds().sort(), ["global", "lynn.ab:fs"], "兄弟插件与全局待命不受影响");
    assert.deepEqual(await reg.removeByPlugin("lynn.a"), [], "摘空再摘返回 []（幂等）");
  } finally {
    await reg.stopAll();
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PluginHost, checkThemeFile } from "../dist/main/plugin-host.js";
import { KERNEL_VERSION, satisfiesKernelRange } from "../dist/main/plugin-manifest.js";

/** L0 声明式加载器（§4.2.1 / §4.2.2）：主题插件是纯数据，坏插件不炸整体。 */

/**
 * #25/F11（2026-11-23）版本闸接闸后，夹具 engines 统一用模板同款 ">=0.0.1"：
 * 旧夹具写 "^1.4.0"，在 KERNEL_VERSION（当前 0.0.3，与 package.json 同步）下
 * 会被版本闸正当拒载——夹具必须声明与真实内核兼容的区间。
 */

function newRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-plug-"));
  fs.mkdirSync(path.join(root, "plugins"), { recursive: true });
  return root;
}

function writeTheme(root, dir, theme, extra = {}) {
  const d = path.join(root, "plugins", dir);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(
    path.join(d, "plugin.json"),
    JSON.stringify(
      {
        id: `lynn.theme.${dir}`,
        name: dir,
        version: "1.0.0",
        apiVersion: 1,
        tier: "L0",
        engines: { kernel: ">=0.0.1" },
        contributes: { theme: "./theme.json" },
        ...extra,
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(path.join(d, "theme.json"), JSON.stringify(theme, null, 2));
}

test("合法的 L0 主题插件被列出，Token 可读", () => {
  const root = newRoot();
  writeTheme(root, "dusk", { name: "暮色", dark: { "--blue": "#6fb3d1" }, light: { "--blue": "#2f6f8a" } });
  const { plugins, errors } = new PluginHost(root).scan();
  assert.equal(errors.length, 0, errors.join("；"));
  assert.equal(plugins.length, 1);
  assert.equal(plugins[0].tier, "L0");
  assert.equal(plugins[0].loadable, true);
  assert.equal(plugins[0].theme.dark["--blue"], "#6fb3d1");
});

test("主题里出现非白名单 Token 或非颜色值都拒收", () => {
  const root = newRoot();
  writeTheme(root, "bad", { dark: { "--accent": "#fff" } });
  writeTheme(root, "bad2", { dark: { "--blue": "url(x)" } });
  const { plugins, errors } = new PluginHost(root).scan();
  assert.equal(plugins.length, 0);
  assert.ok(errors.some((e) => e.includes("--accent")));
  assert.ok(errors.some((e) => e.includes("必须是颜色值")));
});

test("纯技能 L0 插件被列出（skills 算声明式产物，与工坊/AGENTS.md 同口径）", () => {
  const root = newRoot();
  const d = path.join(root, "plugins", "skill-only");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(
    path.join(d, "plugin.json"),
    JSON.stringify({
      id: "lynn.skill.only",
      name: "技能插件",
      version: "1.0.0",
      apiVersion: 1,
      tier: "L0",
      engines: { kernel: ">=0.0.1" },
      contributes: { skills: ["./rea"] },
    }, null, 2),
  );
  fs.mkdirSync(path.join(d, "rea"), { recursive: true });
  fs.writeFileSync(path.join(d, "rea", "SKILL.md"), "---\nname: rea\ndescription: 逆向\n---\nbody", "utf-8");
  const { plugins, errors } = new PluginHost(root).scan();
  assert.equal(errors.length, 0, errors.join("；"));
  assert.equal(plugins.length, 1, "纯技能 L0 不该被 L0 产物判定误杀");
  assert.equal(plugins[0].tier, "L0");
  assert.equal(plugins[0].loadable, true);
});

test("缺 theme.json / 坏 JSON 只影响自己", () => {
  const root = newRoot();
  writeTheme(root, "ok", { dark: { "--seal": "#c8443a" } });
  const d = path.join(root, "plugins", "broken");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "plugin.json"), "{ nope");
  const { plugins, errors } = new PluginHost(root).scan();
  assert.equal(plugins.length, 1);
  assert.equal(plugins[0].id, "lynn.theme.ok");
  assert.ok(errors.some((e) => e.includes("JSON")));
});

test("L1 插件可加载；第三方默认关闭（高信任档不静默放开）", () => {
  const root = newRoot();
  const d = path.join(root, "plugins", "l1");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(
    path.join(d, "plugin.json"),
    JSON.stringify({
      id: "lynn.tool.x",
      name: "X",
      version: "1.0.0",
      apiVersion: 1,
      tier: "L1",
      engines: { kernel: ">=0.0.1" },
      entry: "./index.ts",
      permissions: { fs: ["$HOME/.lynn/**"] },
    }),
  );
  fs.writeFileSync(path.join(d, "index.ts"), "export default () => {};\n");
  const { plugins } = new PluginHost(root).scan();
  assert.equal(plugins.length, 1);
  assert.equal(plugins[0].tier, "L1");
  assert.equal(plugins[0].loadable, true);
  assert.equal(plugins[0].enabled, false, "第三方 L1 默认关闭");
});

test("启停状态落盘：新实例读回同一状态", () => {
  const root = newRoot();
  writeTheme(root, "dusk", { dark: { "--blue": "#6fb3d1" } });
  const host = new PluginHost(root);
  assert.equal(host.scan().plugins[0].enabled, true);
  host.setEnabled("lynn.theme.dusk", false);
  assert.equal(new PluginHost(root).scan().plugins[0].enabled, false);
});

test("checkThemeFile 直接校验：至少一组 Token，键必须在白名单", () => {
  assert.equal(checkThemeFile({ dark: { "--blue": "#fff" } }).ok, true);
  assert.equal(checkThemeFile({}).ok, false);
  assert.equal(checkThemeFile({ light: { "--nope": "#fff" } }).ok, false);
});

test("L2 试装：按 recipe 起真 MCP server 做握手，再杀干净", async () => {
  const root = newRoot();
  const mcp = path.resolve(import.meta.dirname, "fixtures/mcp-echo.mjs");
  const d = path.join(root, "plugins", "l2");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(
    path.join(d, "plugin.json"),
    JSON.stringify({
      id: "lynn.mcp.echo",
      name: "Echo MCP",
      version: "1.0.0",
      apiVersion: 1,
      tier: "L2",
      engines: { kernel: ">=0.0.1" },
      mcp: { recipe: "./recipe.json" },
    }),
  );
  fs.writeFileSync(
    path.join(d, "recipe.json"),
    JSON.stringify({ command: process.execPath, args: [mcp] }),
  );

  const host = new PluginHost(root);
  const r = await host.probe("lynn.mcp.echo");
  assert.equal(r.ok, true, r.detail);
  assert.match(r.detail, /握手成功/);
  assert.match(r.detail, /2 个工具/);
});

test("L0 直接通过试装；L1 试装=真激活→反注册（未装配运行时时如实告知）", async () => {
  const root = newRoot();
  writeTheme(root, "dusk", { dark: { "--blue": "#6fb3d1" } });
  const host = new PluginHost(root);
  assert.equal((await host.probe("lynn.theme.dusk")).ok, true);
  assert.match((await host.probe("lynn.theme.dusk")).detail, /纯声明/);

  const d = path.join(root, "plugins", "l1");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(
    path.join(d, "plugin.json"),
    JSON.stringify({
      id: "lynn.tool.x",
      name: "X",
      version: "1.0.0",
      apiVersion: 1,
      tier: "L1",
      engines: { kernel: ">=0.0.1" },
      entry: "./index.ts",
      permissions: { fs: ["$HOME/.lynn/**"] },
    }),
  );
  fs.writeFileSync(
    path.join(d, "index.ts"),
    `export default function activate(api) {
      api.registerTool({ name: "ping", description: "p", parameters: { type: "object", properties: {} }, execute: async () => "pong" });
    }
`,
  );
  // 运行时未装配：如实告知，不假装
  const miss = await host.probe("lynn.tool.x");
  assert.equal(miss.ok, false);
  assert.match(miss.detail, /运行时未就绪/);
  // 装配后：真试装，拿到工具面，且不留在进程里
  const { L1Host } = await import("../dist/main/plugin-l1.js");
  const l1 = new L1Host({ listEntries: () => host.listL1Entries(), manifestOf: (id) => host.manifestOf(id), kernelVersion: "0.0.1" });
  host.attachL1(l1);
  const r = await host.probe("lynn.tool.x");
  assert.equal(r.ok, true, r.detail);
  assert.match(r.detail, /lynn_tool_x_ping/);
  assert.deepEqual(l1.activeIds(), []);
});

// ---------- #25/F11：engines.kernel 版本闸（接闸后模板绝不能误禁） ----------

test("engines 不满足的插件被 scan 拒载且报错（写明 id/区间/当前内核）", () => {
  const root = newRoot();
  writeTheme(root, "ok", { dark: { "--blue": "#6fb3d1" } }); // 默认 >=0.0.1，应正常加载
  writeTheme(root, "future", { dark: { "--blue": "#6fb3d1" } }, { engines: { kernel: ">=9.0.0" } });
  writeTheme(root, "picky", { dark: { "--blue": "#6fb3d1" } }, { engines: { kernel: ">=0.0.1 <0.0.2" } });
  const { plugins, errors } = new PluginHost(root).scan();
  assert.equal(plugins.length, 1, "只有 engines 满足的插件能进列表");
  assert.equal(plugins[0].id, "lynn.theme.ok");
  const futureErr = errors.find((e) => e.includes("lynn.theme.future"));
  assert.ok(futureErr, "被拒插件必须报错而不是静默消失");
  assert.ok(futureErr.includes(">=9.0.0"), "报错要写明要求的区间");
  assert.ok(futureErr.includes(KERNEL_VERSION), "报错要写明当前内核版本");
  const pickyErr = errors.find((e) => e.includes("lynn.theme.picky"));
  assert.ok(pickyErr && pickyErr.includes(">=0.0.1 <0.0.2"), "复合区间按交集判定：0.0.3 不在 [0.0.1, 0.0.2)");
});

test("模板 >=0.0.1 在 KERNEL_VERSION 下仍正常加载（关键安全：不误禁）", () => {
  assert.equal(satisfiesKernelRange(KERNEL_VERSION, ">=0.0.1"), true);
  const repo = path.resolve(import.meta.dirname, "..");
  const root = newRoot();
  // 直接搬真实模板 lang-l0（engines ">=0.0.1"）进 plugins/ 扫描，不是仿造夹具
  fs.cpSync(
    path.join(repo, "plugins", "_templates", "lang-l0"),
    path.join(root, "plugins", "lang-l0"),
    { recursive: true },
  );
  const { plugins, errors } = new PluginHost(root).scan();
  assert.equal(errors.length, 0, errors.join("；"));
  assert.equal(plugins.length, 1);
  assert.equal(plugins[0].id, "lynn.template.lang");
  assert.equal(plugins[0].loadable, true);
  assert.equal(plugins[0].enabled, true);

  // theme-l0 模板同样要过版本闸。注：它的 theme.json 用裸键（desk），与重建后的
  // Token 白名单（--desk）存在**既有**不匹配（与本闸无关，plugin-templates 回归只验
  // 读包/导入/激活不验 scan）——这里只断言「没有版本闸错误」，如实记录该边界。
  const root2 = newRoot();
  fs.cpSync(
    path.join(repo, "plugins", "_templates", "theme-l0"),
    path.join(root2, "plugins", "theme-l0"),
    { recursive: true },
  );
  const scan2 = new PluginHost(root2).scan();
  assert.ok(!scan2.errors.some((e) => e.includes("版本闸")), "theme-l0 的 >=0.0.1 必须过版本闸：" + scan2.errors.join("；"));
});

test("版本闸在安装时就拒：readPackage / importPluginPackage 不等扫描", async () => {
  const { readPackage, importPluginPackage } = await import("../dist/main/plugin-package.js");
  const root = newRoot();
  const src = path.join(root, "src-pkg");
  fs.mkdirSync(src, { recursive: true });
  const manifest = {
    id: "lynn.theme.future",
    name: "未来主题",
    version: "1.0.0",
    apiVersion: 1,
    tier: "L0",
    engines: { kernel: ">=9.0.0" },
    contributes: { theme: "./theme.json" },
  };
  fs.writeFileSync(path.join(src, "plugin.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(src, "theme.json"), JSON.stringify({ dark: { "--blue": "#6fb3d1" } }));

  const { pkg, issues } = readPackage(src);
  assert.equal(pkg, null, "engines 不满足读包就要拒");
  assert.ok(
    issues.some((i) => i.stage === "manifest" && i.message.includes("lynn.theme.future") && i.message.includes(">=9.0.0") && i.message.includes(KERNEL_VERSION)),
    "报错写明 id/区间/当前内核：" + JSON.stringify(issues),
  );
  const r = importPluginPackage(src, root);
  assert.equal(r.ok, false, "装的时候就要拒，别等扫描");
  assert.ok(!fs.existsSync(path.join(root, "plugins", "lynn.theme.future")), "plugins/ 不落垃圾");

  // 同款模板区间 >=0.0.1 则照常装（不误禁）
  manifest.engines = { kernel: ">=0.0.1" };
  fs.writeFileSync(path.join(src, "plugin.json"), JSON.stringify(manifest));
  const ok = importPluginPackage(src, root);
  assert.equal(ok.ok, true, JSON.stringify(ok.issues));
  assert.ok(fs.existsSync(path.join(root, "plugins", "lynn.theme.future", "plugin.json")));
});

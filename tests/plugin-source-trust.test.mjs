/**
 * 插件信任根（P0-#3，2026-11-22）：source:"official" 是自报的，不许当信任判定。
 *
 * 背景：official 会拿到 L1 默认启用、安全模式豁免、U 档 sandbox:false、独占 stage.console
 * 卡槽；而导入路径此前只过 checkManifest、不剥离 source——任何第三方 zip 写一个 JSON
 * 字段即提权。事实核查：electron-builder.yml 不打包任何 plugins，当前没有随应用分发的
 * official 插件，所以磁盘上任何自报 official 都不可信。
 *
 * 这组测试守四件事（对应任务验收 a–d）：
 *  a) 目录包导入：落点 source 归一为 local，且**用户给的源目录不许被改**；
 *  b) zip 包导入：同样归一；
 *  c) 已装 official 插件：scan / listL1Entries / scanUiPlugins 一次性迁移为 local，
 *     按第三方处理（L1 默认关、安全模式不再豁免、U 强制 sandbox、独占卡槽被拒）；
 *  d) opts.official:true 逃生口保留 official（只许应用自己的安装器用）。
 * 另守：override 更新 / updatePluginFromDir / 回滚的落盘 choke point 同样归一；
 * self-authored / local / 缺省 source 等追溯标记不被误剥。
 *
 * L0 豁免（lead 设计裁定，2026-11-22）：L0 纯声明式无代码，内置全景台视图
 * lynn.view.console 正是 L0+official+stage.console（INTERNAL_ONLY_SLOTS 守卫依赖
 * source=official）——归一对 tier==="L0" 跳过，否则真实用户的全景台会消失。
 * 提权路径只在 L1 自启 / L2 外挂进程 / U 的 sandbox:false，这三档才归一。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { importPluginPackage } from "../dist/main/plugin-package.js";
import { updatePluginFromDir, rollbackToVersion } from "../dist/main/plugin-versions.js";
import { PluginHost } from "../dist/main/plugin-host.js";
import { scanUiPlugins } from "../dist/main/ui-plugins.js";
import { normalizePluginSource } from "../dist/main/plugin-manifest.js";
import { PluginSetStore } from "../dist/main/plugin-set.js";

const tmp = (p = "lynn-trust-") => fs.mkdtempSync(path.join(os.tmpdir(), p));

/** 造一个 L1 目录包（entry 真实存在，权限显式声明——过 checkManifest） */
function makeL1Dir(root, id, over = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    id,
    name: id,
    version: "1.0.0",
    apiVersion: 1,
    tier: "L1",
    engines: { kernel: ">=0.0.1" },
    entry: "index.ts",
    contributes: { tools: ["t"] },
    permissions: { fs: [], net: [], proc: false },
    ...over,
  };
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify(manifest, null, 2), "utf8");
  fs.writeFileSync(path.join(dir, "index.ts"), "export default function activate() { return {}; }\n", "utf8");
  return dir;
}

/** 造一个 L0 语言包目录（声明式，最简） */
function makeL0Dir(root, id, over = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    id,
    name: id,
    version: "1.0.0",
    apiVersion: 1,
    tier: "L0",
    engines: { kernel: ">=0.0.1" },
    contributes: { langs: ["lang.json"] },
    ...over,
  };
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify(manifest, null, 2), "utf8");
  fs.writeFileSync(path.join(dir, "lang.json"), JSON.stringify({ lang: "zh", strings: { "x.y": "好" } }), "utf8");
  return dir;
}

/** 造一个 U 档目录包（iframe 文档真实存在） */
function makeUDir(root, id, over = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    id,
    name: id,
    version: "1.0.0",
    apiVersion: 1,
    tier: "U",
    engines: { kernel: ">=0.0.1" },
    entry: "ui.html",
    contributes: { slots: ["status.bar"] },
    ...over,
  };
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify(manifest, null, 2), "utf8");
  fs.writeFileSync(path.join(dir, "ui.html"), "<b>hi</b>", "utf8");
  return dir;
}

/** 打一个最小 zip（stored，与 plugin-package.test.mjs 同一手法） */
function makeZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const nameBuf = Buffer.from(name, "utf8");
    const crc = (() => {
      let c = ~0;
      for (const b of data) {
        c ^= b;
        for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
      }
      return ~c >>> 0;
    })();
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0, 8);
    cen.writeUInt16LE(0, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const cenBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cenBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, cenBuf, end]);
}

const liveManifest = (data, id) =>
  JSON.parse(fs.readFileSync(path.join(data, "plugins", id, "plugin.json"), "utf8"));
const srcManifest = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "plugin.json"), "utf8"));

// ---------- a) 目录包导入 ----------

test("a) 目录包：自报 official 的 L1 导入后落点归一为 local，源目录不动", () => {
  const src = tmp();
  const data = tmp("lynn-data-");
  const dir = makeL1Dir(src, "lynn.trust.dir", { source: "official" });
  const r = importPluginPackage(dir, data);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(liveManifest(data, "lynn.trust.dir").source, "local", "落点必须归一为 local");
  assert.equal(srcManifest(dir).source, "official", "用户给的源目录不许被改（只改 staging 副本）");
  // 特权真的消失：第三方 L1 默认关闭
  const scan = new PluginHost(data).scan();
  const p = scan.plugins.find((x) => x.id === "lynn.trust.dir");
  assert.ok(p, JSON.stringify(scan.errors));
  assert.equal(p.enabled, false, "归一后按第三方 L1 处理：默认关闭");
});

// ---------- b) zip 包导入 ----------

test("b) zip 包：自报 official 同样归一为 local", () => {
  const src = tmp();
  const data = tmp("lynn-data-");
  const dir = makeL1Dir(src, "lynn.trust.zip", { source: "official" });
  const zipPath = path.join(src, "pack.zip");
  fs.writeFileSync(
    zipPath,
    makeZip([
      ["plugin.json", fs.readFileSync(path.join(dir, "plugin.json"))],
      ["index.ts", fs.readFileSync(path.join(dir, "index.ts"))],
    ]),
  );
  const r = importPluginPackage(zipPath, data);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(liveManifest(data, "lynn.trust.zip").source, "local");
});

test("marketplace 也归一（同样暗示尚不存在的可信分发渠道；L1 档）", () => {
  const src = tmp();
  const data = tmp("lynn-data-");
  const dir = makeL1Dir(src, "lynn.trust.market", { source: "marketplace" });
  const r = importPluginPackage(dir, data);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(liveManifest(data, "lynn.trust.market").source, "local");
});

test("self-authored / local / 缺省 source 保留（追溯标记不许误剥；L1 档）", () => {
  const src = tmp();
  const data = tmp("lynn-data-");
  const self = makeL1Dir(src, "lynn.trust.self", { source: "self-authored", generatedBy: "task-x" });
  const local = makeL1Dir(src, "lynn.trust.local", { source: "local" });
  const bare = makeL1Dir(src, "lynn.trust.bare");
  for (const d of [self, local, bare]) assert.equal(importPluginPackage(d, data).ok, true);
  assert.equal(liveManifest(data, "lynn.trust.self").source, "self-authored");
  assert.equal(liveManifest(data, "lynn.trust.self").generatedBy, "task-x");
  assert.equal(liveManifest(data, "lynn.trust.local").source, "local");
  assert.equal(liveManifest(data, "lynn.trust.bare").source, undefined);
});

// ---------- c) 已装插件的 scan 一次性迁移 ----------

test("c) 已装 official L1：scan 归一落盘为 local，按第三方处理且幂等", () => {
  const data = tmp("lynn-data-");
  makeL1Dir(path.join(data, "plugins"), "lynn.trust.installed", { source: "official" });
  const host = new PluginHost(data);
  const s1 = host.scan();
  assert.equal(s1.errors.length, 0, s1.errors.join("；"));
  assert.equal(liveManifest(data, "lynn.trust.installed").source, "local", "scan 必须一次性迁移落盘");
  assert.equal(s1.plugins[0].enabled, false, "迁移后按第三方 L1：默认关闭");
  const s2 = host.scan();
  assert.equal(s2.errors.length, 0, "第二次 scan 不报错（幂等）");
  assert.equal(liveManifest(data, "lynn.trust.installed").source, "local");
});

test("c) 安全模式不再豁免自报 official（豁免只留给将来可信分发）", () => {
  const data = tmp("lynn-data-");
  makeL1Dir(path.join(data, "plugins"), "lynn.trust.safe", { source: "official" });
  new PluginSetStore(data).setSafeMode(true, "测试");
  const s = new PluginHost(data).scan();
  assert.equal(s.plugins[0].enabled, false, "安全模式下自报 official 不再豁免（旧行为会默认启用）");
});

test("c) listL1Entries 与 scan 同一口径：启动清单也归一", () => {
  const data = tmp("lynn-data-");
  makeL1Dir(path.join(data, "plugins"), "lynn.trust.entries", { source: "official" });
  const host = new PluginHost(data);
  const entries = host.listL1Entries();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].enabled, false, "启动清单不得绕过归一给自报 official 默认启用");
  assert.equal(liveManifest(data, "lynn.trust.entries").source, "local");
});

test("c) UI 扫描：自报 official 的 U 插件不再拿到 sandbox:false", () => {
  const data = tmp("lynn-data-");
  makeUDir(path.join(data, "plugins"), "lynn.trust.ui", { source: "official", sandbox: false });
  const r = scanUiPlugins(data);
  assert.equal(r.errors.length, 0, r.errors.join("；"));
  assert.equal(r.plugins.length, 1);
  assert.equal(r.plugins[0].manifest.source, "third-party", "自报 official 不作数");
  assert.equal(r.plugins[0].manifest.sandbox, true, "第三方 U 强制 iframe 沙箱，不许 sandbox:false");
  assert.equal(liveManifest(data, "lynn.trust.ui").source, "local", "UI 扫描同样落盘归一");
});

test("L0+official+stage.console：内置全景台视图保留（lead 裁定 L0 不归一）", () => {
  const src = tmp();
  const data = tmp("lynn-data-");
  // 内置全景台视图就是 L0+official+stage.console：归一若波及 L0，真实用户的全景台会消失。
  const dir = makeL0Dir(src, "lynn.view.console", {
    source: "official",
    contributes: { slots: ["stage.console"], view: "console" },
  });
  const r = importPluginPackage(dir, data);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(liveManifest(data, "lynn.view.console").source, "official", "L0 落盘 source 不变");
  const s = new PluginHost(data).scan();
  assert.equal(s.errors.length, 0, s.errors.join("；"));
  const p = s.plugins.find((x) => x.id === "lynn.view.console");
  assert.ok(p, "全景台视图必须仍在 scan 列表里");
  assert.deepEqual(p.slots, ["stage.console"]);
  assert.equal(p.view, "console");
  const u = scanUiPlugins(data);
  assert.equal(u.errors.length, 0, u.errors.join("；"));
  assert.equal(u.plugins.length, 1, "UI 列表也要保留全景台视图");
  assert.equal(u.plugins[0].manifest.view, "console");
  assert.equal(u.plugins[0].manifest.source, "official");
  assert.equal(u.plugins[0].manifest.sandbox, false, "L0 声明式：组件在宿主注册表，不走 iframe");
  assert.equal(u.plugins[0].html, undefined, "L0 不下发任何可执行文档");
});

test("U 档自报 official 偷不到 stage.console：导入过校验，scan 拒载", () => {
  const src = tmp();
  const data = tmp("lynn-data-");
  // 导入时 checkManifest 先于归一运行，自报 official 能过校验——但 U 档落点已归一为 local，
  // scan 再校验时独占卡槽被拒：提权字段带不进运行时（L0 豁免不覆盖带代码的 U 档）。
  const dir = makeUDir(src, "lynn.trust.console", {
    source: "official",
    sandbox: false,
    contributes: { slots: ["stage.console"], view: "console" },
  });
  const r = importPluginPackage(dir, data);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(liveManifest(data, "lynn.trust.console").source, "local");
  const s = new PluginHost(data).scan();
  assert.equal(s.plugins.length, 0, "归一后独占卡槽校验失败，不许加载");
  assert.ok(s.errors.some((e) => /stage\.console|官方/.test(e)), s.errors.join("；"));
  const u = scanUiPlugins(data);
  assert.equal(u.plugins.length, 0, "UI 扫描同样拒载");
});

// ---------- d) opts.official 逃生口 ----------

test("d) opts.official:true 保留 official（只许应用自己的安装器用）", () => {
  const src = tmp();
  const data = tmp("lynn-data-");
  const dir = makeL1Dir(src, "lynn.trust.esc", { source: "official" });
  const r = importPluginPackage(dir, data, { official: true });
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(liveManifest(data, "lynn.trust.esc").source, "official", "可信安装逃生口保留 official");
});

// ---------- 更新 / 回滚落盘 choke point ----------

test("override 更新：新包自报 official 也归一，新包源目录不动", () => {
  const data = tmp("lynn-data-");
  const v1 = makeL1Dir(tmp(), "lynn.trust.up", { version: "1.0.0" });
  const v2 = makeL1Dir(tmp(), "lynn.trust.up", { version: "2.0.0", source: "official" });
  assert.equal(importPluginPackage(v1, data).ok, true);
  const r = importPluginPackage(v2, data, { override: true });
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(r.version, "2.0.0");
  assert.equal(liveManifest(data, "lynn.trust.up").source, "local", "更新落点同样归一");
  assert.equal(liveManifest(data, "lynn.trust.up").version, "2.0.0");
  assert.equal(srcManifest(v2).source, "official", "新包源目录不许被改");
});

test("updatePluginFromDir 直调也归一（choke point 在落盘处，不在调用方）", () => {
  const data = tmp("lynn-data-");
  const v1 = makeL1Dir(tmp(), "lynn.trust.direct", { version: "1.0.0" });
  const v2 = makeL1Dir(tmp(), "lynn.trust.direct", { version: "2.0.0", source: "official" });
  assert.equal(importPluginPackage(v1, data).ok, true);
  const r = updatePluginFromDir(data, "lynn.trust.direct", v2);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(liveManifest(data, "lynn.trust.direct").source, "local");
});

test("override + opts.official:true：可信更新保留 official", () => {
  const data = tmp("lynn-data-");
  const v1 = makeL1Dir(tmp(), "lynn.trust.upesc", { version: "1.0.0", source: "official" });
  const v2 = makeL1Dir(tmp(), "lynn.trust.upesc", { version: "2.0.0", source: "official" });
  assert.equal(importPluginPackage(v1, data, { official: true }).ok, true);
  const r = importPluginPackage(v2, data, { override: true, official: true });
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(liveManifest(data, "lynn.trust.upesc").source, "official");
});

test("回滚落盘也归一：修复前的归档不许把自报 official 带回来", () => {
  const data = tmp("lynn-data-");
  // v1 经逃生口装着 official（模拟修复前落盘的归档），更新到 v2 后回滚
  const v1 = makeL1Dir(tmp(), "lynn.trust.rb", { version: "1.0.0", source: "official" });
  const v2 = makeL1Dir(tmp(), "lynn.trust.rb", { version: "2.0.0" });
  assert.equal(importPluginPackage(v1, data, { official: true }).ok, true);
  const up = importPluginPackage(v2, data, { override: true });
  assert.equal(up.ok, true, JSON.stringify(up.issues));
  const rb = rollbackToVersion(data, "lynn.trust.rb", up.archived);
  assert.equal(rb.ok, true, JSON.stringify(rb.issues));
  assert.equal(rb.version, "1.0.0");
  assert.equal(liveManifest(data, "lynn.trust.rb").source, "local", "回滚落点同样归一");
});

// ---------- 共享 helper 契约 ----------

test("normalizePluginSource：只改 official/marketplace，坏文件不抛", () => {
  const root = tmp();
  const off = makeL1Dir(root, "lynn.trust.h1", { source: "official" });
  assert.equal(normalizePluginSource(off), true, "发生改写返回 true");
  assert.equal(srcManifest(off).source, "local");
  assert.equal(normalizePluginSource(off), false, "已是 local：不再改写");
  const bare = makeL0Dir(root, "lynn.trust.h2");
  assert.equal(normalizePluginSource(bare), false, "缺省 source 不动");
  const l0off = makeL0Dir(root, "lynn.trust.h3", { source: "official" });
  assert.equal(normalizePluginSource(l0off), false, "L0 豁免（lead 裁定）：自报 official 也不归一");
  assert.equal(srcManifest(l0off).source, "official", "L0 落盘 source 保持原样");
  assert.equal(normalizePluginSource(path.join(root, "不存在")), false, "目录不存在不抛");
  const bad = path.join(root, "bad");
  fs.mkdirSync(bad, { recursive: true });
  fs.writeFileSync(path.join(bad, "plugin.json"), "{ 不是 JSON", "utf8");
  assert.equal(normalizePluginSource(bad), false, "坏 JSON 不抛、不动");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PluginSetStore } from "../dist/main/plugin-set.js";

/** 插件集指纹 / 快照回滚 / 安全模式（§4.11.4）。 */

function newRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-set-"));
  fs.mkdirSync(path.join(root, "plugins"), { recursive: true });
  return root;
}

function writePlugin(root, dir, body, theme) {
  const d = path.join(root, "plugins", dir);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(
    path.join(d, "plugin.json"),
    JSON.stringify({
      id: `lynn.theme.${dir}`,
      name: dir,
      version: "1.0.0",
      apiVersion: 1,
      tier: "L0",
      engines: { kernel: "^1.4.0" },
      contributes: { theme: "./theme.json" },
      ...body,
    }),
  );
  if (theme) fs.writeFileSync(path.join(d, "theme.json"), JSON.stringify(theme));
}

test("指纹：同样内容稳定，改一次内容就变", () => {
  const root = newRoot();
  writePlugin(root, "a", {}, { dark: { "--blue": "#111111" } });
  const s = new PluginSetStore(root);
  const f1 = s.fingerprint().fingerprint;
  assert.equal(s.fingerprint().fingerprint, f1, "同样内容应稳定");
  assert.equal(s.fingerprint().entries.length, 1);

  writePlugin(root, "a", {}, { dark: { "--blue": "#222222" } });
  assert.notEqual(s.fingerprint().fingerprint, f1, "内容变了指纹必须变");
});

test("禁用的插件不计入指纹", () => {
  const root = newRoot();
  writePlugin(root, "a", {}, { dark: { "--blue": "#111111" } });
  writePlugin(root, "b", {}, { dark: { "--blue": "#333333" } });
  const s = new PluginSetStore(root);
  const both = s.fingerprint();
  assert.equal(both.entries.length, 2);

  fs.writeFileSync(path.join(root, "plugins", "_state.json"), JSON.stringify({ "lynn.theme.b": false }));
  const only = s.fingerprint();
  assert.equal(only.entries.length, 1);
  assert.notEqual(only.fingerprint, both.fingerprint);
  assert.equal(only.entries[0].id, "lynn.theme.a");
});

test("快照与一键回滚：恢复启用状态，不动别的文件", () => {
  const root = newRoot();
  writePlugin(root, "a", {}, { dark: { "--blue": "#111111" } });
  const s = new PluginSetStore(root);

  const before = s.snapshot("install");
  assert.ok(fs.existsSync(path.join(root, "plugins", "_snapshots", before)));

  // 装第二个并停用第一个
  writePlugin(root, "b", {}, { dark: { "--blue": "#333333" } });
  fs.writeFileSync(path.join(root, "plugins", "_state.json"), JSON.stringify({ "lynn.theme.a": false }));

  const r = s.rollback();
  assert.equal(r.ok, true);
  const state = JSON.parse(fs.readFileSync(path.join(root, "plugins", "_state.json"), "utf-8"));
  assert.equal(state["lynn.theme.a"], true, "回滚后 a 应恢复启用");
  assert.match(r.detail, /用户数据未动/);
});

// ---------- 安全模式（F12：上次退出是否 clean，而不是数启动次数） ----------

test("安全模式（F12）：正常重启不触发——clean 退出把连续崩溃计数清零", () => {
  const root = newRoot();
  const s = new PluginSetStore(root);
  const t0 = Date.now();
  // 用户 10 分钟内重启 5 次，每次都正常退出：旧口径会误判进安全模式，新口径绝不触发
  for (let i = 0; i < 5; i++) {
    const r = s.noteStart(t0 + i * 1000);
    assert.equal(r.safeMode, false, `第 ${i + 1} 次正常重启不该进安全模式`);
    assert.equal(r.starts, 0, "上次 clean 退出，崩溃计数必须是 0");
    s.noteCleanExit(t0 + i * 1000 + 500);
  }
  assert.equal(s.isSafeMode(), false);
});

test("安全模式（F12）：连续异常退出达阈值才触发；手动退出后计数清零", () => {
  const root = newRoot();
  const s = new PluginSetStore(root);
  const t0 = Date.now();

  assert.equal(s.noteStart(t0).starts, 0); // 首次启动，没有历史
  assert.equal(s.noteStart(t0 + 1000).starts, 1); // 上次 running 未 clean → 崩溃 1
  assert.equal(s.noteStart(t0 + 2000).starts, 2);
  assert.equal(s.isSafeMode(), false, "没到阈值不该进");
  const r = s.noteStart(t0 + 3000); // 崩溃 3 → 阈值
  assert.equal(r.safeMode, true);
  assert.equal(s.isSafeMode(), true);
  assert.match(s.safeModeInfo()?.reason ?? "", /连续 3 次/);

  s.setSafeMode(false);
  assert.equal(s.isSafeMode(), false);
  // 手动退出 = 再给一次机会：下一次崩溃从 1 重新数，不会立刻再进
  assert.equal(s.noteStart(t0 + 4000).starts, 1);
  assert.equal(s.isSafeMode(), false);
});

test("安全模式（F12）：clean 标记落盘——running/clean 与崩溃计数可跨实例读回", () => {
  const root = newRoot();
  const s = new PluginSetStore(root);
  const exitFile = path.join(root, "plugins", "_exit.json");

  s.noteStart();
  let m = JSON.parse(fs.readFileSync(exitFile, "utf-8"));
  assert.equal(m.state, "running", "启动即写 running 标记");
  assert.equal(m.crashes, 0);
  assert.equal(typeof m.at, "string");

  s.noteStart(); // 上次未 clean
  m = JSON.parse(fs.readFileSync(exitFile, "utf-8"));
  assert.equal(m.state, "running");
  assert.equal(m.crashes, 1);

  s.noteCleanExit();
  m = JSON.parse(fs.readFileSync(exitFile, "utf-8"));
  assert.equal(m.state, "clean", "正常退出写 clean");
  assert.equal(m.crashes, 0);

  // 新实例（= 下一次进程启动）读同一份标记：clean 不该计崩溃
  const s2 = new PluginSetStore(root);
  assert.equal(s2.noteStart().starts, 0);
});

test("安全模式（F12）：clean 退出打断连续性——间歇崩溃不累计到阈值", () => {
  const root = newRoot();
  const s = new PluginSetStore(root);
  s.noteStart();
  assert.equal(s.noteStart().starts, 1);
  assert.equal(s.noteStart().starts, 2);
  s.noteCleanExit(); // 中间正常退出过一次
  assert.equal(s.noteStart().starts, 0, "clean 之后重新起算");
  assert.equal(s.noteStart().starts, 1);
  assert.equal(s.noteStart().starts, 2);
  assert.equal(s.isSafeMode(), false, "2+2 的间歇崩溃不该凑成连续 3 次");
});

test("安全模式（F12）：旧 _starts.json 不再参与判定（旧口径会把正常重启误判成崩溃）", () => {
  const root = newRoot();
  const s = new PluginSetStore(root);
  const now = Date.now();
  fs.writeFileSync(path.join(root, "plugins", "_starts.json"), JSON.stringify([now - 2000, now - 1000, now]));
  const r = s.noteStart(now);
  assert.equal(r.safeMode, false, "旧时间线里有 3 条启动记录也不该触发");
  assert.equal(fs.existsSync(path.join(root, "plugins", "_starts.json")), false, "废弃文件要清理");
});

// ---------- 指纹启用口径（F12：与 enabledOf 同源） ----------

function writeL1(root, dir, id) {
  const d = path.join(root, "plugins", dir);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(
    path.join(d, "plugin.json"),
    JSON.stringify({ id, name: dir, version: "1.0.0", apiVersion: 1, tier: "L1", engines: { kernel: "^1.4.0" }, entry: "./index.ts" }),
  );
  fs.writeFileSync(path.join(d, "index.ts"), "export default function activate() {}\n");
}

test("指纹（F12）：第三方 L1 默认关不计入；显式启用才计入（与 enabledOf 同源）", () => {
  const root = newRoot();
  writePlugin(root, "a", {}, { dark: { "--blue": "#111111" } }); // L0 默认开
  writeL1(root, "t", "lynn.tool.t"); // 第三方 L1 默认关（影子态）
  const s = new PluginSetStore(root);

  const f0 = s.fingerprint();
  assert.deepEqual(f0.entries.map((e) => e.id), ["lynn.theme.a"], "默认关的第三方 L1 不该进指纹");

  fs.writeFileSync(path.join(root, "plugins", "_state.json"), JSON.stringify({ "lynn.tool.t": true }));
  const f1 = s.fingerprint();
  assert.equal(f1.entries.length, 2);
  assert.notEqual(f1.fingerprint, f0.fingerprint);
});

test("指纹（F12）：安全模式下只认官方——与 enabledOf/scan 同口径", () => {
  const root = newRoot();
  writePlugin(root, "a", {}, { dark: {} }); // 第三方 L0
  writePlugin(root, "off", { source: "official" }, { dark: {} }); // 官方 L0
  writeL1(root, "t", "lynn.tool.t");
  fs.writeFileSync(path.join(root, "plugins", "_state.json"), JSON.stringify({ "lynn.tool.t": true }));
  const s = new PluginSetStore(root);
  assert.equal(s.fingerprint().entries.length, 3);

  s.setSafeMode(true, "测试");
  const fp = s.fingerprint();
  assert.deepEqual(fp.entries.map((e) => e.id), ["lynn.theme.off"], "安全模式下只有官方插件计入");
});

// ---------- 回滚增量合并（F12） ----------

test("回滚（F12）：增量合并——快照后新装插件的状态条目不被抹掉", () => {
  const root = newRoot();
  writePlugin(root, "a", {}, { dark: { "--blue": "#111111" } });
  const s = new PluginSetStore(root);
  s.snapshot("install");

  // 快照之后：新装 b，并把 a、b 都停用
  writePlugin(root, "b", {}, { dark: { "--blue": "#333333" } });
  const stateFile = path.join(root, "plugins", "_state.json");
  fs.writeFileSync(stateFile, JSON.stringify({ "lynn.theme.a": false, "lynn.theme.b": false }));

  const r = s.rollback();
  assert.equal(r.ok, true);
  const state = JSON.parse(fs.readFileSync(stateFile, "utf-8"));
  assert.equal(state["lynn.theme.a"], true, "快照里记录的插件恢复到快照状态");
  assert.equal(state["lynn.theme.b"], false, "快照后新装插件保留当前状态，不被整表覆盖抹掉");
  assert.match(r.detail, /用户数据未动/);
});

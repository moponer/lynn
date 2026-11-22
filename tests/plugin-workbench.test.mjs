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
  // L1 插件不读 Kernel 的 dataRoot，自己解析 LYNN_HOME/~/.lynn（见 plugin-l1.ts 的 L1Api：
  // 只给 dataDir=插件 state）。不钉 LYNN_HOME，插件的 scan/clean 会落到真实 ~/.lynn 上。
  // spawn 继承父进程环境，隔离 worker 子进程同样被钉住（2026-11-20 事故后补上）。
  // 用 realpath：Node 权限模型对 8.3 短路径与长路径按两个字符串比对，
  // 沙箱参数与插件 dataRoot 必须是同一种写法（真实 ~/.lynn 本来就是长路径）。
  process.env.LYNN_HOME = fs.realpathSync.native(root);
  return root;
}

const PLUGIN = "lynn.core.junk-cleaner.ui";

/**
 * 启用 L1 工具插件（2026-11-22 架构审查 P0-#3/#4 后的新流程）：
 * 信任根修复后第三方 L1 默认关、启用须用户拍板——测试里模拟用户批准决策卡。
 * 兼容两种状态：若该插件仍被判 official（直启、无决策卡）也照常工作。
 */
async function approveL1(k, id) {
  const out = String(k.runTool("set_plugin_enabled", { id, enabled: true }));
  if (/拍板/.test(out)) {
    // 直接读决策队列，不走 session.snapshot：本组夹具里有最小化 task.json（{}），
    // 看板构建不是本测试的被测对象，别让它抢戏。
    const d = k.decisions.find((x) => x.kind === "plugin" && x.plugin?.id === id);
    assert.ok(d, "第三方 L1 启用要产生决策卡");
    await k.handle("decision.resolve", { id: d.id, action: "start" });
  }
}

test("工作台动作：白名单插件的 scan 能真跑到 L1 工具并返回结构化结果", async () => {
  const root = makeRoot();
  const k = new Kernel(root);
  await k.init();
  // 官方 L1 默认启用（listL1Entries 与 scan 同口径）；显式 activate 让用例不依赖 lateInit 的调度时机
  await approveL1(k, "lynn.core.junk-cleaner");
  // 批准决策时 requestReload 可能已把插件载进来（INPROC 同步、worker 排队），
  // 显式 activate 只为不依赖 lateInit 调度时机——已加载导致的工具名冲突按成功对待。
  try {
    await k.l1.activate("lynn.core.junk-cleaner");
  } catch (e) {
    if (!/已存在|冲突/.test(String(e?.message ?? e))) throw e;
  }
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

test("工作台动作：deepClean 清 1 小时前的任务产物，保留刚写的", async () => {
  const root = makeRoot();
  // LYNN_HOME 已钉到 root；造两个任务产物，一个 2 小时前、一个刚刚。
  const dir = path.join(root, "tasks", "task-test", "artifacts");
  fs.mkdirSync(dir, { recursive: true });
  const oldFile = path.join(dir, "old.exe");
  const newFile = path.join(dir, "new.exe");
  const metaFile = path.join(root, "tasks", "task-test", "task.json");
  fs.writeFileSync(oldFile, Buffer.alloc(2048, 1));
  fs.writeFileSync(newFile, Buffer.alloc(1024, 1));
  fs.writeFileSync(metaFile, "{}");
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
  fs.utimesSync(oldFile, twoHoursAgo, twoHoursAgo);
  fs.utimesSync(metaFile, twoHoursAgo, twoHoursAgo);

  const k = new Kernel(root);
  await k.init();
  await approveL1(k, "lynn.core.junk-cleaner");
  // 批准决策时 requestReload 可能已把插件载进来（INPROC 同步、worker 排队），
  // 显式 activate 只为不依赖 lateInit 调度时机——已加载导致的工具名冲突按成功对待。
  try {
    await k.l1.activate("lynn.core.junk-cleaner");
  } catch (e) {
    if (!/已存在|冲突/.test(String(e?.message ?? e))) throw e;
  }
  try {
    const scan = await k.handle("ui.panelAction", { plugin: PLUGIN, action: "scan", requestId: "s1" });
    assert.equal(scan.ok, true, JSON.stringify(scan));
    const tasks = scan.value.categories.find((c) => c.key === "tasks");
    assert.ok(tasks, "scan 结果里要有 tasks 分类");
    assert.ok(tasks.totalBytes >= 3072, "tasks 分类要包含 artifacts 的大小，实际 " + tasks.totalBytes);
    assert.equal(tasks.cleanableBytes, 0, "未满 7 天的任务产物不应算“安全可清理”");

    const cleaned = await k.handle("ui.panelAction", { plugin: PLUGIN, action: "deepClean", requestId: "s2" });
    assert.equal(cleaned.ok, true, JSON.stringify(cleaned));
    assert.ok(cleaned.value.freedBytes >= 2048, "应释放 2 小时前的产物");
    assert.equal(fs.existsSync(oldFile), false, "2 小时前的构建产物应被清理");
    assert.equal(fs.existsSync(newFile), true, "1 小时内的构建产物必须保留");
    assert.equal(fs.existsSync(metaFile), true, "任务记录（task.json）不能被深清理删掉");
  } finally {
    await k.dispose();
  }
});

test("工作台：ui.plugins 下发 lynn-plugin:// 地址（不再靠 srcdoc 继承宿主 CSP）", async () => {
  const root = makeRoot();
  const k = new Kernel(root);
  await k.init();
  try {
    const r = await k.handle("ui.plugins", {});
    const ui = r.plugins.find((p) => p.id === PLUGIN);
    assert.ok(ui, "工作台插件要出现在 ui.plugins 列表里");
    assert.equal(ui.workbench?.url, `lynn-plugin://${PLUGIN}/workbench.html`);
    // html 兜底通道保留（没有协议宿主的场景仍能显示，只是脚本不会跑）
    assert.equal(typeof ui.workbench?.html, "string");
  } finally {
    await k.dispose();
  }
});

test("工作台动作：非白名单插件被拒", async () => {
  const root = makeRoot();
  const k = new Kernel(root);
  await k.init();
  // 官方 L1 默认启用（listL1Entries 与 scan 同口径）；显式 activate 让用例不依赖 lateInit 的调度时机
  await approveL1(k, "lynn.core.junk-cleaner");
  // 批准决策时 requestReload 可能已把插件载进来（INPROC 同步、worker 排队），
  // 显式 activate 只为不依赖 lateInit 调度时机——已加载导致的工具名冲突按成功对待。
  try {
    await k.l1.activate("lynn.core.junk-cleaner");
  } catch (e) {
    if (!/已存在|冲突/.test(String(e?.message ?? e))) throw e;
  }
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
  // 官方 L1 默认启用（listL1Entries 与 scan 同口径）；显式 activate 让用例不依赖 lateInit 的调度时机
  await approveL1(k, "lynn.core.junk-cleaner");
  // 批准决策时 requestReload 可能已把插件载进来（INPROC 同步、worker 排队），
  // 显式 activate 只为不依赖 lateInit 调度时机——已加载导致的工具名冲突按成功对待。
  try {
    await k.l1.activate("lynn.core.junk-cleaner");
  } catch (e) {
    if (!/已存在|冲突/.test(String(e?.message ?? e))) throw e;
  }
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
    // 启动时 lateInit().loadAll() 会把已启用的 L1 载进来（2026-11-20 起）；
    // 这里显式停掉，才是在测「工具未就绪」这条分支，而不是假设它没被加载。
    k.l1.deactivate("lynn.core.junk-cleaner");
    const r = await k.handle("ui.panelAction", { plugin: PLUGIN, action: "scan" });
    assert.equal(r.ok, false);
    assert.equal(r.errorCode, "tool_disabled");
    assert.match(r.error, /启用/);
  } finally {
    await k.dispose();
  }
});

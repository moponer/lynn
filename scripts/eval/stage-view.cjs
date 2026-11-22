// stage.view 端到端实测（2026-11-21 契约升级）：真实 Electron + 真实内核 + mock 模型。
// 验证链路：U 档插件占 stage.view → 扫描下发 → 顶栏切换器出档 → 点击挂载 iframe
//   → lynn-plugin:// 协议文档可执行 → 数据桥把 Desk 快照喂进插件（插件渲染出真数据）→ 内核事件流过桥。
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { _electron: electron } = require("playwright-core");

const repo = path.resolve(__dirname, "..", "..");
const PLUGIN_ID = "lynn.lead.opsboard";
const PLUGIN_NAME = "指挥板";
const pluginSource = path.join(os.homedir(), ".lynn", "plugins", PLUGIN_ID);

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const home = tmp("lynn-stage-home-");
const project = tmp("lynn-stage-proj-");
const userData = tmp("lynn-stage-ud-");

function startMock() {
  return new Promise((resolve, reject) => {
    const { spawn } = require("node:child_process");
    const child = spawn(process.execPath, [path.join(__dirname, "mock-server.cjs"), JSON.stringify({ mode: "ok", chunks: 30, chunkDelayMs: 120, reply: "收到，这是桥测回复。数据桥在真实回合里应该同时收到 delta 流与卡片终态，看板右下的计数会自己动。" })], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d.toString();
      const line = buf.split("\n")[0];
      if (!line) return;
      try {
        const info = JSON.parse(line);
        resolve({ baseUrl: info.baseUrl, close: () => new Promise((r) => { child.once("exit", r); child.kill(); }) });
      } catch { /* wait */ }
    });
    child.on("error", reject);
  });
}

async function main() {
  console.log("stage-eval: mock starting");
  const mock = await startMock();
  fs.writeFileSync(
    path.join(home, "settings.json"),
    JSON.stringify({
      model: { id: "m-mock", label: "Mock", provider: "Mock", baseUrl: mock.baseUrl, model: "mock-1", apiKey: { encrypted: false, data: "mock-key" }, updatedAt: new Date().toISOString() },
      models: [],
      defaultModelId: "m-mock",
      prefs: { heartbeat: false, supervisor: false, autoStart: false, trayOnClose: false },
    }, null, 2),
    "utf-8",
  );
  // 把实测插件装进临时数据根（真实内核按 ~/.lynn 的同一条规则扫描）
  fs.cpSync(pluginSource, path.join(home, "plugins", PLUGIN_ID), { recursive: true });
  console.log("stage-eval: plugin seeded into", home);

  // 某些宿主会话全局注入 ELECTRON_RUN_AS_NODE=1（驱动别的 Electron 工具用）。
  // 不剔掉它，electron.exe 会以 Node 模式启动、拒收 --remote-debugging-port，
  // Playwright 只会给你一句莫名的 "Process failed to launch!"（2026-11-21 实测踩到）。
  const env = { ...process.env, LYNN_HOME: home, LYNN_PROJECT_DIR: project, LYNN_EVAL_USER_DATA: userData, LYNN_UPDATE_FEED: "", NODE_TEST_CONTEXT: "eval" };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    args: [path.join(__dirname, "eval-main.cjs")],
    cwd: repo,
    env,
    timeout: 120_000,
  });
  const win = await app.firstWindow({ timeout: 120_000 });
  const errors = [];
  win.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  win.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });

  const shotDir = path.join(repo, "shots");
  fs.mkdirSync(shotDir, { recursive: true });

  // 隔离 home 的 localStorage 是空的；先落 desk 再 reload，与 ui.cjs 同一纪律
  await win.evaluate(() => {
    localStorage.setItem("lynn.onboarded", "1");
    localStorage.setItem("lynn.stage.view", "desk");
  });
  await win.reload();
  await win.bringToFront();
  await win.waitForSelector(".composer-in", { timeout: 90_000 });
  console.log("stage-eval: booted to desk");

  // 1. 切换器出档：任务台 + 指挥板
  await win.waitForSelector(".stage-switch button", { timeout: 15_000 });
  const buttons = await win.$$eval(".stage-switch button", (els) => els.map((e) => e.textContent.trim()));
  assert.ok(buttons.some((t) => t.includes(PLUGIN_NAME)), "切换器里没有「" + PLUGIN_NAME + "」档：" + buttons.join(" / "));
  console.log("stage-eval: switcher =", buttons.join(" / "));

  // 2. 先发一条消息：composer 属于 Desk，切到舞台视图它就随 Desk 卸载了。
  // mock 回合的 delta/card 事件会在插件视图挂着时流过桥（第 4 步断言计数上涨）。
  await win.fill(".composer-in", "stage-view 桥测");
  await win.keyboard.press("Enter");
  console.log("stage-eval: message sent on desk");

  // 3. 点击挂载：StageFrame iframe 出现，src 指向协议地址
  await win.click('.stage-switch button:has-text("' + PLUGIN_NAME + '")');
  await win.waitForSelector(".stage-frame iframe", { timeout: 15_000 });
  const src = await win.$eval(".stage-frame iframe", (e) => e.src);
  assert.ok(src.indexOf("lynn-plugin://" + PLUGIN_ID + "/") === 0, "iframe src 不是协议地址：" + src);
  console.log("stage-eval: iframe src =", src);

  // 3. 数据桥断言：进插件自己的 frame，读它渲染出的 DOM——
  //    "BRIDGE · LIVE"（握手完成）、"快照 ≥1 帧"（快照真送到了）、工单看板节标题存在。
  let frame = null;
  for (let i = 0; i < 20 && !frame; i++) {
    frame = win.frames().find((f) => f.url().indexOf("lynn-plugin://" + PLUGIN_ID) === 0);
    if (!frame) await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(frame, "插件 frame 没挂上");
  await frame.waitForSelector("#frames", { timeout: 15_000 });
  let inner = "";
  for (let i = 0; i < 40; i++) {
    inner = await frame.evaluate(() => document.body.innerText);
    if (inner.indexOf("BRIDGE · LIVE") !== -1 && /快照 [1-9]/.test(inner)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(inner.indexOf("BRIDGE · LIVE") !== -1, "插件没完成握手：" + inner.slice(0, 200));
  assert.ok(/快照 [1-9]/.test(inner), "快照没送进插件：" + inner.slice(0, 200));
  assert.ok(inner.indexOf("工单看板") !== -1, "看板节没渲染");
  console.log("stage-eval: plugin DOM =", JSON.stringify(inner.replace(/\s+/g, " ").slice(0, 220)));

  // 4. 事件通道：回合已在 2.5 发出，delta/card 事件应正流过桥（计数上涨）
  const evBefore = Number((inner.match(/事件 (\d+)/) || [0, 0])[1]);
  let evAfter = evBefore;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      const cur = await frame.evaluate(() => document.body.innerText);
      evAfter = Number((cur.match(/事件 (\d+)/) || [0, evBefore])[1]);
    } catch { /* 帧可能被替换 */ }
    if (evAfter > evBefore) break;
  }
  assert.ok(evAfter > evBefore, "事件没流过桥（" + evBefore + " → " + evAfter + "）");
  console.log("stage-eval: events flowed " + evBefore + " → " + evAfter);

  // 5. 功能通道：插件输入框 → stage-action(send) → feed.send → 快照带新 user 卡回来。
  //    这是"UI 插件对接功能"的端到端证明——写通道也通了。
  const evAtAction = evAfter;
  await frame.fill("#cmd", "来自指挥板的下令");
  await frame.click("#send");
  let actionCard = false;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      actionCard = (await frame.evaluate(() => document.body.innerText)).includes("来自指挥板的下令");
    } catch { /* 帧替换 */ }
    if (actionCard) break;
  }
  assert.ok(actionCard, "send 动作之后插件消息流里没出现新 user 卡——写通道没通");
  console.log("stage-eval: action send -> feed card OK (events were at", evAtAction + ")");

  // 5.5 宿主兜底切换器常驻右下角：模式入口双保险的"保"那一半
  await win.waitForSelector(".stage-float .stage-switch button", { timeout: 10_000 });
  const floatBtns = await win.$$eval(".stage-float .stage-switch button", (els) => els.map((e) => e.textContent.trim()));
  assert.ok(floatBtns.includes("任务台"), "兜底切换器里没有任务台档：" + floatBtns.join(" / "));
  console.log("stage-eval: float switcher =", floatBtns.join(" / "));

  // 6. 截图留档（挂载 + 数据 + 下令结果都在台上）
  const shot = path.join(shotDir, "stage-view-opsboard.png");
  await win.screenshot({ path: shot, fullPage: false });
  console.log("stage-eval: screenshot ->", shot);

  // 7. 退出回路（两条都验）：插件自带的「任务台」钮（stage-exit）与宿主兜底切换器。
  await frame.click("#exit");
  await win.waitForSelector(".composer-in", { timeout: 15_000 });
  console.log("stage-eval: plugin stage-exit back to desk OK");
  await win.click('.stage-switch button:has-text("' + PLUGIN_NAME + '")');
  await win.waitForSelector(".stage-frame iframe", { timeout: 15_000 });
  await win.click('.stage-float button:has-text("任务台")');
  await win.waitForSelector(".composer-in", { timeout: 15_000 });
  console.log("stage-eval: host float switcher back to desk OK");

  assert.deepEqual(errors.filter((e) => e.indexOf("autoplay") === -1), [], "页面有错误：" + errors.slice(0, 4).join("；"));
  console.log("stage-eval: PASS");
  await app.close();
  await mock.close();
}

main().catch((err) => {
  console.error("stage-eval: FAIL:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});

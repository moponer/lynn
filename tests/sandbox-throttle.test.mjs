/**
 * 小 E 出站限速缓解（2026-11-23，sandbox-plan.md §6.3/§6.5）：
 *  - 限速下普通命令仍正常跑（flag 解析 + class 32 不破坏命令）；
 *  - loopback 不受限速影响（证明是缓解不是断网）；
 *  - noNetwork 恒 false（诚实，绝不谎报断网）；
 *  - throttleNetwork 全链路透传到 helper（--throttle-net）。
 * WAN 事实停滞已由研究实测（1B/s 12s 超时），此处不重复慢 WAN 测试。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { runInSandbox, decideSandboxMode } from "../dist/main/sandbox.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const helper = path.join(repo, "dist", "sandbox-exec.exe");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-thr-"));

test("noNetwork 恒 false（限速是缓解不是断网，诚实闸）", () => {
  // 各档判定都不报 noNetwork（AppContainer 启动路径未实现）
  for (const ac of [true, false]) {
    const d = decideSandboxMode({ provisioned: true, launchVerified: ac, reason: "" }, true, ac);
    assert.equal(d.limits.noNetwork, false, "noNetwork 绝不谎报");
  }
});

test("限速下普通命令仍正常跑（--throttle-net 不破坏命令）", async () => {
  if (!fs.existsSync(helper)) return; // 非 Windows/无 helper 跳过
  const r = await runInSandbox("cmd.exe /d /s /c \"exit 0\"", { throttleNetwork: true, timeoutMs: 15000 });
  assert.equal(r.started, true, "命令真跑了");
  assert.equal(r.ok, true, "限速不影响正常退出: " + r.stderr);
});

test("loopback 不受限速影响（证明缓解非断网）", async () => {
  if (!fs.existsSync(helper)) return;
  const server = http.createServer((req, res) => { res.writeHead(200); res.end("LOOPBACK_OK"); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const dir = tmp();
  const script = path.join(dir, "fetch.mjs");
  fs.writeFileSync(script, "fetch(process.env.TEST_URL).then(r=>r.text()).then(t=>{console.log(t);process.exit(0)}).catch(e=>{console.error(String(e));process.exit(1)});");
  try {
    const r = await runInSandbox("node " + JSON.stringify(script), {
      throttleNetwork: true,
      timeoutMs: 15000,
      env: { ...process.env, TEST_URL: "http://127.0.0.1:" + port + "/" },
    });
    assert.equal(r.started, true);
    assert.match(r.stdout, /LOOPBACK_OK/, "loopback 在限速下仍通: " + r.stderr);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("不传 throttleNetwork 时命令正常（基线，授权网络单不受影响）", async () => {
  if (!fs.existsSync(helper)) return;
  const r = await runInSandbox("cmd.exe /d /s /c \"exit 0\"", { timeoutMs: 15000 });
  assert.equal(r.ok, true, r.stderr);
});

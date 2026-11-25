/**
 * 大 E 隔离档实测（2026-11-23）：--runas 以专用沙箱账户跑命令，防火墙规则真断网。
 * 需先 provisioning（scripts/provision-sandbox.ps1，管理员）。未 provisioning 则 skip。
 * 验证：沙箱账户网络被拦（NET_BLOCKED）；命令本身能跑（exit 0）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runInSandbox, isIsolatedProvisioned } from "../dist/main/sandbox.js";


const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const exe = path.join(repo, "dist", "sandbox-exec.exe");
const sbxDir = path.join(repo, ".sbx");
const provisioned = process.platform === "win32" && fs.existsSync(exe) && fs.existsSync(path.join(sbxDir, "account.bin"));

/**
 * 这些用例要先往沙箱账户的 profile 写脚本，沙箱账户才读得到。
 * 如果当前用户对该目录没有写权（provisioning 的 ACL 没放开），写脚本这一步就 EPERM。
 * 这是环境问题，不是沙箱逻辑失败——明确跳过并打一行提示，别把红字当成产品回归。
 */
const SBX_HOME_PREP = "C:\\Users\\LynnSandbox";
const sbxHomeWritable = (() => {
  if (!provisioned) return false;
  try {
    fs.mkdirSync(SBX_HOME_PREP, { recursive: true });
    const probe = path.join(SBX_HOME_PREP, ".lynn-wprobe");
    fs.writeFileSync(probe, "x");
    fs.rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
})();
if (provisioned && !sbxHomeWritable) {
  console.warn("[sandbox-isolated] C:\\Users\\LynnSandbox 对当前用户不可写，isolated 用例跳过（需管理员修 provisioning ACL）");
}
const ready = provisioned && sbxHomeWritable;

function sandboxPwd() {
  // DPAPI 解密（仅本机）——经 PowerShell ProtectedData
  const out = execFileSync("pwsh", ["-NoProfile", "-Command",
    "$e=[IO.File]::ReadAllBytes('" + path.join(sbxDir, "account.bin") + "');[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($e,$null,'LocalMachine'))"],
    { encoding: "utf8" }).trim();
  return out;
}

// 自包含：测试脚本写进沙箱 profile（沙箱账户可读），不依赖外部预置文件。
const SBX_HOME = "C:\\Users\\LynnSandbox";
function ensureSbxScripts() {
  fs.mkdirSync(SBX_HOME, { recursive: true });
  fs.writeFileSync(path.join(SBX_HOME, "netprint.cjs"),
    'const c=new AbortController();const t=setTimeout(()=>c.abort(),8000);fetch("https://example.com",{signal:c.signal}).then(r=>{clearTimeout(t);console.log("NET_OK "+r.status)}).catch(e=>{clearTimeout(t);console.log("NET_BLOCKED "+String(e.message||e))});');
  fs.writeFileSync(path.join(SBX_HOME, "writetest.cjs"),
    'const fs=require("fs");const ws=process.argv[2];const out=[];try{fs.writeFileSync(ws+"\\probe.txt","x");out.push("WS_WRITE_OK")}catch(e){out.push("WS_WRITE_DENIED "+e.code)};try{fs.writeFileSync("C:\\Windows\\lynn-sbx-probe.txt","x");out.push("WIN_WRITE_OK")}catch(e){out.push("WIN_WRITE_DENIED "+e.code)};console.log(out.join(" | "));');
}

(ready ? test : test.skip)("大 E：沙箱账户命令能跑但网络被真断", () => {
  const pwd = sandboxPwd();
  const home = "C:\\Users\\LynnSandbox";
  const script = path.join(home, "nettest.cjs");
  const out = path.join(home, "nettest-out.txt");
  fs.writeFileSync(script, 'const fs=require("fs");const c=new AbortController();const t=setTimeout(()=>c.abort(),8000);fetch("https://example.com",{signal:c.signal}).then(r=>{clearTimeout(t);fs.writeFileSync(process.argv[2],"NET_OK "+r.status)}).catch(e=>{clearTimeout(t);fs.writeFileSync(process.argv[2],"NET_BLOCKED "+String(e.message||e))});');
  try { fs.unlinkSync(out); } catch {}
  const node = process.execPath;
  const cmd = '"' + node + '" "' + script + '" "' + out + '"';
  execFileSync(exe, ["--runas", "LynnSandbox", pwd, "--", cmd], { encoding: "utf8", timeout: 30000 });
  const result = fs.existsSync(out) ? fs.readFileSync(out, "utf8") : "";
  assert.match(result, /NET_BLOCKED/, "沙箱账户网络应被防火墙规则真断: " + result);
});
(ready ? test : test.skip)("大 E production：runInSandbox 未授权网络走 isolated 真断网", async () => {
  assert.equal(isIsolatedProvisioned(repo), true, "provisioning 就绪");
  ensureSbxScripts();
  const node = process.execPath;
  const cmd = '"' + node + '" "C:\\Users\\LynnSandbox\\netprint.cjs"';
  const r = await runInSandbox(cmd, { throttleNetwork: true, dataRoot: repo, timeoutMs: 30000 });
  assert.equal(r.started, true, "命令真跑了: " + r.reason);
  assert.match(r.stdout, /NET_BLOCKED/, "未授权网络应被 isolated 档真断: " + r.stdout + " | " + r.stderr);
});

(ready ? test : test.skip)("大 E production：授权网络（throttleNetwork=false）不走 isolated", async () => {
  ensureSbxScripts();
  const node = process.execPath;
  const cmd = '"' + node + '" "C:\\Users\\LynnSandbox\\netprint.cjs"';
  const r = await runInSandbox(cmd, { throttleNetwork: false, dataRoot: repo, timeoutMs: 30000 });
  assert.match(r.stdout, /NET_OK/, "授权网络应能联网: " + r.stdout + " | " + r.stderr);
});
(ready ? test : test.skip)("大 E 仅工作区写：工作区可写、系统盘拒（Codex WRITE_RESTRICTED）", async () => {
  ensureSbxScripts();
  const ws = path.join(repo, ".sbx", "wstest");
  fs.mkdirSync(ws, { recursive: true });
  const node = process.execPath;
  const cmd = '"' + node + '" "C:\\Users\\LynnSandbox\\writetest.cjs" "' + ws + '"';
  const r = await runInSandbox(cmd, { throttleNetwork: true, dataRoot: repo, cwd: ws, timeoutMs: 30000 });
  assert.equal(r.started, true, "命令真跑: " + r.reason);
  assert.match(r.stdout, /WS_WRITE_OK/, "工作区应可写: " + r.stdout);
  assert.match(r.stdout, /WIN_WRITE_DENIED/, "系统盘应拒写: " + r.stdout);
  try { fs.rmSync(ws, { recursive: true, force: true }); } catch {}
});

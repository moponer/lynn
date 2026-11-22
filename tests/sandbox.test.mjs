/**
 * 沙箱接入层（P5-1b / 13 章 M4–M5）。
 *
 * 这组断言的重心**不是**"沙箱能跑"，而是"沙箱缺席时会不会撒谎"：
 *  1. helper 缺失 / 探针失败 → mode=off 或 jobonly，**绝不允许**出现 appcontainer；
 *  2. 只有 launchVerified=true 才认 appcontainer；探针自己说 mode=appcontainer 也不算
 *     （"能建 profile"和"能隔离进程"是两件事）；
 *  3. jobonly 下必须如实说 noNetwork=false / fileIsolation=false——它确实挡不住这两项。
 *
 * 本机实测（2026-11-17）：内置管理员账户，AppContainer 的 profile 能建（provisioned=true），
 * 但容器内启动路径未实现未验证 → launchVerified=false → 实际 jobonly。
 *
 * P0-#6（2026-11-22）：原来"探针成功 → mode=appcontainer + noNetwork=true"的断言编码的是
 * 谎报——native 的 AppContainer 启动路径根本没实现（main.rs 自认），runInSandbox 实际走
 * --shell。现在档位被 APPCONTAINER_LAUNCH_IMPLEMENTED=false 闸住：探针照跑（诊断价值），
 * 但 appcontainer 档恒不可达。下方 decideSandboxMode 纯函数测试模拟 acOk=true 验证降档如实。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  probeSandbox,
  sandboxVerdict,
  resetSandboxProbe,
  runInSandbox,
  decideSandboxMode,
  APPCONTAINER_LAUNCH_IMPLEMENTED,
} from "../dist/main/sandbox.js";

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "lynn-sandbox-"));
}

test("helper 不存在 → mode=off，且 probed=false（「不知道」不等于「不支持」）", () => {
  const empty = tmp();
  const v = probeSandbox({ appRoot: empty });
  // appRoot 只影响第一个候选；dist/ 与 target/ 里可能真的有 helper，所以这里只断言：
  // 如果最终没找到或没探成功，档位必须是 off，绝不能是 appcontainer
  if (!v.helperPath) {
    assert.equal(v.mode, "off");
    assert.equal(v.probed, false);
    assert.match(v.reason, /工具层边界|没有原生沙箱/);
  }
  assert.notEqual(v.mode, "appcontainer", "没有验证过的路径，永远不许报 appcontainer");
});

test("档位判定只认实测启动，不认探针自报的 mode（P0-#6 闸门）", () => {
  const v = sandboxVerdict();
  if (!APPCONTAINER_LAUNCH_IMPLEMENTED) {
    // P0-#6：AppContainer 启动路径未实现（main.rs 自认），探针成功只有诊断价值。
    // 旧断言"若报 appcontainer 则 noNetwork=true"编码的是谎报——改成：这一档根本不许出现。
    assert.notEqual(v.mode, "appcontainer", "启动路径未实现，永远不许报 appcontainer");
    assert.equal(v.appContainerVerified, false, "真能在 AppContainer 里执行才算，当前恒 false");
    assert.equal(v.limits.noNetwork, false, "没有 AppContainer 启动就没有断网，不许写 true");
  }
  if (v.mode === "restricted") {
    // 标准用户级降权：系统盘写被拒=有写隔离；但非仅工作区、不断网
    assert.equal(v.launchVerified, true, "报 restricted 必须实测起得来");
    assert.equal(v.limits.fileIsolation, true, "标准用户级有写隔离");
    assert.equal(v.limits.noNetwork, false, "restricted 不断网，不许写 true");
  } else if (v.mode !== "appcontainer") {
    assert.equal(v.launchVerified, false);
    // jobonly / off 必须如实承认挡不住断网与文件隔离
    assert.equal(v.limits.noNetwork, false, "jobonly 挡不住断网，不许写 true");
    assert.equal(v.limits.fileIsolation, false, "jobonly 挡不住文件 ACL，不许写 true");
  }
});

// ---------- P0-#6：AppContainer 启动闸门（纯函数直测，模拟探针结论） ----------

test("P0-#6：acProbe 成功 + restricted 可用 → 仍按 restricted 执行，noNetwork=false", () => {
  // acOk=true 模拟 --appcontainer-probe 成功。旧代码这里会报 appcontainer + noNetwork=true，
  // 但 runInSandbox 实际只走 --shell（Job Object）——界面"已断网"是谎报，现在如实降档。
  const d = decideSandboxMode({}, true, true);
  assert.equal(d.mode, "restricted", "探针通过但启动路径未实现，必须降档");
  assert.equal(d.appContainerVerified, false, "语义=真能在 AppContainer 里执行，当前恒 false");
  assert.equal(d.limits.noNetwork, false, "没有 AppContainer 启动就没有断网");
  assert.equal(d.limits.fileIsolation, true, "restricted 的标准用户级写隔离是真的，如实 true");
  assert.match(d.reason, /AppContainer 探针通过但启动路径未实现/, "降档要如实说明原因");
  assert.match(d.reason, /按 restricted 档执行/, "说清按哪一档执行");
});

test("P0-#6：acProbe 成功 + restricted 不可用 → jobonly，断网/文件隔离都 false", () => {
  const d = decideSandboxMode({ reason: "探针原话" }, false, true);
  assert.equal(d.mode, "jobonly");
  assert.equal(d.limits.noNetwork, false);
  assert.equal(d.limits.fileIsolation, false);
  assert.equal(d.appContainerVerified, false);
  assert.match(d.reason, /按 jobonly 档执行/);
  assert.match(d.reason, /探针原话/, "探针原有 reason 保留（诊断价值）");
});

test("P0-#6：探针自报 launchVerified=true 也不作数（闸门关闭）", () => {
  const d = decideSandboxMode({ launchVerified: true }, false, false);
  assert.equal(d.mode, "jobonly", "启动路径未实现时，探针自报不决定档位");
  assert.equal(d.limits.noNetwork, false);
  assert.equal(d.appContainerVerified, false);
});

test("P0-#6：acProbe 未通过 + restricted 通过 → restricted，不追加降档说明", () => {
  const d = decideSandboxMode({}, true, false);
  assert.equal(d.mode, "restricted");
  assert.equal(d.restrictedVerified, true);
  assert.equal(d.launchVerified, true, "restricted 真起过进程，launchVerified 如实 true");
  assert.ok(!d.reason.includes("探针通过"), "探针没过就没有降档说明可追加");
});

test("P0-#6：闸门常量当前必须为 false（启动路径实现并实测后才许置 true）", () => {
  assert.equal(
    APPCONTAINER_LAUNCH_IMPLEMENTED,
    false,
    "若此断言失败说明有人开了闸门——必须先实现并实测 native 启动路径、接上 runInSandbox 子命令，再更新这组测试",
  );
});

test("探针结论要能解释原因（不是只给个布尔或错误码）", () => {
  const v = sandboxVerdict();
  if (v.probed) {
    assert.ok(v.reason.length > 10, `原因太短：${v.reason}`);
    assert.ok(!/^ok$/i.test(v.reason) || v.mode === "appcontainer", "没到 appcontainer 却只说 ok 等于没解释");
  }
});

test("mode=off 时 runInSandbox 明确拒绝，不悄悄照跑", async () => {
  // 构造一个必然 off 的判定：非 win32 平台天然 off；win32 上找不到 helper 时也 off
  const v = sandboxVerdict();
  if (v.mode !== "off") return; // 本机有 helper 时这条不适用
  const r = await runInSandbox("echo hi");
  assert.equal(r.ok, false);
  assert.equal(r.code, null);
  assert.match(r.reason ?? "", /工具层边界|没有原生沙箱|探针/);
});

test("沙箱里跑命令：输出与退出码都要透传（本机有 helper 时）", async () => {
  const v = sandboxVerdict();
  if (v.mode === "off") return;
  const ok = await runInSandbox('node -e "console.log(12345)"');
  assert.equal(ok.ok, true, `命令应当成功：${ok.stderr || ok.reason || ""}`);
  assert.match(ok.stdout, /12345/, "子进程的 stdout 必须传回来——不透传的话成员看不到任何结果");

  const bad = await runInSandbox('node -e "process.exit(7)"');
  assert.equal(bad.code, 7, "退出码必须透传，否则失败会被当成成功");
});

test("沙箱里内存上限真的生效（限制 128MB 时分配 1GB 应失败）", async () => {
  const v = sandboxVerdict();
  if (v.mode === "off") return;
  const limited = await runInSandbox('node -e "Buffer.alloc(1024*1024*1024);console.log(777)"', { memoryMb: 128 });
  assert.notEqual(limited.code, 0, "限制 128MB 时 1GB 分配不该成功");
  assert.ok(!limited.stdout.includes("777"), "分配没成功就不该打印成功标记");

  const free = await runInSandbox('node -e "Buffer.alloc(1024*1024*1024);console.log(777)"', { memoryMb: 2048 });
  assert.equal(free.code, 0, "同样的分配在 2GB 限制下应当成功（说明挡的是限额不是代码）");
});

test("探针缓存：同一进程内只探一次（避免每次派单都起个子进程）", () => {
  resetSandboxProbe();
  const a = sandboxVerdict();
  const b = sandboxVerdict();
  assert.equal(a, b, "缓存的必须是同一个对象，不是每次重新算");
});
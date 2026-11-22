/**
 * 插件详情「文件」页的后端（2026-11-20）。
 *
 * 守三件事：
 *  ① 只列插件目录里的文件——state/ 私有运行态与隐藏文件不进详情；
 *  ② 读文件不能成为"读任意本地文件"的通道：../ 一律拒；
 *  ③ 二进制不预览、超大文件截断并如实标注。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { listPluginFiles, readPluginFile } from "../dist/main/plugin-files.js";

function makePlugin() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-plug-files-"));
  const dir = path.join(root, "lynn.demo.p");
  fs.mkdirSync(path.join(dir, "ui"), { recursive: true });
  fs.mkdirSync(path.join(dir, "state"), { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.json"), '{"id":"lynn.demo.p"}');
  fs.writeFileSync(path.join(dir, "README.md"), "# demo");
  fs.writeFileSync(path.join(dir, "ui", "workbench.html"), "<p>hi</p>");
  fs.writeFileSync(path.join(dir, "state", "private.log"), "token=secret");
  fs.writeFileSync(path.join(dir, ".hidden"), "x");
  fs.writeFileSync(path.join(dir, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));
  fs.writeFileSync(path.join(root, "outside.txt"), "secret");
  return { root, dir };
}

test("列文件：只看插件目录，跳过 state/ 与隐藏文件", () => {
  const { dir } = makePlugin();
  const { files } = listPluginFiles(dir);
  const paths = files.map((f) => f.path).sort();
  // state/ 与隐藏文件不出现；二进制会列（能不能看是"读"那一步的事）
  assert.deepEqual(paths, ["README.md", "logo.png", "plugin.json", "ui/workbench.html"].sort());
  assert.ok(files.every((f) => typeof f.bytes === "number" && f.bytes >= 0));
});

test("读文件：文本能读，二进制与 ../ 被拒", () => {
  const { dir } = makePlugin();
  const ok = readPluginFile(dir, "ui/workbench.html");
  assert.equal(ok.ok, true);
  assert.equal(ok.ok && ok.text, "<p>hi</p>");

  const escape = readPluginFile(dir, "../outside.txt");
  assert.equal(escape.ok, false);
  assert.match(escape.ok === false ? escape.error : "", /不在插件目录/);

  const binary = readPluginFile(dir, "logo.png");
  assert.equal(binary.ok, false);
  assert.match(binary.ok === false ? binary.error : "", /二进制/);

  const missing = readPluginFile(dir, "nope.ts");
  assert.equal(missing.ok, false);
});

test("内核接线：plugins.files / plugins.file 读的是真插件目录，越界路径被拒", async () => {
  const { Kernel } = await import("../dist/main/kernel.js");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-plug-rpc-"));
  fs.mkdirSync(path.join(root, "plugins"), { recursive: true });
  fs.cpSync(path.resolve("plugins/junk-cleaner"), path.join(root, "plugins", "lynn.core.junk-cleaner"), { recursive: true });
  const k = new Kernel(root);
  await k.init();
  try {
    const list = await k.handle("plugins.files", { id: "lynn.core.junk-cleaner" });
    assert.equal(list.ok, true, JSON.stringify(list));
    assert.ok(list.files.some((f) => f.path === "plugin.json"), JSON.stringify(list.files.map((f) => f.path)));
    assert.ok(!list.files.some((f) => f.path.startsWith("state/")), "state/ 是插件私有运行态，不该出现");

    const one = await k.handle("plugins.file", { id: "lynn.core.junk-cleaner", path: "plugin.json" });
    assert.equal(one.ok, true, JSON.stringify(one));
    assert.match(one.text, /lynn\.core\.junk-cleaner/);

    const escape = await k.handle("plugins.file", { id: "lynn.core.junk-cleaner", path: "../../../windows/win.ini" });
    assert.equal(escape.ok, false);

    const ghost = await k.handle("plugins.files", { id: "lynn.nope.missing" });
    assert.equal(ghost.ok, false);
  } finally {
    await k.dispose();
  }
});

test("超大文件：只读前 256KB，并标注 truncated", () => {
  const { dir } = makePlugin();
  fs.writeFileSync(path.join(dir, "big.txt"), "a".repeat(300 * 1024));
  const r = readPluginFile(dir, "big.txt");
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.truncated, true);
  assert.equal(r.ok && r.bytes, 300 * 1024);
  assert.equal(r.ok && r.text.length, 256 * 1024);
});

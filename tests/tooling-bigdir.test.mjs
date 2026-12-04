// 大目录检索（2026-12-04 用户口径）：
//   1) grep 走 ripgrep（随包 vendor/ripgrep/rg.exe），跳过 node_modules 等重目录；
//   2) 递归扫盘命令（dir /s、Get-ChildItem -Recurse、find /、ls -R）在入口就被拒绝，并给出替代工具。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Toolkit } from "../dist/main/toolkit.js";
import { recursiveScanHint } from "../dist/main/toolkit.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-rg-"));

test("ripgrep 二进制随包存在（vendor/ripgrep/rg.exe）", () => {
  const exe = process.platform === "win32" ? "rg.exe" : "rg";
  const p = path.join(process.cwd(), "vendor", "ripgrep", exe);
  assert.ok(fs.existsSync(p), "随包应带 ripgrep：" + p);
  assert.ok(fs.statSync(p).size > 1_000_000, "二进制大小异常：" + fs.statSync(p).size);
});

test("grep 跳过 node_modules（真 rg 行为），命中工作区文件", async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "a.ts"), "const needle = 1;\n", "utf-8");
  fs.writeFileSync(path.join(root, "node_modules", "pkg", "index.js"), "const needle = 2;\n", "utf-8");
  const tk = new Toolkit(root);
  const out = await tk.grep({ pattern: "needle" });
  assert.match(out, /src\/a\.ts:1:/, "应命中工作区文件：" + out);
  assert.ok(!out.includes("node_modules"), "node_modules 必须被跳过：" + out);
});

test("grep 没命中时文案保持「没有匹配行。」（既有语义不变）", async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "a.txt"), "hello\n", "utf-8");
  const tk = new Toolkit(root);
  assert.equal(await tk.grep({ pattern: "绝对不存在的词" }), "没有匹配行。");
});

test("递归扫盘命令在入口被拒，并指向 grep/glob", () => {
  const cases = [
    "dir /s /b",
    "dir C:\\big /a /s",
    "Get-ChildItem -Recurse -Filter *.ts",
    "gci . -Recurse",
    "ls -R",
    "find . -name '*.ts'",
    "tree /f",
  ];
  for (const c of cases) {
    const hint = recursiveScanHint(c);
    assert.ok(hint, "应识别为递归扫盘：" + c);
    assert.match(hint, /grep/, "要指向 grep：" + hint);
    assert.match(hint, /glob/, "要指向 glob：" + hint);
  }
});

test("正常命令不被误伤", () => {
  for (const c of [
    "node -v",
    "npm run build",
    "dir",
    "dir /a",
    "git status",
    "type package.json",
    "Get-ChildItem .",
    "rg needle src",
  ]) {
    assert.equal(recursiveScanHint(c), null, "不该拦：" + c);
  }
});

test("run_command 真的拒绝递归扫盘（走执行入口，不只是纯函数）", async () => {
  const root = tmp();
  const tk = new Toolkit(root);
  const out = await tk.runCommand({ command: "dir /s /b" });
  assert.match(out, /已拒绝执行/, "执行入口要拒：" + out);
  assert.match(out, /grep/, "要给出替代：" + out);
});

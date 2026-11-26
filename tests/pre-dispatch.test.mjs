import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runPreDispatch, PRE_DISPATCH_TOOLS } from "../dist/main/pre-dispatch.js";

/**
 * 预派发（P2，2026-11-26）：spawn 前只读探路，结果进成员简报。
 * 守三件事：只允许三类只读动作；路径仍受工作区/只读根约束；输出有预算。
 */

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "lynn-predispatch-"));
}

test("预派发：list_dir/read_file 工作区内可用；越界与写类工具被拒", () => {
  const wd = tmpDir();
  fs.writeFileSync(path.join(wd, "a.txt"), "材料：型号 X-42\n第二行\n", "utf-8");
  fs.mkdirSync(path.join(wd, "sub"));
  fs.writeFileSync(path.join(wd, "sub", "b.md"), "# B\n", "utf-8");

  const out = runPreDispatch(
    [
      { tool: "list_dir", args: { path: "." } },
      { tool: "read_file", args: { path: "a.txt" } },
      { tool: "read_file", args: { path: "../escape.txt" } },
      { tool: "run_command", args: { command: "Get-ChildItem" } },
    ],
    { workdir: wd },
  );
  assert.match(out, /list_dir/);
  assert.match(out, /a\.txt/);
  assert.match(out, /sub\/（目录）/);
  assert.match(out, /材料：型号 X-42/);
  assert.match(out, /路径不在工作区\/只读根/, "越界读必须被拒绝");
  assert.match(out, /run_command：不允许/, "写/命令类工具必须被拒绝");
  assert.ok(out.includes(PRE_DISPATCH_TOOLS.join(" / ")), "拒绝文案要说清允许列表");
});

test("预派发：只读根里的文件可读；probe_path 只 stat", () => {
  const wd = tmpDir();
  const ext = tmpDir();
  const file = path.join(ext, "outside.txt");
  fs.writeFileSync(file, "外部材料", "utf-8");

  const out = runPreDispatch(
    [
      { tool: "read_file", args: { path: file } },
      { tool: "probe_path", args: { path: file } },
    ],
    { workdir: wd, readRoots: [ext] },
  );
  assert.match(out, /外部材料/);
  assert.match(out, /probe_path .*：存在，文件 \d+ 字节/);
});

test("预派发：输出有预算；空/非法输入返回空串", () => {
  const wd = tmpDir();
  fs.writeFileSync(path.join(wd, "big.txt"), "x".repeat(5000), "utf-8");
  const out = runPreDispatch([{ tool: "read_file", args: { path: "big.txt" } }], { workdir: wd, maxChars: 300 });
  assert.ok(out.length <= 300, `输出超预算：${out.length}`);

  assert.equal(runPreDispatch([], { workdir: wd }), "");
  assert.equal(runPreDispatch("not-array", { workdir: wd }), "");
});

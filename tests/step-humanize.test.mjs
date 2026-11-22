// 步骤人话化（2026-11-22 打磨）：对话流里的工具动作要变成用户能看懂的一句。
import { test } from "node:test";
import assert from "node:assert/strict";
import { humanizeStep } from "../dist/main/step-humanize.js";

test("目录/命令类不贴完整参数", () => {
  assert.equal(humanizeStep("list_dir：."), "查看目录");
  assert.equal(humanizeStep("list_dir：src/main"), "查看目录 main");
  assert.match(humanizeStep("执行：powershell -NoProfile -Command \"try {…\""), /运行命令/);
  assert.doesNotMatch(humanizeStep("执行：powershell -NoProfile -Command \"try {…\""), /try/);
});

test("文件类只露 basename，不露完整路径", () => {
  assert.equal(humanizeStep("read_file：C:\\Users\\Admin\\a.ts"), "读取 a.ts");
  assert.equal(humanizeStep("read_file：x/y/report.md"), "读取 report.md");
  assert.doesNotMatch(humanizeStep("read_file：C:\\Users\\Admin\\a.ts"), /Users/);
});

test("检索只露关键词；写入/修改原样", () => {
  assert.equal(humanizeStep("grep：TODO src/a.ts"), "检索 TODO");
  assert.match(humanizeStep("写入 report.md（+3/-1）"), /写入 report.md/);
});

test("未知工具只给名字，不贴长参数；note 类截断", () => {
  assert.equal(humanizeStep("weird_tool：averylongargumentthatgoesonandon"), "执行 weird_tool");
  assert.ok(humanizeStep("x".repeat(500)).length <= 81);
});

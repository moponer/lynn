// 统一文本抽取器（2026-11-28）：占位检查能看进 docx / pptx / xlsx / pdf。
//
// 事故链：占位检查最初只读纯文本 → docx 里的「待定」漏过 → 补了 docx/pptx →
// 下一个格式（xlsx/pdf）还会漏。所以收敛成一处 extractText，新增格式只改那里。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { extractText } from "../dist/main/doc-text.js";
import { writeDocxFile, writeXlsxFile, writePptxFile } from "../dist/main/office-writers.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-dtext-"));

test("xlsx：单元格文本能抽出来（含「待定」）", async () => {
  const dir = tmp();
  const file = path.join(dir, "表.xlsx");
  await writeXlsxFile(file, {
    sheets: [{ name: "台账", headers: ["项目", "负责"], rows: [["用例执行", "待定"]] }],
  });
  const got = await extractText(file);
  assert.equal(got.kind, "xlsx");
  assert.equal(got.supported, true);
  assert.match(got.text, /用例执行/);
  assert.match(got.text, /待定/, "占位词要能被抽出来，否则闸看不见");
});

test("docx：正文抽出来", async () => {
  const dir = tmp();
  const file = path.join(dir, "报.docx");
  await writeDocxFile(file, { blocks: [{ type: "heading", level: 1, text: "标题" }, { type: "paragraph", text: "负责：待定" }] });
  const got = await extractText(file);
  assert.equal(got.kind, "docx");
  assert.match(got.text, /待定/);
});

test("pptx：每页文字抽出来", async () => {
  const dir = tmp();
  const file = path.join(dir, "汇报.pptx");
  await writePptxFile(file, { slides: [{ kind: "cover", title: "复盘" }, { kind: "bullets", title: "风险", bullets: ["待定"] }] });
  const got = await extractText(file);
  assert.equal(got.kind, "pptx");
  assert.match(got.text, /待定/);
});

test("纯文本：原样读出", async () => {
  const dir = tmp();
  const file = path.join(dir, "a.md");
  fs.writeFileSync(file, "# 标题\n\n负责：待定\n", "utf8");
  const got = await extractText(file);
  assert.equal(got.kind, "text");
  assert.match(got.text, /待定/);
});

test("认不出的格式：如实标 unsupported（不是'检查通过'）", async () => {
  const dir = tmp();
  const file = path.join(dir, "截图.png");
  fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
  const got = await extractText(file);
  assert.equal(got.supported, false);
  assert.ok(got.note && got.note.length > 0, "要说明为什么没检查");
});

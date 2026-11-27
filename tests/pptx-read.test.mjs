// PPT 文本读取（2026-11-27）：能做不能验等于没有验收。
// 事故：PPT 做出来了，但封面标题被写成工作区名，风铃看不到幻灯片上的字，验收照样放行。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { readPptxText } from "../dist/main/pptx-read.js";
import { writePptxFile } from "../dist/main/office-writers.js";

test("readPptxText：按页抽出文字，页序正确", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-pptxr-"));
  const file = path.join(dir, "deck.pptx");
  await writePptxFile(file, {
    title: "周报",
    slides: [
      { kind: "cover", title: "周报", subtitle: "第 12 周" },
      { kind: "bullets", title: "本周进展", bullets: ["完成台账录入", "接口联调通过"] },
      { kind: "stats", title: "关键数字", stats: [{ value: "283 万", label: "季度营收" }] },
      { kind: "table", title: "明细", headers: ["月份", "营收"], rows: [["1月", "86"]] },
    ],
  });
  const r = readPptxText(fs.readFileSync(file));
  assert.equal(r.slides.length, 4, "应读到 4 页");
  assert.match(r.slides[0], /周报/);
  assert.match(r.slides[1], /完成台账录入/);
  assert.match(r.slides[2], /283 万/);
  assert.match(r.slides[3], /1月/);
  assert.ok(r.text.includes("本周进展"), "全文应含标题");
});

test("readPptxText：非 pptx 输入不炸，返回空", () => {
  const r = readPptxText(Buffer.from("not a zip at all"));
  assert.equal(r.slides.length, 0);
  assert.equal(r.text, "");
});

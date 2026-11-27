import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import JSZip from "jszip";
import { writeDocxFile, writeXlsxFile, writePptxFile } from "../dist/main/office-writers.js";

/**
 * 办公写入器（2026-11-27 换库）：docx / pptxgenjs / exceljs。
 *
 * 不依赖 Python 校验——直接解 zip 看 OOXML 结构：零件齐不齐、文字在不在、公式写没写进去。
 * 这比"文件能打开"更硬：缺 [Content_Types].xml 的文件很多阅读器能打开，Word 会报损坏。
 */

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-office-"));

async function parts(file) {
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const names = Object.keys(zip.files);
  const read = async (name) => (zip.file(name) ? zip.file(name).async("string") : "");
  return { names, read };
}

test("docx：结构完整（Content_Types/document/styles），标题/表格/正文都在", async () => {
  const dir = tmp();
  const file = path.join(dir, "报告.docx");
  const { bytes } = await writeDocxFile(file, {
    title: "季度经营分析",
    blocks: [
      { type: "heading", level: 1, text: "季度经营分析报告" },
      { type: "paragraph", text: "这是正文第一段，必须有实质内容。" },
      { type: "bullet", text: "要点一" },
      { type: "table", headers: ["月份", "营收"], rows: [["1月", "86.0"], ["2月", "92.0"]] },
    ],
    pageNumbers: true,
  });
  assert.ok(bytes > 3000, `文件太小，可能是空壳：${bytes}`);
  const { names, read } = await parts(file);
  for (const need of ["[Content_Types].xml", "word/document.xml", "word/styles.xml"]) {
    assert.ok(names.includes(need), `缺零件 ${need}：${names.slice(0, 8).join(",")}`);
  }
  const doc = await read("word/document.xml");
  assert.match(doc, /季度经营分析报告/);
  assert.match(doc, /这是正文第一段/);
  assert.match(doc, /<w:tbl>/, "表格应是真 w:tbl");
  assert.match(doc, /要点一/);
});

test("xlsx：表头 + 数据 + 公式真写进去了（不是算好的常量）", async () => {
  const dir = tmp();
  const file = path.join(dir, "销售.xlsx");
  await writeXlsxFile(file, {
    sheets: [
      {
        name: "销售明细",
        headers: ["月份", "营收", "成本", "毛利"],
        rows: [
          ["1月", 860000, 610000, "=B2-C2"],
          ["2月", 920000, 655000, "=B3-C3"],
          ["合计", "=SUM(B2:B3)", "=SUM(C2:C3)", "=B4-C4"],
        ],
      },
    ],
  });
  const { names, read } = await parts(file);
  assert.ok(names.includes("xl/workbook.xml"), "缺 workbook");
  const sheet = await read("xl/worksheets/sheet1.xml");
  assert.match(sheet, /<f>SUM\(B2:B3\)<\/f>/, "合计必须是公式而不是常量");
  assert.match(sheet, /<f>B2-C2<\/f>/, "毛利必须是公式");
  assert.match(sheet, /860000/, "数字应按数字写，不是字符串");
  // 文本走 sharedStrings（exceljs 的标准做法），不一定在 sheet1.xml 里
  const shared = await read("xl/sharedStrings.xml");
  assert.match(shared || sheet, /月份/, "表头文本要真的写进去");
});

export { };

test("pptx：16:9 + 每页都在，封面与要点文字都在", async () => {
  const dir = tmp();
  const file = path.join(dir, "汇报.pptx");
  await writePptxFile(file, {
    title: "季度经营分析",
    slides: [
      { kind: "cover", title: "季度经营分析", subtitle: "2024 第一季度" },
      { kind: "bullets", title: "营收概况", bullets: ["1月 86 万", "2月 92 万"], note: "单位：元" },
      { kind: "stats", title: "关键数字", stats: [{ value: "283 万", label: "季度营收" }] },
      { kind: "table", title: "明细", headers: ["月份", "营收"], rows: [["1月", "86"]] },
    ],
  });
  const { names, read } = await parts(file);
  assert.ok(names.includes("ppt/presentation.xml"), "缺 presentation");
  const slides = names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  assert.equal(slides.length, 4, `应有 4 页，实际 ${slides.length}`);
  const all = (await Promise.all(slides.map((s) => read(s)))).join("\n");
  assert.match(all, /季度经营分析/);
  assert.match(all, /营收概况/);
  assert.match(all, /283 万/, "stats 的值要在页面上");
  assert.match(all, /明细/, "table 页要有标题");

  // 16:9：12192000 × 6858000（EMU）
  const pres = await read("ppt/presentation.xml");
  assert.match(pres, /cx="12192000"/, "应为 16:9 宽屏");
  assert.match(pres, /cy="6858000"/);
});

test("空 sheets 也产出合法工作簿（不留损坏文件）", async () => {
  const dir = tmp();
  const file = path.join(dir, "空表.xlsx");
  await writeXlsxFile(file, { sheets: [] });
  const { names } = await parts(file);
  assert.ok(names.includes("xl/workbook.xml"));
  assert.ok(fs.statSync(file).size > 1000);
});

test("pptx：内页缺 title 直接报错（不许静默产出无标题页）", async () => {
  const dir = tmp();
  await assert.rejects(
    () => writePptxFile(path.join(dir, "bad.pptx"), {
      slides: [
        { kind: "cover", title: "复盘" },
        // 2026-11-27 真机：成员漏了 title，旧写入器静默产出一页只有「条目1/条目2」的幻灯片
        { kind: "bullets", bullets: ["条目1", "条目2"] },
      ],
    }),
    /第 2 页缺 title/,
  );
});

test("pptx：要点为空也报错", async () => {
  const dir = tmp();
  await assert.rejects(
    () => writePptxFile(path.join(dir, "bad2.pptx"), { slides: [{ kind: "bullets", title: "进展", bullets: ["  "] }] }),
    /没有要点/,
  );
});

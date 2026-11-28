/**
 * 办公产物写入器（2026-11-27 换库）。
 *
 * ## 为什么换
 *
 * 原来 Word 是手写 OOXML（src/main/docx.ts，362 行，只支持标题/段落/项目符号/表格），
 * Excel 原生只能写 CSV，PPT 根本没有工具——本次实测里 PPT 是成员自己探到本机装了
 * python-pptx 才做出来的，换台机器就没有。
 *
 * 对照 Anthropic 官方那套（Claude「创建文件」背后的 docx/pptx/xlsx skill，Apache-2.0 开源）：
 *   - 新建 Word → `docx`（npm，dolanmiu）
 *   - 新建 PPT  → `pptxgenjs`（npm）
 *   - 表格      → openpyxl（Python）或等价 Node 库
 *   - 编辑既有文件 → 解包 zip 改 XML 再打包（库不支持"打开现有文件"）
 * 结论很清楚：**用成熟库，不手搓 OOXML**。这里就是那三个库的薄封装。
 *
 * ## 边界
 *
 * 只做"生成新文件"；编辑既有文件另走"解包改 XML"的路子（库不支持）。
 * 纯 Node、无外部可执行文件依赖，符合 Lynn「完全本地 / 断网可用」的硬约束。
 */
import * as path from "node:path";
import * as fs from "node:fs";

// ---------- Word ----------

export type DocxBlock =
  | { type: "heading"; level?: 1 | 2 | 3; text: string }
  | { type: "paragraph"; text: string }
  | { type: "bullet"; text: string }
  | { type: "table"; headers?: string[]; rows: string[][] };

export interface DocxInput {
  title?: string;
  author?: string;
  blocks: DocxBlock[];
  /** 页脚左侧文字 */
  footerText?: string;
  /** 页脚右侧页码 */
  pageNumbers?: boolean;
}

const DOCX_FONT = "Microsoft YaHei";

/**
 * 生成 .docx。
 * 用 `docx` 库而不是手写 XML：图片、编号、页眉页脚、样式继承都由库保证，
 * 我们只负责把 blocks 翻译成库的对象。
 */
export async function writeDocxFile(filePath: string, input: DocxInput): Promise<{ bytes: number }> {
  const {
    AlignmentType,
    Document,
    Footer,
    HeadingLevel,
    Packer,
    PageNumber,
    Paragraph,
    Table,
    TableCell,
    TableRow,
    TextRun,
    WidthType,
  } = await import("docx");

  const HEAD = { 1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2, 3: HeadingLevel.HEADING_3 } as const;

  /** docx 的 children 允许 Paragraph 与 Table 混排（注意用 Array<A|B>，写成 A[]|B[] 会让 push 取交集） */
  const children: Array<InstanceType<typeof Paragraph> | InstanceType<typeof Table>> = [];
  for (const b of input.blocks.slice(0, 800)) {
    if (b.type === "heading") {
      const text = String(b.text ?? "").trim();
      if (!text) continue;
      children.push(
        new Paragraph({
          heading: HEAD[(b.level ?? 1) as 1 | 2 | 3],
          spacing: { before: 240, after: 120 },
          children: [new TextRun({ text, font: DOCX_FONT })],
        }),
      );
    } else if (b.type === "paragraph") {
      const text = String(b.text ?? "");
      if (!text.trim()) continue;
      children.push(
        new Paragraph({
          spacing: { after: 120, line: 360 },
          children: [new TextRun({ text, font: DOCX_FONT })],
        }),
      );
    } else if (b.type === "bullet") {
      const text = String(b.text ?? "").trim();
      if (!text) continue;
      // 真项目符号：不写字面 "•"，交给 numbering/bullet 语义
      children.push(
        new Paragraph({
          bullet: { level: 0 },
          spacing: { after: 60 },
          children: [new TextRun({ text, font: DOCX_FONT })],
        }),
      );
    } else if (b.type === "table") {
      const rows = (b.rows ?? []).slice(0, 200);
      const headers = (b.headers ?? []).map((h) => String(h));
      const width = Math.max(headers.length, ...rows.map((r) => r.length), 1);
      if (!rows.length && !headers.length) continue;
      const mkCell = (text: string, bold = false) =>
        new TableCell({
          width: { size: Math.floor(100 / width), type: WidthType.PERCENTAGE },
          children: [
            new Paragraph({
              children: [new TextRun({ text: String(text ?? ""), bold, font: DOCX_FONT, size: bold ? 22 : 21 })],
            }),
          ],
        });
      const trs: InstanceType<typeof TableRow>[] = [];
      if (headers.length) trs.push(new TableRow({ tableHeader: true, children: headers.map((h) => mkCell(h, true)) }));
      for (const r of rows) {
        const cells = Array.from({ length: width }, (_, i) => mkCell(r[i] ?? ""));
        trs.push(new TableRow({ children: cells }));
      }
      children.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: trs,
        }),
      );
      children.push(new Paragraph({ children: [] }));
    }
  }

  const footer =
    input.footerText || input.pageNumbers
      ? new Footer({
          children: [
            new Paragraph({
              alignment: AlignmentType.CENTER,
              children: [
                new TextRun({ text: input.footerText ? `${input.footerText}  ` : "", font: DOCX_FONT, size: 18 }),
                ...(input.pageNumbers ? [new TextRun({ children: [PageNumber.CURRENT], font: DOCX_FONT, size: 18 })] : []),
              ],
            }),
          ],
        })
      : undefined;

  const doc = new Document({
    creator: input.author || "Lynn",
    title: input.title || undefined,
    styles: {
      default: {
        document: { run: { font: DOCX_FONT, size: 21 } },
      },
    },
    sections: [{ ...(footer ? { footers: { default: footer } } : {}), children }],
  });

  const buf = await Packer.toBuffer(doc);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buf);
  return { bytes: buf.length };
}

// ---------- Excel ----------

export interface SheetInput {
  name?: string;
  headers?: string[];
  /** 行数据；字符串以 "=" 开头视为公式 */
  rows: (string | number | null)[][];
  /** 列宽（字符数），按索引 */
  widths?: number[];
  /** 表头加粗 + 冻结首行（默认开） */
  style?: boolean;
}

export interface XlsxInput {
  sheets: SheetInput[];
}

/** 生成 .xlsx。公式以 "=..." 写入，打开时由 Excel 计算（不预置缓存值）。 */
export async function writeXlsxFile(filePath: string, input: XlsxInput): Promise<{ bytes: number }> {
  const ExcelJS = (await import("exceljs")).default ?? (await import("exceljs"));
  const wb = new ExcelJS.Workbook();
  wb.creator = "Lynn";
  wb.created = new Date();

  const sheets = input.sheets.length ? input.sheets : [{ name: "Sheet1", rows: [] }];
  for (const [i, s] of sheets.entries()) {
    const ws = wb.addWorksheet((s.name || `Sheet${i + 1}`).slice(0, 31));
    const headers = (s.headers ?? []).map((h) => String(h));
    if (headers.length) {
      const hr = ws.addRow(headers);
      hr.eachCell((cell) => {
        cell.font = { bold: true, name: "Microsoft YaHei" };
        cell.alignment = { vertical: "middle" };
      });
      ws.views = [{ state: "frozen", ySplit: 1 }];
    }
    for (const row of s.rows.slice(0, 5000)) {
      const values = row.map((v) => {
        if (typeof v === "string" && v.startsWith("=")) return { formula: v.slice(1) };
        return v === null ? null : v;
      });
      const r = ws.addRow(values);
      r.eachCell((cell) => {
        cell.font = { name: "Microsoft YaHei" };
        if (typeof cell.value === "number") cell.numFmt = "#,##0";
      });
    }
    for (let c = 0; c < Math.max(headers.length, ...s.rows.map((r) => r.length), 1); c += 1) {
      const w = s.widths?.[c];
      ws.getColumn(c + 1).width = typeof w === "number" && w > 0 ? w : 14;
    }
  }

  const buf = await wb.xlsx.writeBuffer();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.from(buf as ArrayBuffer));
  return { bytes: Buffer.from(buf as ArrayBuffer).length };
}

// ---------- PowerPoint ----------

export type PptSlide =
  | { kind: "cover"; title: string; subtitle?: string; meta?: string }
  | { kind: "section"; title: string }
  | { kind: "bullets"; title: string; bullets: string[]; note?: string }
  | { kind: "stats"; title: string; stats: { value: string; label: string }[]; note?: string }
  | { kind: "table"; title: string; headers: string[]; rows: string[][] };

export interface PptxInput {
  title?: string;
  author?: string;
  slides: PptSlide[];
}

/** 深色调色板（pptxgenjs 的坑：hex 不带 #、不写 8 位 alpha） */
const P = {
  ink: "1E2761",
  accent: "CADCFC",
  light: "FFFFFF",
  paper: "F7F8FC",
  body: "2E3440",
  mute: "6B7280",
};

/**
 * 生成 .pptx。
 * 用 pptxgenjs（与 Anthropic 生产 skill 同款），16:9 用 LAYOUT_WIDE（13.33×7.5），
 * 默认布局是 10×5.625，坐标超界不会报错、只是画到画布外——所以显式设置。
 */
export async function writePptxFile(filePath: string, input: PptxInput): Promise<{ bytes: number }> {
  const PptxGenJS = (await import("pptxgenjs")).default ?? (await import("pptxgenjs"));
  /**
   * 先校验再画（2026-11-27 真机）：成员漏了内页 title，写入器**静默**产出一页
   * 只有「条目1/条目2」的幻灯片；风铃靠着新加的 pptx 读取连打回三次才把它逼出来，
   * 白烧三轮。缺标题这种错应当在写入那一刻就报出来，而不是等验收。
   */
  const slidesIn = input.slides.slice(0, 60);
  slidesIn.forEach((s, i) => {
    const page = i + 1;
    const title = String((s as { title?: unknown }).title ?? "").trim();
    if (!title) throw new Error(`第 ${page} 页缺 title（kind=${s.kind}）：每页都要有标题，不能只放要点。`);
    if (s.kind === "bullets" && !(Array.isArray(s.bullets) ? s.bullets.filter((b) => String(b).trim()).length : 0)) {
      throw new Error(`第 ${page} 页「${title}」没有要点：bullets 不能为空。`);
    }
    if (s.kind === "stats" && !(Array.isArray(s.stats) ? s.stats.length : 0)) {
      throw new Error(`第 ${page} 页「${title}」没有数字：stats 不能为空。`);
    }
    if (s.kind === "table" && !(Array.isArray(s.rows) ? s.rows.length : 0)) {
      throw new Error(`第 ${page} 页「${title}」没有数据行：rows 不能为空。`);
    }
  });
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  pptx.title = input.title || "Lynn 演示";
  pptx.author = input.author || "Lynn";

  const slides = slidesIn;
  for (const s of slides) {
    const slide = pptx.addSlide();
    if (s.kind === "cover") {
      slide.background = { color: P.ink };
      slide.addText(s.title, {
        x: 0.8, y: 2.1, w: 11.7, h: 1.4,
        fontSize: 40, bold: true, color: P.light, fontFace: "Microsoft YaHei",
      });
      if (s.subtitle) {
        slide.addText(s.subtitle, {
          x: 0.8, y: 3.5, w: 11.7, h: 0.7,
          fontSize: 18, color: P.accent, fontFace: "Microsoft YaHei",
        });
      }
      if (s.meta) {
        slide.addText(s.meta, {
          x: 0.8, y: 6.5, w: 11.7, h: 0.4,
          fontSize: 12, color: P.accent, fontFace: "Microsoft YaHei",
        });
      }
    } else if (s.kind === "section") {
      slide.background = { color: P.ink };
      slide.addText(s.title, {
        x: 0.8, y: 2.8, w: 11.7, h: 1.2,
        fontSize: 32, bold: true, color: P.light, fontFace: "Microsoft YaHei",
      });
    } else if (s.kind === "bullets") {
      slide.background = { color: P.paper };
      slide.addText(s.title, {
        x: 0.7, y: 0.5, w: 11.9, h: 0.9,
        fontSize: 28, bold: true, color: P.ink, fontFace: "Microsoft YaHei",
      });
      slide.addText(
        s.bullets.slice(0, 8).map((b) => ({ text: String(b), options: { bullet: { characterCode: "2022" }, breakLine: true } })),
        {
          x: 0.9, y: 1.6, w: 11.5, h: 4.6,
          fontSize: 16, color: P.body, fontFace: "Microsoft YaHei",
          lineSpacingMultiple: 1.4, paraSpaceAfter: 10,
        },
      );
      if (s.note) {
        slide.addText(s.note, {
          x: 0.9, y: 6.4, w: 11.5, h: 0.5,
          fontSize: 11, color: P.mute, fontFace: "Microsoft YaHei",
        });
      }
    } else if (s.kind === "stats") {
      slide.background = { color: P.paper };
      slide.addText(s.title, {
        x: 0.7, y: 0.5, w: 11.9, h: 0.9,
        fontSize: 28, bold: true, color: P.ink, fontFace: "Microsoft YaHei",
      });
      const cols = Math.min(4, Math.max(1, s.stats.length));
      const gap = 0.3;
      const w = (11.7 - gap * (cols - 1)) / cols;
      s.stats.slice(0, 4).forEach((st, i) => {
        const x = 0.8 + i * (w + gap);
        slide.addShape("roundRect", { x, y: 2.0, w, h: 2.6, fill: { color: P.light }, line: { color: P.accent, width: 1 }, rectRadius: 0.12 });
        slide.addText(String(st.value), {
          x, y: 2.3, w, h: 1.1, fontSize: 34, bold: true, color: P.ink, align: "center", fontFace: "Microsoft YaHei",
        });
        slide.addText(String(st.label), {
          x: x + 0.1, y: 3.4, w: w - 0.2, h: 0.9, fontSize: 12, color: P.mute, align: "center", fontFace: "Microsoft YaHei",
        });
      });
      if (s.note) {
        slide.addText(s.note, {
          x: 0.9, y: 5.2, w: 11.5, h: 1.4, fontSize: 13, color: P.body, fontFace: "Microsoft YaHei",
        });
      }
    } else if (s.kind === "table") {
      slide.background = { color: P.paper };
      slide.addText(s.title, {
        x: 0.7, y: 0.5, w: 11.9, h: 0.9, fontSize: 28, bold: true, color: P.ink, fontFace: "Microsoft YaHei",
      });
      const head = s.headers.map((h) => ({
        text: String(h),
        options: { bold: true, color: P.light, fill: { color: P.ink }, fontFace: "Microsoft YaHei" },
      }));
      const body = s.rows.slice(0, 12).map((r) =>
        s.headers.map((_, i) => ({ text: String(r[i] ?? ""), options: { color: P.body, fontFace: "Microsoft YaHei" } })),
      );
      slide.addTable([head, ...body], {
        x: 0.8, y: 1.7, w: 11.5,
        fontSize: 12, border: { type: "solid", color: P.accent, pt: 1 },
        autoPage: false,
      });
    }
  }

  const out = await pptx.write({ outputType: "nodebuffer" });
  const buf = Buffer.from(out as Buffer);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buf);
  return { bytes: buf.length };
}

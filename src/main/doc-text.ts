/**
 * 交付物"能不能读"的统一出口（2026-11-28）。
 *
 * ## 为什么要有这个文件
 *
 * 占位检查最初只读**纯文本**：`buf.includes(0)` 一判是二进制就跳过。
 * 于是 Word 里三行「待定」照样被当【完成】收下（真机），而成员回报里一个字没提。
 * 补了 docx/pptx 之后又是"打补丁"式覆盖——下一个格式（xlsx / pdf）再漏一次。
 *
 * 这里把"从文件里取可检文本"收敛成一处：谁要检查内容（占位扫描、将来的质量闸）
 * 都走它，新增格式只改这里；读不出来就**如实标 unsupported**，不装作检查过。
 *
 * 覆盖：
 *   · 纯文本类（md/txt/csv/json/代码…）——直接读
 *   · docx / docm —— docx-read
 *   · pptx —— pptx-read
 *   · xlsx / xlsm —— exceljs（只取单元格文本，够占位检查用）
 *   · pdf —— pdfjs-dist（本机依赖里已有）
 *   · 图片 —— 无 OCR，如实标 unsupported
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { readDocxText } from "./docx-read";
import { readPptxText } from "./pptx-read";

export type TextKind = "text" | "docx" | "pptx" | "xlsx" | "pdf" | "binary";
export interface ExtractedText {
  kind: TextKind;
  /** 抽到的正文（可能为空） */
  text: string;
  /** 这个格式我们能不能检查内容；false 表示"没检查过"，不是"检查通过" */
  supported: boolean;
  /** 为什么不支持（给用户/成员看的一句话） */
  note?: string;
}

const TEXT_EXT = new Set([
  "md", "markdown", "txt", "csv", "tsv", "json", "jsonc", "yaml", "yml", "xml", "html", "htm",
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "rs", "java", "c", "cc", "cpp", "h", "hpp",
  "css", "scss", "sql", "sh", "ps1", "bat", "log", "ini", "toml", "lock",
]);

/** 读 xlsx 的单元格文本（表名 + 每个非空单元格） */
async function readXlsxText(file: string): Promise<string> {
  const ExcelJS = (await import("exceljs")).default ?? (await import("exceljs"));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const out: string[] = [];
  for (const ws of wb.worksheets) {
    out.push(`# ${ws.name}`);
    let rows = 0;
    ws.eachRow((row) => {
      if (rows > 500) return;
      rows += 1;
      const cells = (row.values as unknown[]).slice(1).map((v) => {
        if (v === null || v === undefined) return "";
        if (typeof v === "object") {
          const any = v as { formula?: string; result?: unknown; richText?: { text: string }[]; text?: string };
          if (Array.isArray(any.richText)) return any.richText.map((r) => r.text).join("");
          if (any.result !== undefined) return String(any.result);
          if (typeof any.text === "string") return any.text;
          return "";
        }
        return String(v);
      });
      const line = cells.join("\t").trim();
      if (line) out.push(line);
    });
  }
  return out.join("\n");
}

/** 读 pdf 的文本层（扫描版 PDF 没有文本层，抽出来是空 → 由调用方按"没检查过"处理） */
async function readPdfText(file: string): Promise<string> {
  const mod = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as {
    getDocument: (src: { data: Uint8Array; useSystemFonts?: boolean; isEvalSupported?: boolean }) => {
      promise: Promise<{
        numPages: number;
        getPage: (n: number) => Promise<{ getTextContent: () => Promise<{ items: { str?: string }[] }> }>;
      }>;
    };
  };
  const data = new Uint8Array(fs.readFileSync(file));
  const doc = await mod.getDocument({ data, useSystemFonts: false, isEvalSupported: false }).promise;
  const pages = Math.min(doc.numPages, 40);
  const out: string[] = [];
  for (let i = 1; i <= pages; i += 1) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    out.push(content.items.map((it) => it.str ?? "").join(" "));
  }
  return out.join("\n");
}

/** 统一入口：给一个文件，尽量取出可检文本 */
export async function extractText(file: string): Promise<ExtractedText> {
  const ext = path.extname(file).slice(1).toLowerCase();
  try {
    if (TEXT_EXT.has(ext)) {
      const buf = fs.readFileSync(file);
      if (buf.includes(0)) return { kind: "binary", text: "", supported: false, note: "二进制内容，读不出文本" };
      return { kind: "text", text: buf.toString("utf-8"), supported: true };
    }
    if (ext === "docx" || ext === "docm") return { kind: "docx", text: readDocxText(fs.readFileSync(file)), supported: true };
    if (ext === "pptx") return { kind: "pptx", text: readPptxText(fs.readFileSync(file)).text, supported: true };
    if (ext === "xlsx" || ext === "xlsm") return { kind: "xlsx", text: await readXlsxText(file), supported: true };
    if (ext === "pdf") {
      const text = await readPdfText(file);
      return text.trim()
        ? { kind: "pdf", text, supported: true }
        : { kind: "pdf", text: "", supported: false, note: "PDF 没有文本层（扫描件），看不出里面写了什么" };
    }
    return { kind: "binary", text: "", supported: false, note: `这个格式（.${ext || "无扩展名"}）读不出文本` };
  } catch (err) {
    return {
      kind: "binary",
      text: "",
      supported: false,
      note: `读取失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

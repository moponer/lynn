/**
 * PPTX 文本读取（2026-11-27）。
 *
 * 为什么需要它：这一轮办公实测里 PPT 做出来了，但**风铃读不了里面的字**——
 * 成员把封面标题写成了工作区名「office-test5」（简报要求「周报」），
 * 验收照样通过，因为没人看得见幻灯片上的文字。能做不能验 = 没有验收。
 *
 * 为什么是**同步**：`read_artifact` 在核心里是同步工具（不能 await）。
 * 所以这里直接按 ZIP 结构解包——中央目录 + inflateRawSync，纯 Node 内置，不引第三方。
 * 只取 `<a:t>` 文本，不做渲染：验收要的是"字对不对"，不是像素。
 */
import * as zlib from "node:zlib";

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
}

/** 读中央目录（EOCD 在文件尾，签名 0x06054b50） */
function listEntries(buf: Buffer): ZipEntry[] {
  const EOCD = 0x06054b50;
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66_000; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out: ZipEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compressedSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOffset = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString("utf8");
    out.push({ name, method, compressedSize, localOffset });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function readEntry(buf: Buffer, entry: ZipEntry): string {
  const lo = entry.localOffset;
  if (buf.readUInt32LE(lo) !== 0x04034b50) return "";
  const nameLen = buf.readUInt16LE(lo + 26);
  const extraLen = buf.readUInt16LE(lo + 28);
  const start = lo + 30 + nameLen + extraLen;
  const raw = buf.slice(start, start + entry.compressedSize);
  try {
    const data = entry.method === 0 ? raw : zlib.inflateRawSync(raw);
    return data.toString("utf8");
  } catch {
    return "";
  }
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** 一页里按段落抽文字 */
function textFromSlideXml(xml: string): string {
  const paras = xml.match(/<a:p[\s>][\s\S]*?<\/a:p>|<a:p\/>/g) ?? [];
  const lines: string[] = [];
  for (const p of paras) {
    const runs = p.match(/<a:t[^>]*>[\s\S]*?<\/a:t>/g) ?? [];
    const line = runs.map((r) => decodeXml(/<a:t[^>]*>([\s\S]*?)<\/a:t>/.exec(r)?.[1] ?? "")).join("").trim();
    if (line) lines.push(line);
  }
  return lines.join("\n");
}

export interface PptxText {
  slides: string[];
  text: string;
}

export function readPptxText(buf: Buffer): PptxText {
  const entries = listEntries(buf)
    .filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.name))
    .sort((a, b) => {
      const n = (s: string) => Number(/slide(\d+)\.xml$/.exec(s)?.[1] ?? 0);
      return n(a.name) - n(b.name);
    });
  const slides = entries.map((e) => textFromSlideXml(readEntry(buf, e)));
  return { slides, text: slides.filter(Boolean).join("\n\n") };
}

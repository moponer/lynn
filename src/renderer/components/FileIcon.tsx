/**
 * 文件类型图标：**lucide** 字形 + 文件类型底色的圆角方块。
 *
 * 2026-11-19 重做：原来是一套自己手抄的 16×16 白字形，笔画与 lucide
 * 对不上（线条粗细、端点、圆角半径全不一致），列表里混排一眼就看出是两套。
 * 现在字形全部取 lucide，与全站图标同一个光学标准。
 *
 * 两条保留的纪律：
 *  1) 颜色按类型固定、不随主题变 —— 它承载"这是什么文件"的分类信息；
 *  2) 底色仍是实心色块（资源管理器的做法），但色值收敛到 8 个可辨的色相。
 */
import {
  FileText, FileSpreadsheet, Presentation, FileType2, Image as ImageIcon,
  Music, Video, Archive, FileCode2, File as FileGeneric,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

export type FileKind = "doc" | "sheet" | "slide" | "pdf" | "image" | "audio" | "video" | "archive" | "code" | "text" | "file";

const KIND_EXT: { kind: FileKind; exts: string[] }[] = [
  { kind: "sheet", exts: ["xlsx", "xlsm", "xls", "csv", "tsv", "ods", "numbers"] },
  { kind: "slide", exts: ["pptx", "pptm", "ppt", "odp", "key"] },
  { kind: "doc", exts: ["docx", "docm", "doc", "odt", "rtf", "pages", "wps"] },
  { kind: "pdf", exts: ["pdf"] },
  { kind: "image", exts: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif", "ico", "tif", "tiff", "heic"] },
  { kind: "audio", exts: ["mp3", "wav", "ogg", "oga", "m4a", "aac", "flac", "opus", "weba", "wma", "aiff", "mid"] },
  { kind: "video", exts: ["mp4", "m4v", "webm", "ogv", "mov", "mkv", "avi", "wmv"] },
  { kind: "archive", exts: ["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "tgz"] },
  {
    kind: "code",
    exts: [
      "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rs", "go", "java", "kt", "c", "h", "cpp", "cs",
      "json", "jsonc", "yaml", "yml", "toml", "ini", "xml", "html", "htm", "css", "scss", "less",
      "sh", "ps1", "bat", "sql", "rb", "php", "lua",
    ],
  },
  { kind: "text", exts: ["txt", "md", "markdown", "mdx", "log", "cfg", "conf", "env", "gitignore"] },
];

/**
 * 类型底色。收敛到 8 个色相（原来 11 个，其中 4 个灰蓝几乎分不出来）。
 * 饱和度比之前低一档：彩色块在 Notion 的浅色界面里要"能认"但不能"刺眼"。
 */
const COLOR: Record<FileKind, string> = {
  doc: "#4A7FD4",
  sheet: "#3E9B6A",
  slide: "#D97A35",
  pdf: "#D05555",
  image: "#3E9AA0",
  audio: "#B85C9E",
  video: "#7C6BD6",
  archive: "#A07A46",
  code: "#6B7C8C",
  text: "#8A9099",
  file: "#9AA0A8",
};

/** 字形全部来自 lucide（24 网格），与全站图标同一套 */
const GLYPH: Record<FileKind, LucideIcon> = {
  doc: FileText,
  sheet: FileSpreadsheet,
  slide: Presentation,
  pdf: FileType2,
  image: ImageIcon,
  audio: Music,
  video: Video,
  archive: Archive,
  code: FileCode2,
  text: FileText,
  file: FileGeneric,
};

function baseNameOf(name: string): string {
  return String(name ?? "").split(/[\\/]/).filter(Boolean).pop() ?? "";
}

/** 按文件名/路径判大类（取最后一个点后的扩展名；无扩展名算 file） */
export function fileKindOf(name: string): FileKind {
  const base = baseNameOf(name);
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "file";
  const ext = base.slice(dot + 1).toLowerCase();
  for (const g of KIND_EXT) if (g.exts.includes(ext)) return g.kind;
  return "file";
}

/**
 * 文件图标：实心色块 + 白色 lucide 字形。
 * size 走 sm(22) / lg(34) 两档，与 Token 的 --ic-lg 同量级。
 */
export function FileIcon({ name, size }: { name: string; size?: "sm" | "lg" }) {
  const kind = fileKindOf(name);
  const Glyph = GLYPH[kind];
  const box = size === "lg" ? 34 : 22;
  const glyph = Math.round(box * 0.58);
  return (
    <span
      className={`fic${size ? ` ${size}` : ""}`}
      data-kind={kind}
      aria-hidden="true"
      style={{
        width: box, height: box, borderRadius: Math.round(box * 0.26),
        background: COLOR[kind], color: "#fff",
        display: "inline-grid", placeItems: "center", flex: "none",
      }}
    >
      <Glyph size={glyph} strokeWidth={2.1} />
    </span>
  );
}

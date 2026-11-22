import * as fs from "node:fs";
import * as path from "node:path";
import { resolvePluginFile } from "./ui-plugins";

/**
 * 插件详情抽屉的「文件」页（2026-11-20）。
 *
 * 用户要看的是"这个插件到底是什么东西"——结构、代码、说明。所以这里只做两件事：
 * 列目录、读一个文本文件。**不执行、不求值、不给写入口**。
 *
 * 纪律：
 *  - 只看插件目录内部：路径统一走 resolvePluginFile（挡住 `../` 与符号链接）；
 *  - `state/` 是插件的私有运行态（可能有日志/凭据碎片），不进详情页；
 *  - 二进制不预览，超大文件截断并如实标注，不假装完整。
 */

/** 不展示的目录：插件私有状态与依赖，看了也没意义 */
const SKIP_DIRS = new Set(["state", "node_modules", ".git", ".versions", "__pycache__"]);
const MAX_FILES = 300;
const MAX_DEPTH = 6;
const MAX_READ_BYTES = 256 * 1024;

export interface PluginFileEntry {
  /** 相对插件目录的 posix 风格路径（界面直接显示） */
  path: string;
  bytes: number;
}

export function listPluginFiles(rootDir: string): { files: PluginFileEntry[]; truncated: boolean } {
  const files: PluginFileEntry[] = [];
  let truncated = false;

  const walk = (dir: string, rel: string, depth: number): void => {
    if (truncated || depth > MAX_DEPTH) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (files.length >= MAX_FILES) {
        truncated = true;
        return;
      }
      // 隐藏文件/目录一律不列：.git、.versions、编辑器临时文件
      if (e.name.startsWith(".")) continue;
      const child = path.join(dir, e.name);
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        walk(child, childRel, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      try {
        files.push({ path: childRel, bytes: fs.statSync(child).size });
      } catch {
        // 读不到就跳过：一个坏文件不该让整份清单一无所获
      }
    }
  };

  walk(rootDir, "", 0);
  return { files, truncated };
}

export function readPluginFile(
  rootDir: string,
  relative: string,
): { ok: true; text: string; bytes: number; truncated: boolean } | { ok: false; error: string } {
  const file = resolvePluginFile(rootDir, relative);
  if (!file) return { ok: false, error: "文件不存在，或不在插件目录里" };
  let buf: Buffer;
  try {
    buf = fs.readFileSync(file);
  } catch (err) {
    return { ok: false, error: `读不了这个文件：${err instanceof Error ? err.message : String(err)}` };
  }
  // 前 8KB 里有 NUL 就当二进制：提示里说清楚"不预览"，而不是吐一堆乱码
  if (buf.subarray(0, 8000).includes(0)) return { ok: false, error: "这是二进制文件（图片/压缩包等），不在这里预览" };
  const truncated = buf.length > MAX_READ_BYTES;
  const text = (truncated ? buf.subarray(0, MAX_READ_BYTES) : buf).toString("utf-8");
  return { ok: true, text, bytes: buf.length, truncated };
}

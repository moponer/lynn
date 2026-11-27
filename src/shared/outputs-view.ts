/**
 * 交付箱的视图逻辑（2026-11-27 用户：任务多了列表一堆内容，无法区分、没有归档清理）。
 *
 * ## 之前的问题
 *
 * 交付箱是**一条扁平列表**：来一件加一张卡，越用越长。用户看到的是几十张几乎一样的卡，
 * 分不出"这是哪个项目的""多久以前的""文档还是表格"，也**没法批量清理**——
 * 只能一份份右键删。任务一多，这个页面就废了。
 *
 * ## 现在的口径
 *
 * 视图层三种分组 + 类型筛选 + 搜索 + 过期折起，全部是**纯函数**（可单测）：
 *  - 分组：按项目 / 按时间 / 按类型（默认按项目——用户记的是"那个项目的报告"）
 *  - 筛选：类型 chip（文档/表格/演示/代码/图片/其他）+ 关键词（文件名 / 任务名）
 *  - 过期：超过 staleDays（默认 30 天）的自动折进「较早」组，默认收起（**不删文件**）
 *
 * 物理文件一律不动：这里是"看得见 / 找得到 / 能清理"，不是"自动删用户的东西"。
 */

export type OutputKind = "doc" | "sheet" | "slide" | "code" | "image" | "other";

export type GroupBy = "project" | "time" | "kind";

/** 文件名 → 类型（按扩展名，认不出的归 other） */
export function kindOf(name: string): OutputKind {
  const ext = (/\.([a-z0-9]+)$/i.exec(String(name ?? ""))?.[1] ?? "").toLowerCase();
  if (["md", "txt", "docx", "doc", "pdf", "rtf", "log"].includes(ext)) return "doc";
  if (["xlsx", "xls", "csv", "tsv"].includes(ext)) return "sheet";
  if (["pptx", "ppt", "key"].includes(ext)) return "slide";
  if (["ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "rs", "java", "c", "cpp", "h", "json", "yaml", "yml", "sh", "ps1"].includes(ext))
    return "code";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "pdf图"].includes(ext)) return "image";
  return "other";
}

export interface OutputViewItem {
  /** 去重键（绝对路径） */
  abs: string;
  /** 文件名（展示用） */
  name: string;
  ref: string;
  bytes?: number;
  /** ISO 时刻：最近一次更新 */
  at?: string;
  jobId: string;
  jobTitle: string;
  project?: string;
  /** 被几张单更新过 */
  jobs: number;
  kind: OutputKind;
}

export interface OutputSource {
  abs: string;
  path: string;
  ref: string;
  bytes?: number;
  updatedAt?: string;
  jobs: number;
  job: { id: string; title: string; projectName?: string; workspaceRoot?: string };
}

/** DeskOutput → 视图条目（加 name / kind / project） */
export function toViewItems(outs: readonly OutputSource[]): OutputViewItem[] {
  return outs.map((o) => {
    const name = o.abs.split(/[\\/]/).filter(Boolean).pop() ?? o.path ?? o.abs;
    return {
      abs: o.abs,
      name,
      ref: o.ref,
      bytes: o.bytes,
      at: o.updatedAt,
      jobId: o.job?.id ?? "",
      jobTitle: o.job?.title ?? "",
      project: o.job?.projectName || undefined,
      jobs: o.jobs,
      kind: kindOf(name),
    };
  });
}

/** 关键词 + 类型筛选。q 同时匹配文件名、任务名、项目名 */
export function filterOutputs(
  items: readonly OutputViewItem[],
  input: { q?: string; kinds?: readonly OutputKind[] },
): OutputViewItem[] {
  const q = String(input.q ?? "").trim().toLowerCase();
  const kinds = input.kinds ?? [];
  return items.filter((it) => {
    if (kinds.length && !kinds.includes(it.kind)) return false;
    if (!q) return true;
    return (
      it.name.toLowerCase().includes(q) ||
      it.jobTitle.toLowerCase().includes(q) ||
      String(it.project ?? "").toLowerCase().includes(q)
    );
  });
}

const DAY = 86_400_000;

/** 时间分组：今天 / 昨天 / 本周 / 更早 */
function timeBucket(at: string | undefined, now: number): "today" | "yesterday" | "week" | "older" {
  const t = at ? Date.parse(at) : Number.NaN;
  if (!Number.isFinite(t)) return "older";
  const startOfToday = new Date(now).setHours(0, 0, 0, 0);
  if (t >= startOfToday) return "today";
  if (t >= startOfToday - DAY) return "yesterday";
  if (t >= startOfToday - 6 * DAY) return "week";
  return "older";
}

export interface OutputGroup {
  key: string;
  /** 展示标题（项目名 / 今天 / 文档…） */
  label: string;
  items: OutputViewItem[];
  bytes: number;
  /** 全部条目都超过 staleDays → 默认折起（不删） */
  stale: boolean;
}

/**
 * 分组。`staleDays` 只看时间：一组里全是旧文件才标 stale（混着新的不要折）。
 */
export function groupOutputs(
  items: readonly OutputViewItem[],
  input: { by: GroupBy; now?: number; staleDays?: number },
): OutputGroup[] {
  const now = input.now ?? Date.now();
  const staleMs = Math.max(1, input.staleDays ?? 30) * DAY;
  const buckets = new Map<string, { label: string; items: OutputViewItem[] }>();
  const order: string[] = [];
  const push = (key: string, label: string, it: OutputViewItem) => {
    const hit = buckets.get(key);
    if (hit) hit.items.push(it);
    else {
      buckets.set(key, { label, items: [it] });
      order.push(key);
    }
  };

  for (const it of items) {
    if (input.by === "project") {
      const label = it.project || "未归项目";
      push(`p:${label}`, label, it);
    } else if (input.by === "kind") {
      const label = KIND_LABEL[it.kind];
      push(`k:${it.kind}`, label, it);
    } else {
      const b = timeBucket(it.at, now);
      push(`t:${b}`, TIME_LABEL[b], it);
    }
  }

  const groups: OutputGroup[] = order.map((key) => {
    const g = buckets.get(key)!;
    // 组内按时间倒序（最近的在上），没有时间的排后面
    g.items.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
    const bytes = g.items.reduce((n, it) => n + (it.bytes ?? 0), 0);
    const allOld = g.items.every((it) => {
      const t = it.at ? Date.parse(it.at) : Number.NaN;
      return Number.isFinite(t) && now - t > staleMs;
    });
    return { key, label: g.label, items: g.items, bytes, stale: allOld };
  });

  // 时间分组按固定顺序；项目/类型按条目数降序（用得多的在上）
  if (input.by === "time") {
    const rank = { "t:today": 0, "t:yesterday": 1, "t:week": 2, "t:older": 3 } as Record<string, number>;
    groups.sort((a, b) => (rank[a.key] ?? 9) - (rank[b.key] ?? 9));
  } else {
    groups.sort((a, b) => b.items.length - a.items.length || a.label.localeCompare(b.label));
  }
  return groups;
}

const KIND_LABEL: Record<OutputKind, string> = {
  doc: "文档",
  sheet: "表格",
  slide: "演示",
  code: "代码",
  image: "图片",
  other: "其他",
};

const TIME_LABEL = { today: "今天", yesterday: "昨天", week: "本周", older: "更早" } as const;

export function kindLabel(k: OutputKind): string {
  return KIND_LABEL[k];
}

/** 批量操作的合计（"已选 8 件 · 12.3MB"） */
export function sumBytes(items: readonly OutputViewItem[]): number {
  return items.reduce((n, it) => n + (it.bytes ?? 0), 0);
}

/**
 * 相对时间（窄栏里比 `11-27 18:07` 好读）：今天 18:07 / 昨天 / 11-26。
 * 左栏只有两百多像素，绝对时间会把文件名挤到只剩三个点。
 */
export function fmtWhen(iso: string | undefined, now: number = Date.now()): string {
  const at = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(at)) return "";
  const d = new Date(at);
  const startOfToday = new Date(now).setHours(0, 0, 0, 0);
  const hhmm = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  if (at >= startOfToday) return "今天 " + hhmm;
  if (at >= startOfToday - 86_400_000) return "昨天";
  return d.getMonth() + 1 + "-" + d.getDate();
}

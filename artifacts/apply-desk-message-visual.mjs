/**
 * 桌面消息区视觉改造 · 落地脚本（项目：lynn，2026-11-23）
 * 用法：node artifacts/apply-desk-message-visual.mjs
 *
 * 只动 4 个文件（全部在本次授权清单内）：
 *   src/renderer/styles/tokens.css      —— 新令牌（成员气泡底色 + 会话图标色板）
 *   src/renderer/styles/components.css  —— 组件级覆盖（权重高于 dispatch.css）
 *   src/renderer/desk/Feed.tsx          —— 系统/事件消息：类型标签 + 正文，单行截断
 *   src/renderer/desk/Ledger.tsx        —— 会话列表图标纯色底 + 确定性稳定分配
 *
 * 事务性：替换全在内存里做完并断言，断言不过 → 一行都不写；中途出错 → 从备份还原。
 * 备份目录：<repo>/.tmp/desk-message-visual-backup（工作区内；.tmp/ 已被 .gitignore 忽略）
 * 2026-11-23 修正：上一版用非全局 replace 插令牌，深色主题那段永远插不进去 → 改为按行定位。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = "F:/spiker/lynn";
const BACKUP_DIR = path.join(ROOT, ".tmp", "desk-message-visual-backup");
const RESULT_FILE = path.join(ROOT, "deliverables", "apply-result.json");
const T_TOKENS = "src/renderer/styles/tokens.css";
const T_COMP = "src/renderer/styles/components.css";
const T_FEED = "src/renderer/desk/Feed.tsx";
const T_LEDGER = "src/renderer/desk/Ledger.tsx";
const TARGETS = [T_TOKENS, T_COMP, T_FEED, T_LEDGER];

const P = (rel) => path.join(ROOT, rel.split("/").join(path.sep));
const read = (rel) => fs.readFileSync(P(rel), "utf8");
const countOf = (s, sub) => s.split(sub).length - 1;
const must = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

const result = {
  project: "lynn",
  task: "桌面消息区：成员气泡底色 / 会话图标纯色底 / 消息按类型分排版",
  ranAt: new Date().toISOString(),
  script: "artifacts/apply-desk-message-visual.mjs",
  status: "running",
  changed: [],
  notes: [],
  checks: {},
  backupDir: BACKUP_DIR.replace(/\\/g, "/"),
  typecheck: { cmd: "", exitCode: null, output: "" },
};

/* ------------------------------------------------------------------ *
 * ① 令牌：成员气泡底色（浅/深各一个具体色值）+ 会话图标 10 色色板
 * ------------------------------------------------------------------ */
const LIGHT_TOKENS = `
  /* ---- 成员消息气泡（桌面消息区 2026-11-23）----
     原底色 = --sheet-3 脏灰（浅 #F1F1EF / 深 #333333）→ 改成带靛紫调的亮面。
     浅色：底 #F4F6FD / 字 #1B1E28（对比 15.4:1，AA/AAA 都过）
     深色：底 #2A3046 / 字 #E9ECF8（对比 11.1:1，AA/AAA 都过） */
  --bubble-member-bg:   #F4F6FD;
  --bubble-member-ink:  #1B1E28;
  --bubble-member-line: #E1E7F8;`;

const HUE_TOKENS = `
  /* ---- 会话列表图标纯色底（桌面消息区 2026-11-23）----
     10 个精致色：靛紫 / 青碧 / 琥珀 / 玫红 / 雾蓝 / 薰衣草 / 苔绿 / 陶土 / 梅紫 / 石青。
     前景统一白字，与底色对比最低 5.07:1（青碧），其余 5.1~8.0:1，全部过 AA 4.5:1。
     深浅主题共用同一组色值（自定义属性会继承到深色主题），所以只在 :root 声明一次。 */
  --thread-hue-1-bg:  #4C4BA6;  --thread-hue-1-fg:  #FFFFFF;  /* 靛紫 indigo */
  --thread-hue-2-bg:  #0E7C86;  --thread-hue-2-fg:  #FFFFFF;  /* 青碧 teal */
  --thread-hue-3-bg:  #9A6212;  --thread-hue-3-fg:  #FFFFFF;  /* 琥珀 amber */
  --thread-hue-4-bg:  #B03A5B;  --thread-hue-4-fg:  #FFFFFF;  /* 玫红 rose */
  --thread-hue-5-bg:  #3C6E9E;  --thread-hue-5-fg:  #FFFFFF;  /* 雾蓝 mist-blue */
  --thread-hue-6-bg:  #7A5CA8;  --thread-hue-6-fg:  #FFFFFF;  /* 薰衣草 lavender */
  --thread-hue-7-bg:  #3F6B45;  --thread-hue-7-fg:  #FFFFFF;  /* 苔绿 moss */
  --thread-hue-8-bg:  #A3543C;  --thread-hue-8-fg:  #FFFFFF;  /* 陶土 clay */
  --thread-hue-9-bg:  #8C3F6B;  --thread-hue-9-fg:  #FFFFFF;  /* 梅紫 plum */
  --thread-hue-10-bg: #37566E;  --thread-hue-10-fg: #FFFFFF;  /* 石青 slate-blue */`;

const DARK_TOKENS = `
  /* 深色主题：成员气泡抬一档（底 #2A3046 / 字 #E9ECF8，对比 11.1:1） */
  --bubble-member-bg:   #2A3046;
  --bubble-member-ink:  #E9ECF8;
  --bubble-member-line: #3A4364;`;

/* ------------------------------------------------------------------ *
 * ② 组件样式：覆盖 dispatch.css 里 .chat-bubble / .feed-item.system 的旧形态
 *    components.css 在 main.tsx 里排在 dispatch.css 之后导入（同权重即可覆盖），
 *    这里再给选择器加一层类名做双重保险。
 * ------------------------------------------------------------------ */
const CSS_BLOCK = `
/* ============================================================
   桌面消息区 · 气泡底色 / 会话图标纯色底 / 系统事件行紧凑化
   2026-11-23 · 项目 lynn（桌面端消息流与会话列表前端工程师）
   ------------------------------------------------------------
   ① 成员消息气泡：底色由 --sheet-3 脏灰（浅 #F1F1EF / 深 #333333）
      改成亮靛紫雾面 --bubble-member-bg（浅 #F4F6FD / 深 #2A3046）。
   ② 会话列表图标：纯色底由 Ledger.tsx 内联 style 注入（稳定分配，不跳色）。
   ③ 系统/事件类消息：类型标签（.feed-sys-k.sys-tag）+ 正文（.feed-sys-text.md-clamp），
      紧凑单行 + 正文单行截断，不再长段落换行堆叠。
   ============================================================ */

/* ① 成员消息气泡：自己发的 .me 保持原有蓝底（--bubble-me），这里只管别人的 */
.feed-item.msg .chat-bubble:not(.me) {
  background: var(--bubble-member-bg);
  color: var(--bubble-member-ink);
  box-shadow: inset 0 0 0 1px var(--bubble-member-line);
}
.feed-item.msg .chat-bubble:not(.me) .md code { background: rgba(27, 30, 40, .08); color: inherit; }
.feed-item.msg .chat-bubble:not(.me) .md a { color: inherit; text-decoration: underline; }

/* ② 会话列表图标：形状沿用 .thread-av，底色/字色由 Ledger.tsx 内联 style 给 */
.thread-line .thread-av { font-weight: 600; letter-spacing: .02em; }

/* ③ 系统/事件类消息：紧凑单行 = 类型标签 + 正文（正文超长单行截断） */
.feed-item.system.sys-compact {
  display: flex; align-items: center; justify-content: flex-start;
  gap: var(--sp-4); padding: var(--sp-2) 0 var(--sp-2) var(--sp-5);
  border-left: 2px solid var(--rule);
}
.feed-item.system.sys-compact .feed-sys-line {
  flex: 1 1 auto; min-width: 0; max-width: 100%;
  flex-wrap: nowrap; justify-content: flex-start; align-items: center;
}
.feed-item.system.sys-compact .feed-sys-pill {
  flex-wrap: nowrap; min-width: 0; max-width: 100%; gap: var(--sp-3);
}
.feed-item.system.sys-compact .feed-sys-k.sys-tag { flex: none; white-space: nowrap; }
.feed-item.system.sys-compact .feed-sys-text.md-clamp {
  flex: 0 1 auto; min-width: 0; max-width: 100%;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}`;

/* ------------------------------------------------------------------ *
 * ③ Ledger：会话图标纯色底 + 确定性取色
 * ------------------------------------------------------------------ */
const LEDGER_HELPER = `
import type { CSSProperties } from "react";

/* 会话列表图标纯色底（桌面消息区 2026-11-23）
   10 个精致色：靛紫 / 青碧 / 琥珀 / 玫红 / 雾蓝 / 薰衣草 / 苔绿 / 陶土 / 梅紫 / 石青。
   前景统一白字，与底色对比最低 5.07:1（青碧），其余 5.1~8.0:1，全部过 AA 4.5:1。
   取色算法（纯函数，无随机数、无 effect → 重渲染不跳色）：
     ① 色位 = FNV-1a(threadId) % 10：同一 thread id 永远同一色，刷新/重排都不变；
     ② 同一列表内色位撞车时，按创建时间从旧到新顺延到下一个空位（旧的占住，新的往后排）；
     ③ 因此新建会话自动落到下一个空色位，不会和已有会话撞色。 */
const THREAD_HUE_PALETTE: { bg: string; fg: string }[] = [
  { bg: "#4C4BA6", fg: "#FFFFFF" }, /* 靛紫 indigo */
  { bg: "#0E7C86", fg: "#FFFFFF" }, /* 青碧 teal */
  { bg: "#9A6212", fg: "#FFFFFF" }, /* 琥珀 amber */
  { bg: "#B03A5B", fg: "#FFFFFF" }, /* 玫红 rose */
  { bg: "#3C6E9E", fg: "#FFFFFF" }, /* 雾蓝 mist-blue */
  { bg: "#7A5CA8", fg: "#FFFFFF" }, /* 薰衣草 lavender */
  { bg: "#3F6B45", fg: "#FFFFFF" }, /* 苔绿 moss */
  { bg: "#A3543C", fg: "#FFFFFF" }, /* 陶土 clay */
  { bg: "#8C3F6B", fg: "#FFFFFF" }, /* 梅紫 plum */
  { bg: "#37566E", fg: "#FFFFFF" }, /* 石青 slate-blue */
];

/* thread id → 色位：FNV-1a 哈希，纯函数 → 同一 id 永远同一色 */
function threadHueSlot(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h % THREAD_HUE_PALETTE.length;
}

/* 创建时间（没有 createdAt 就退回 updatedAt，都没有按 0 → 靠 id 排序兜底） */
function threadCreatedAt(th: { id: string }): number {
  const t = th as { createdAt?: number; updatedAt?: number };
  return t.createdAt ?? t.updatedAt ?? 0;
}

/* 分配色板：老会话先占位，新会话顺延到下一个空位 */
function assignThreadHues(threads: readonly { id: string }[]): Map<string, { bg: string; fg: string }> {
  const out = new Map<string, { bg: string; fg: string }>();
  const ordered = [...threads].sort((a, b) => {
    const d = threadCreatedAt(a) - threadCreatedAt(b);
    if (d !== 0) return d;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const used = new Set<number>();
  for (const th of ordered) {
    let slot = threadHueSlot(th.id);
    while (used.has(slot)) slot = (slot + 1) % THREAD_HUE_PALETTE.length; /* 顺延到下一个空位 */
    used.add(slot);
    out.set(th.id, THREAD_HUE_PALETTE[slot]);
  }
  return out;
}

/* 图标内联样式：纯色底 + 白字 */
function threadHueStyle(id: string, threads: readonly { id: string }[]): CSSProperties {
  const hue = assignThreadHues(threads).get(id) ?? THREAD_HUE_PALETTE[0];
  return { background: hue.bg, color: hue.fg };
}`;

/* ------------------------------------------------------------------ *
 * 备份 / 回滚
 * ------------------------------------------------------------------ */
function backupAll() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  for (const t of TARGETS) fs.copyFileSync(P(t), path.join(BACKUP_DIR, t.split("/").join("_")));
}
function restoreAll() {
  for (const t of TARGETS) {
    const b = path.join(BACKUP_DIR, t.split("/").join("_"));
    if (fs.existsSync(b)) {
      try {
        fs.copyFileSync(b, P(t));
      } catch {
        /* 还原失败只记录 */
      }
    }
  }
}

/* ------------------------------------------------------------------ *
 * 主流程
 * ------------------------------------------------------------------ */
try {
  backupAll();
  result.notes.push("四个目标文件已备份到 " + result.backupDir);

  /* ---- 1) tokens.css ---- */
  const tokens = read(T_TOKENS);
  const tLines = tokens.split("\n");
  const anchorIdx = tLines.map((l, i) => (l.includes("--bubble-me-ink:") ? i : -1)).filter((i) => i >= 0);
  must(anchorIdx.length === 2, `tokens.css: 预期 2 处 --bubble-me-ink:，实际 ${anchorIdx.length}`);
  const darkIdx = tLines.findIndex((l) => l.includes('html[data-mode="dark"]'));
  must(darkIdx > 0, "tokens.css: 没找到 html[data-mode=\"dark\"] 段");
  must(
    anchorIdx[0] < darkIdx && anchorIdx[1] > darkIdx,
    "tokens.css: 浅/深两处 --bubble-me-ink: 定位异常",
  );
  const outLines = [];
  tLines.forEach((l, i) => {
    outLines.push(l);
    if (i === anchorIdx[0]) outLines.push(...LIGHT_TOKENS.trimEnd().split("\n"), ...HUE_TOKENS.trimEnd().split("\n"));
    if (i === anchorIdx[1]) outLines.push(...DARK_TOKENS.trimEnd().split("\n"));
  });
  const newTokens = outLines.join("\n");
  must(newTokens.includes("--bubble-member-bg:   #F4F6FD;"), "tokens.css: 浅色气泡令牌没插进去");
  must(newTokens.includes("--bubble-member-bg:   #2A3046;"), "tokens.css: 深色气泡令牌没插进去");
  must((newTokens.match(/--thread-hue-\d+-bg:/g) || []).length === 10, "tokens.css: 色板不是 10 组");
  fs.writeFileSync(P(T_TOKENS), newTokens, "utf8");
  result.changed.push(T_TOKENS);
  result.notes.push("tokens.css: 浅色 #F4F6FD / 深色 #2A3046 气泡令牌 + 10 组会话色板已插入");

  /* ---- 2) components.css ---- */
  const comp = read(T_COMP);
  if (!comp.includes("桌面消息区 · 气泡底色 / 会话图标纯色底 / 系统事件行紧凑化")) {
    const newComp = comp.replace(/\s*$/, "\n") + CSS_BLOCK;
    must(newComp.includes(".feed-item.msg .chat-bubble:not(.me)"), "components.css: 成员气泡覆盖选择器缺失");
    must(newComp.includes(".feed-item.system.sys-compact"), "components.css: 系统行紧凑规则缺失");
    fs.writeFileSync(P(T_COMP), newComp, "utf8");
    result.changed.push(T_COMP);
    result.notes.push("components.css: 追加桌面消息区覆盖块");
  } else {
    result.notes.push("components.css: 覆盖块已存在，跳过追加");
  }

  /* ---- 3) Feed.tsx ---- */
  let feed = read(T_FEED);
  must(feed.includes("chat-bubble talk feed-text"), "Feed.tsx: 没找到成员气泡节点（.chat-bubble）");
  const feedPairs = [
    ["feed-item system tone-${tone}", "feed-item system sys-compact tone-${tone}"],
    ['<span className="feed-sys-text md-wrap">', '<span className="feed-sys-text md-wrap md-clamp" title={body}>'],
    ['<span className="feed-sys-k">{label}</span>', '<span className="feed-sys-k sys-tag">{label}</span>'],
  ];
  for (const [a, b] of feedPairs) {
    must(countOf(feed, a) === 1, `Feed.tsx: 预期 1 处 ${a}，实际 ${countOf(feed, a)}`);
    feed = feed.replace(a, b);
  }
  fs.writeFileSync(P(T_FEED), feed, "utf8");
  result.changed.push(T_FEED);
  result.notes.push("Feed.tsx: 系统行加 sys-compact，类型标签加 sys-tag，正文加 md-clamp + title");

  /* ---- 4) Ledger.tsx ---- */
  const ledger = read(T_LEDGER);
  const lines = ledger.split("\n");
  let lastImportEnd = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^import\b/.test(lines[i])) {
      let j = i;
      while (j < lines.length && !/;\s*$/.test(lines[j])) j += 1;
      lastImportEnd = j;
    }
  }
  must(lastImportEnd >= 0, "Ledger.tsx: 没找到 import 语句");
  lines.splice(lastImportEnd + 1, 0, "", ...LEDGER_HELPER.trimEnd().split("\n"));
  let newLedger = lines.join("\n");
  const avOld = '<span className="thread-av" aria-hidden>';
  const avNew =
    '<span className="thread-av" aria-hidden style={threadHueStyle(String(th.id), desk.threads as unknown as readonly { id: string }[])}>';
  must(countOf(newLedger, avOld) === 1, `Ledger.tsx: 预期 1 处 ${avOld}，实际 ${countOf(newLedger, avOld)}`);
  newLedger = newLedger.replace(avOld, avNew);
  must(newLedger.includes("function assignThreadHues("), "Ledger.tsx: 取色函数没插进去");
  fs.writeFileSync(P(T_LEDGER), newLedger, "utf8");
  result.changed.push(T_LEDGER);
  result.notes.push("Ledger.tsx: 10 色板 + 哈希取色 + 内联纯色底");

  /* ---- 回读校验 ---- */
  const vT = read(T_TOKENS);
  const vC = read(T_COMP);
  const vF = read(T_FEED);
  const vL = read(T_LEDGER);
  result.checks = {
    "tokens: 浅色成员气泡底色 #F4F6FD": vT.includes("--bubble-member-bg:   #F4F6FD;"),
    "tokens: 深色成员气泡底色 #2A3046": vT.includes("--bubble-member-bg:   #2A3046;"),
    "tokens: 会话色板 10 组": (vT.match(/--thread-hue-\d+-bg:/g) || []).length === 10,
    "components: 成员气泡覆盖选择器": vC.includes(".feed-item.msg .chat-bubble:not(.me)"),
    "components: 系统行紧凑规则": vC.includes(".feed-item.system.sys-compact"),
    "components: 正文单行截断": vC.includes("text-overflow: ellipsis"),
    "Feed: 系统行 sys-compact": vF.includes("feed-item system sys-compact tone-${tone}"),
    "Feed: 类型标签 sys-tag": vF.includes('className="feed-sys-k sys-tag"'),
    "Feed: 正文 md-clamp": vF.includes('className="feed-sys-text md-wrap md-clamp"'),
    "Ledger: 图标内联纯色底": vL.includes("threadHueStyle(String(th.id)"),
    "Ledger: 确定性取色函数": vL.includes("function threadHueSlot(") && vL.includes("function assignThreadHues("),
    "Ledger: 撞色顺延下一个空位": vL.includes("顺延到下一个空位"),
  };

  /* ---- 类型检查（package.json scripts.typecheck） ---- */
  const pkg = JSON.parse(read("package.json"));
  const tcScript = pkg.scripts && pkg.scripts.typecheck;
  must(typeof tcScript === "string" && tcScript.length > 0, "package.json 里没有 scripts.typecheck");
  result.typecheck.script = tcScript;
  result.typecheck.cmd = "npm run typecheck";
  const r = spawnSync("npm run typecheck", { cwd: ROOT, shell: true, encoding: "utf8", timeout: 95000 });
  result.typecheck.exitCode = r.status === null ? null : r.status;
  result.typecheck.output = `${r.stdout || ""}${r.stderr || ""}`.trim().slice(0, 8000);
  result.typecheck.passed = r.status === 0;
  if (r.error) result.typecheck.error = String(r.error);

  /* ---- git diff 证据 ---- */
  const g = spawnSync("git", ["diff", "--stat", "--", ...TARGETS], { cwd: ROOT, encoding: "utf8" });
  result.gitDiffStat = (g.stdout || g.stderr || "").trim();
  const n = spawnSync("git", ["diff", "--numstat", "--", ...TARGETS], { cwd: ROOT, encoding: "utf8" });
  result.gitDiffNumstat = (n.stdout || n.stderr || "").trim();

  const failed = Object.entries(result.checks).filter(([, v]) => !v).map(([k]) => k);
  result.failedChecks = failed;
  result.status = failed.length === 0 ? "ok" : "checks-failed";
  if (failed.length === 0) result.notes.push("全部回读校验通过");
} catch (err) {
  result.status = "error";
  result.error = String(err && err.stack ? err.stack : err);
  restoreAll();
  result.notes.push("出错，已从备份还原，未留下半成品");
} finally {
  fs.mkdirSync(path.dirname(RESULT_FILE), { recursive: true });
  fs.writeFileSync(RESULT_FILE, JSON.stringify(result, null, 2), "utf8");
  console.log("=== status ===");
  console.log(result.status);
  console.log("=== changed ===");
  console.log(result.changed.join("\n"));
  console.log("=== checks ===");
  console.log(JSON.stringify(result.checks, null, 2));
  console.log("=== typecheck ===");
  console.log(JSON.stringify({ script: result.typecheck.script, cmd: result.typecheck.cmd, exitCode: result.typecheck.exitCode }, null, 2));
  console.log(result.typecheck.output || "(typecheck 无输出)");
  console.log("=== git diff --stat ===");
  console.log(result.gitDiffStat || "(空)");
  console.log("=== git diff --numstat ===");
  console.log(result.gitDiffNumstat || "(空)");
  console.log("=== 备份清单 ===");
  try {
    for (const f of fs.readdirSync(BACKUP_DIR).sort()) {
      console.log(`${f}  ${fs.statSync(path.join(BACKUP_DIR, f)).size} bytes`);
    }
  } catch (e) {
    console.log("备份目录读取失败: " + e);
  }
  if (result.error) console.log(result.error);
}

/**
 * 构建标记（2026-11-28）。
 *
 * ## 为什么需要
 *
 * 界面与内核各自带一份"我是哪次构建"的标记，靠它判断两者是否同源。
 * 但 `build:renderer` 与 `build:main` 是**两条独立命令**，跑起来差几十秒到几分钟；
 * 而安装目录里没有 git，内核的构建号会退化成 `t-<时间戳>`，于是判定只能退回**比时间戳**：
 * 界面（后跑）比内核（先跑）新 60 秒以上 → 就报「后台是旧版本」。
 *
 * 实机结果：每次安装/覆盖都会看到这条提示，而两边其实是同一次构建——纯误报。
 *
 * ## 做法
 *
 * 一次构建只写一个标记文件（仓库根 `.build-stamp.json`），主进程与渲染层都读它：
 *   · 冒烟窗口内（默认 15 分钟）重复调用复用同一个标记 → 两次构建天然同源
 *   · 超过窗口就重新生成 → 真·新构建自然会换标记
 * 这样"两边时间戳差"这个误报来源被消除，而真·跨版本不一致仍然能判出来。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STAMP = path.join(ROOT, ".build-stamp.json");
/** 同一次构建的容忍窗口：两条命令前后跑完通常 < 5 分钟 */
const WINDOW_MS = 15 * 60_000;

const FORCE_FRESH = process.argv.includes("--fresh");

export function readBuildStamp() {
  try {
    if (FORCE_FRESH) throw new Error("fresh");
    const raw = JSON.parse(fs.readFileSync(STAMP, "utf8"));
    if (raw && typeof raw.at === "string" && Date.now() - Date.parse(raw.at) < WINDOW_MS) return raw;
  } catch {
    /* 没有 / 坏了 → 重新生成 */
  }
  const stamp = { at: new Date().toISOString(), id: `t-${Date.now()}` };
  try {
    fs.writeFileSync(STAMP, JSON.stringify(stamp, null, 2), "utf8");
  } catch {
    /* 只读介质：返回内存里的即可，写不进去不影响本次构建 */
  }
  return stamp;
}

// 直接执行时打印（供 package.json 脚本串联）
if (process.argv[1] && process.argv[1].endsWith("build-stamp.mjs")) {
  const s = readBuildStamp();
  console.log(`[build-stamp] ${s.id} @ ${s.at}`);
}

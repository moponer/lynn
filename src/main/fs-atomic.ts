/**
 * 原子落盘的 Windows 兜底（2026-11-26）。
 *
 * ## 为什么需要
 *
 * 全量测试实测：`EPERM: rename 'task.json.tmp' -> 'task.json'`。
 * 这不是测试环境专属——Windows 上杀软（火绒/Defender）会在写完后立刻扫描新文件，
 * 扫描期间目标文件被短暂独占，`renameSync` 直接抛 EPERM/EBUSY。
 * 用户侧的表现就是「工单状态没保存」「会话列表丢了」这类最让人不敢用的问题。
 *
 * ## 做法
 *
 * rename 仍然是原子的（不退回"先删再写"，那会在崩溃时丢数据）；
 * 只在 EPERM/EBUSY/EACCES 上**短暂重试**几次。扫描通常几十毫秒就结束，
 * 重试 5 次（10/20/30/40ms）足够，又不会在真错误上卡住。
 */

import * as fs from "node:fs";

const RETRYABLE = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);

function sleepSync(ms: number): void {
  // 落盘是同步路径，这里也用同步等待：调用方本来就接受"写一次"的耗时
  const until = Date.now() + ms;
  while (Date.now() < until) {
    /* 短暂忙等，几十毫秒量级 */
  }
}

/** 把 from 原子改名成 to；Windows 上被扫描/占用时短暂重试。 */
export function renameWithRetry(from: string, to: string, attempts = 5): void {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as { code?: string }).code ?? "";
      if (!RETRYABLE.has(code)) throw err;
      if (i < attempts - 1) sleepSync(10 * (i + 1));
    }
  }
  throw lastErr;
}

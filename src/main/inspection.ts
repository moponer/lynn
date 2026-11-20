/**
 * 巡检节流的**单一事实源**（2026-11-20 立项：多巡检路径 + 多节流表收敛）。
 *
 * 背景：内核的自动巡检原本散在四条路径上，每条各自带一张（或几张）节流表：
 *  - supervisorTick：lastSupervisorAt（全局 5 分钟）+ supervisorNoted（每单 10 分钟）+
 *    supervisorCount（每单上限 3 次）；
 *  - heartbeatTick 老化分支：blockedAgedNoted（每单 30 分钟）；
 *  - heartbeatTick 事实批次：heartbeatNoted（签名 30 分钟）+ lastHeartbeatAt（分钟级）+ backlogGate；
 *  - requestHeartbeat 事件闸：wakeGate；
 *  - B3 收敛后 probeTick 的 silentNoted 与 escalateBlockedToLynn 的 blockedHandled。
 *
 * 六张表散在 Kernel 里，语义各不相同、reset 点各写一遍——一次「重做要清巡检状态」
 * 就得记得删六处（漏一处就是实机出现过的『重做后巡检再也不跟进』）。
 *
 * 本模块把这些**节流状态**收进一个对象 {@link InspectionThrottle}：它**统一持有**全部
 * 巡检节流表（不再散在 Kernel 的六处字段里），提供**唯一的重置入口** resetTask 与快照导出。
 * 判定算法（谁是该巡检的单、简报怎么写）仍留在内核 / heartbeat.ts——本模块只管状态。
 *
 * 为什么仍按路径分组存（而非全塞一张 Map）：各路径的键不同、窗口不同、语义不同
 * （supervisor 是 taskId、facts 是批次签名、aged 是 aged:taskId）。分字段存能让
 * 每个窗口/键保持原样、旧访问名可精确回指，行为零漂移；『单一事实源』体现在
 * **同一对象持有 + 同一重置入口**，而不是强行同构一张表。
 *
 * 设计红线：**保持既有可观测行为**。每张表的窗口/上限与原来逐字一致。
 */

import type { WakeGateState } from "./heartbeat";

/** 巡检节流窗口（毫秒）。集中声明，替代散落各处的魔数（值与原实现逐字一致）。 */
export const INSPECTION_WINDOWS = {
  supervisorGlobalMs: 5 * 60_000,
  supervisorPerTaskMs: 10 * 60_000,
  supervisorMaxPerTask: 3,
  blockedAgeMs: 30 * 60_000,
  heartbeatSameFactsMs: 30 * 60_000,
  silentMs: 5 * 60_000,
  /** noted 表瘦身阈值：超过 2 小时的记录清掉（防长驻增长） */
  pruneKeepMs: 2 * 60 * 60_000,
} as const;

export interface BacklogGateState {
  at: number;
  count: number;
  waitMin: number;
}

export type InspectionThrottleSnapshot = {
  lastSupervisorAt: number;
  lastHeartbeatAt: number;
  supervisorNoted: Record<string, number>;
  supervisorCount: Record<string, number>;
  blockedAgedNoted: Record<string, number>;
  heartbeatNoted: Record<string, number>;
  silentNoted: Record<string, number>;
  blockedHandled: string[];
  backlogGate: BacklogGateState;
  wakeGate: WakeGateState;
};

/**
 * 巡检节流状态的统一持有者。
 *
 * 每个字段对应原先 Kernel 里的一张散表；resetTask 一处清干净该单的全部巡检状态。
 */
export class InspectionThrottle {
  /** 最近一次真正起 supervisor 回合 / 真正注入心跳的全局时间戳 */
  lastSupervisorAt = 0;
  lastHeartbeatAt = Date.now();
  /** supervisor：每单 10 分钟冷却（taskId → 上次跟进时刻） */
  supervisorNoted = new Map<string, number>();
  /** supervisor：每单自动跟进计数（taskId → 次数） */
  supervisorCount = new Map<string, number>();
  /** 卡住老化：每单 30 分钟重判冷却（taskId → 上次重判时刻） */
  blockedAgedNoted = new Map<string, number>();
  /** 心跳事实批次：30 分钟同签名冷却（签名 → 上次注入时刻） */
  heartbeatNoted = new Map<string, number>();
  /** 探针静默：每单 5 分钟提醒冷却（taskId → 上次提醒时刻） */
  silentNoted = new Map<string, number>();
  /** 一次性处置集合（escalateBlocked 每单只注入一次） */
  blockedHandled = new Set<string>();
  /** 堆积闸状态 */
  backlogGate: BacklogGateState = { at: 0, count: 0, waitMin: 0 };
  /** 事件驱动唤醒闸状态 */
  wakeGate: WakeGateState = { lastWakeAt: 0, windowStart: 0, windowCount: 0, lastSig: "", lastSigAt: 0 };

  /** 每单跟进次数 +1，返回新值 */
  bumpSupervisorCount(taskId: string): number {
    const n = (this.supervisorCount.get(taskId) ?? 0) + 1;
    this.supervisorCount.set(taskId, n);
    return n;
  }

  /** 一次性处置：没处置过才 true，并登记 */
  firstTimeBlocked(taskId: string): boolean {
    if (this.blockedHandled.has(taskId)) return false;
    this.blockedHandled.add(taskId);
    return true;
  }

  /**
   * 清掉某张单的全部巡检状态（重做时调用）。
   * 六张表的 reset 唯一入口——此前散在 kernel 各处、漏一处就出问题。
   */
  resetTask(taskId: string): void {
    this.supervisorCount.delete(taskId);
    this.supervisorNoted.delete(taskId);
    this.blockedAgedNoted.delete(taskId);
    this.silentNoted.delete(taskId);
    this.blockedHandled.delete(taskId);
    // heartbeatNoted 是批次签名级去重，不是单张单的——不按单删，交给 prune 老化。
  }

  /** noted 类表瘦身：清掉超过 keepMs 的记录（防长驻增长） */
  prune(now: number, keepMs = INSPECTION_WINDOWS.pruneKeepMs): void {
    for (const map of [this.supervisorNoted, this.blockedAgedNoted, this.heartbeatNoted, this.silentNoted]) {
      for (const [k, at] of map) {
        if (now - at > keepMs) map.delete(k);
      }
    }
  }

  snapshot(): InspectionThrottleSnapshot {
    return {
      lastSupervisorAt: this.lastSupervisorAt,
      lastHeartbeatAt: this.lastHeartbeatAt,
      supervisorNoted: Object.fromEntries(this.supervisorNoted),
      supervisorCount: Object.fromEntries(this.supervisorCount),
      blockedAgedNoted: Object.fromEntries(this.blockedAgedNoted),
      heartbeatNoted: Object.fromEntries(this.heartbeatNoted),
      silentNoted: Object.fromEntries(this.silentNoted),
      blockedHandled: [...this.blockedHandled],
      backlogGate: { ...this.backlogGate },
      wakeGate: { ...this.wakeGate },
    };
  }
}

/**
 * 运行时宿主池（P1-#12，2026-11-22）：切群不再杀暖进程。
 *
 * 事故背景：单 host 槽位 + 切群即 reset——A→B→A 每次切回都冷启动 Pi 子进程，
 * 前缀缓存全废（cacheBreakReason="thread_switch"），长会话切群一次就是十几万 token 全价重读。
 *
 * 保守第一步（本模块）：**空闲宿主停泊 + 切回精确复用**。
 *  - 切群时旧宿主空闲 → 停泊进池（不 stop），切回时 stamp+sessionDir 精确匹配 → 原样复用，
 *    进程不重建、Pi 会话续接、前缀缓存 intact；
 *  - 在跑宿主不入 eviction 刀口（isRunning 跳过），让它自然跑完；
 *  - 容量上限 + 空闲 TTL：超出按停泊时间 LRU 淘汰（淘汰的由调用方 stop），内存有界；
 *  - 显式 reset（换模型/换工具面/用户点重建）由调用方 clear() 全清——配置变了暖进程无意义。
 *
 * 不做的事（如实）：**per-thread 并行回合**不在本批——全局 busy/队列/语音仍按单轮语义，
 * B 群在 A 群跑轮时依旧排队。池只消灭"切回冷启动"，不改变回合调度。
 *
 * 纯逻辑、同步、不 stop 进程（淘汰清单返回给调用方处置）：可被 node:test 直测。
 */

export interface PoolEntry<H> {
  host: H;
  /** 宿主指纹（模型/工具面/根/群）：精确相等才复用 */
  stamp: string;
  /** 宿主绑定的会话目录：路径不等必不复用（tether 式硬闸） */
  sessionDir?: string;
  parkedAt: number;
}

export interface PoolHost {
  isRunning(): boolean;
}

export class HostPool<H extends PoolHost> {
  private map = new Map<string, PoolEntry<H>>();

  constructor(
    private readonly cap = 3,
    private readonly ttlMs = 10 * 60_000,
  ) {}

  size(): number {
    return this.map.size;
  }

  has(threadId: string): boolean {
    return this.map.has(threadId);
  }

  /**
   * 停泊一个宿主。同群已有停泊 → 旧的被淘汰（一个群只留一个暖宿主）。
   * 返回需要调用方 stop 的淘汰清单（过期 + 超容量 LRU；在跑的跳过不淘汰）。
   */
  park(threadId: string, host: H, stamp: string, sessionDir: string | undefined, now = Date.now()): H[] {
    const evicted: H[] = [];
    const old = this.map.get(threadId);
    if (old && old.host !== host) evicted.push(old.host);
    this.map.set(threadId, { host, stamp, sessionDir, parkedAt: now });
    evicted.push(...this.prune(now));
    // 超容量：按停泊时间 LRU 淘汰最旧的（在跑的跳过——不打断回合）
    while (this.map.size > this.cap) {
      let oldestKey: string | null = null;
      let oldestAt = Infinity;
      for (const [k, e] of this.map) {
        if (e.host.isRunning()) continue;
        if (e.parkedAt < oldestAt) {
          oldestAt = e.parkedAt;
          oldestKey = k;
        }
      }
      if (oldestKey === null) break; // 全在跑：不淘汰，容量暂时超标（回合收尾后自然回落）
      const e = this.map.get(oldestKey)!;
      this.map.delete(oldestKey);
      evicted.push(e.host);
    }
    return evicted;
  }

  /**
   * 取回一个可复用宿主：stamp 与 sessionDir **都**精确相等才给（防串群硬闸）。
   * 取走即从池移除（宿主重新成为当前宿主）。不匹配/过期 → null。
   */
  take(threadId: string, stamp: string, sessionDir: string | undefined, now = Date.now()): H | null {
    this.prune(now);
    const e = this.map.get(threadId);
    if (!e) return null;
    if (e.stamp !== stamp) return null;
    const want = sessionDir ?? "";
    const got = e.sessionDir ?? "";
    if (want !== got) return null;
    this.map.delete(threadId);
    return e.host;
  }

  /** 清池（显式 reset 用）：返回全部宿主供调用方 stop */
  clear(): H[] {
    const all = [...this.map.values()].map((e) => e.host);
    this.map.clear();
    return all;
  }

  /** 淘汰过期条目（TTL 从停泊时刻算） */
  private prune(now: number): H[] {
    const evicted: H[] = [];
    for (const [k, e] of [...this.map]) {
      if (now - e.parkedAt > this.ttlMs && !e.host.isRunning()) {
        this.map.delete(k);
        evicted.push(e.host);
      }
    }
    return evicted;
  }
}

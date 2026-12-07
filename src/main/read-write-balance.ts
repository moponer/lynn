/**
 * ④ 成员「写读比」健康度（2026-12-07）。
 *
 * 实机反复出现的失败模式：成员把整段生命都花在 read_file / list_dir / grep 上，
 * 轮次或时间一到，一个文件都没落盘——前面所有阅读全部作废。
 * member-runner 里已有「第 3 轮还没写就催一次」和「最后两轮强制落盘」两条兜底，
 * 但它们只认"零写入"，看不出"写了一点、但读是写的十几倍"这种偏科。
 *
 * 这里把「读次数 / 写次数」做成一个可单测的纯函数：偏科到阈值就在中途提示成员先落盘，
 * 并让内核在 member_exit 里记下读数，便于排查"为什么没产出"。
 */

export interface ReadWriteNudgeInput {
  /** 成功工具调用的读次数（read_file/list_dir/grep/read_symbol） */
  readOps: number;
  /** 成功工具调用的写次数（write_file/edit_file/office_write_*） */
  writeOps: number;
  /** 已跑过的轮次 */
  turns: number;
  /** 本单有没有可写的工具（没有写工具就别拿写读比怪它） */
  canWrite: boolean;
  /** 本轮是否已经提示过（只提示一次） */
  alreadyNudged: boolean;
  /** 至少读这么多次才谈得上"读多"（默认 10） */
  minReads?: number;
  /** 读是写的几倍算失衡（默认 4） */
  maxRatio?: number;
}

export interface ReadWriteNudge {
  /** 是否需要提示成员先落盘 */
  nudge: boolean;
  /** 写读比的倒数（读/写）；写为 0 且读过时是 Infinity */
  ratio: number;
  message?: string;
}

/** 读/写；写为 0 时：读过就是 Infinity，没读就是 0。 */
export function readWriteRatio(readOps: number, writeOps: number): number {
  const r = Math.max(0, Math.floor(readOps));
  const w = Math.max(0, Math.floor(writeOps));
  if (w > 0) return r / w;
  return r > 0 ? Infinity : 0;
}

/** 判「读多写少」并给出给成员看的一句提示。纯函数，方便单测。 */
export function readWriteNudge(input: ReadWriteNudgeInput): ReadWriteNudge {
  const readOps = Math.max(0, Math.floor(input.readOps));
  const writeOps = Math.max(0, Math.floor(input.writeOps));
  const ratio = readWriteRatio(readOps, writeOps);
  const minReads = input.minReads ?? 10;
  const maxRatio = input.maxRatio ?? 4;
  if (!input.canWrite || input.alreadyNudged) return { nudge: false, ratio };
  if (input.turns < 2 || readOps < minReads) return { nudge: false, ratio };
  const skewed = writeOps === 0 || ratio >= maxRatio;
  if (!skewed) return { nudge: false, ratio };
  const wtxt = writeOps === 0 ? "0" : String(writeOps);
  return {
    nudge: true,
    ratio,
    message:
      `读写比失衡（读 ${readOps} 次 / 写 ${wtxt} 次）：别再用"读"代替落盘——` +
      "把已确认的结论先写进目标文件，再继续读。轮次/时间一到，没落盘的内容等于没做。",
  };
}

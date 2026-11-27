/**
 * 打回三要素的推导（2026-11-27 真机）。
 *
 * 事故：风铃看穿「封面标题写成了 2026 Q1，不是要求的「季度复盘」」，
 * 已经说清了哪不合格（what），但没填 expect/deadline，于是**打回被拒**——
 * 白费一轮，任务还挂在原地。目标其实已经达成，缺的两项系统完全推得出来：
 *   · 期望 = 按完成标准改到位并自验
 *   · 时限 = 本轮起 20 分钟（没给就取这个）
 * 只有 what 也空、成员自己也没报 notDone 时，才是真的"没理由打回"，那时才拒绝。
 *
 * 抽成纯函数是为了能单测：这条规则决定"打回要不要被拦"，不该埋在 9000 行的 switch 里。
 */
export interface RejectReason {
  what: string;
  expect: string;
  deadline: string;
}

export function deriveRejectReason(input: {
  what?: unknown;
  expect?: unknown;
  deadline?: unknown;
  /** 成员自己报的未完成项（structured.notDone），用来兜住 what */
  failedHint?: readonly string[];
}): RejectReason | null {
  const str = (v: unknown) => String(v ?? "").trim();
  const hint = (input.failedHint ?? []).map((x) => String(x).trim()).filter(Boolean);
  const what = str(input.what) || hint.slice(0, 3).join("；");
  if (!what) return null;
  return {
    what,
    expect: str(input.expect) || "按完成标准把不合格项改到位，并自验后重新交回",
    deadline: str(input.deadline) || "本轮起 20 分钟内",
  };
}

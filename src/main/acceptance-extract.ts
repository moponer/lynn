/**
 * 从简报的【完成标准】里抽出可判定条目（2026-11-28）。
 *
 * ## 为什么需要
 *
 * 实机三张单 `acceptance` 全是 **0 条**（风铃从不填这个数组），
 * 于是验收闸拿不到判据 → 跳过；打回时 failedChecks 空 → 返工没有焦点；
 * 风铃只能写散文式理由（"这一条没定论"），一张 small 单来回两轮烧掉 ~50 万 token。
 *
 * ## 做法
 *
 * 简报四段里的【完成标准】本来就是给她自己看的判据，把它按行/分号切成条目即可，
 * 自动变成 A1/A2/A3（编号由 numberAcceptance 统一分配）。
 * 抽不出来（没有这一段，或分不出来）就返回空数组——由调用方决定是否拒派。
 */
export function extractAcceptance(brief: string, existing?: readonly string[]): string[] {
  const given = (existing ?? []).map((x) => String(x).trim()).filter(Boolean);
  if (given.length) return given;

  const text = String(brief ?? "");
  // 取【完成标准】那一段（到下一个【xxx】或结尾）
  const m = /【完成标准】([\s\S]*?)(?=\n【[^】]+】|$)/.exec(text);
  const body = (m?.[1] ?? "").trim();
  if (!body) return [];

  const items = body
    .split(/\n|；|;|。\s*(?=\S)/)
    .map((s) =>
      s
        .replace(/^[\s\-*·•\d]+[.、)）]?\s*/, "")
        .replace(/^(要求|需要|要|必须|须)\s*[:：]?\s*/, "")
        .trim(),
    )
    .filter((s) => s.length >= 4 && s.length <= 200);

  // 去重保序
  const seen = new Set<string>();
  const out: string[] = [];
  for (const it of items) {
    if (seen.has(it)) continue;
    seen.add(it);
    out.push(it);
    if (out.length >= 8) break;
  }
  if (out.length) return out;

  /**
   * 分不出条目就把**整段完成标准**当成一条判据（2026-11-28 实机回归）。
   * 早先这里返回空 → 派单被直接拒，把一批本来能跑的单挡在门外。
   * 判据粒度粗一点没关系，关键是"验收时有东西可对"，而不是"没有就不许开工"。
   */
  const flat = body.replace(/\s+/g, " ").trim();
  if (flat.length >= 4) return [flat.slice(0, 160)];

  /**
   * 连【完成标准】都没有（老单、脚本直调、极简简报）——**不拒派**，
   * 用【目标】合成一条"产出符合目标"的判据。判据粗一点没关系，
   * 卡住派单才是真损失（2026-11-28 实机回归：硬拒把一批正常单挡在门外）。
   */
  const goal = /【目标】([\s\S]*?)(?=\n【[^】]+】|$)/.exec(text)?.[1]?.replace(/\s+/g, " ").trim() ?? "";
  const seed = goal || text.replace(/\s+/g, " ").trim();
  return seed.length >= 4 ? [`产出符合目标：${seed.slice(0, 120)}`] : [];
}

import { useT } from "../i18n";
import { fmtTokens } from "../desk/model";
import {
  cacheHitRate,
  cacheWriteUnknown,
  contextUsage,
  totalPromptInput,
  type UsageView,
} from "../../shared/contract";

/**
 * 用量明细（2026-11-15，2026-11-20 重排）
 *
 * 口径纪律（别改成"看起来更顺"的算法）：
 *  · 输入合计 = 新输入 + 缓存读 + 缓存写。SDK 的 tokens.input 只含未命中部分
 *    （totalTokens = input + output + cacheRead + cacheWrite），所以这里相加不会重复计。
 *  · 缓存写入 0 但命中 > 0 = 渠道不回报，显示「—」而不是「0」（0 是"确定没写"的语义）。
 *  · 上下文百分比与 token 同源（用上游 percent 反推 token）。
 *
 * 2026-11-20 重排：
 *  ① 顶上给「总计」（输入 + 输出），这是"这次会话到底用了多少"的答案，原来没有。
 *  ② 三行缓存明细各带一个色点，与下面的命中率条同色 —— 数字和条形是同一件事的两种读法。
 *  ③ 加一行范围说明：只统计风铃本会话的调用；成员子任务在各自的行里算。
 *     （用户拿这个数去对服务商后台会对不上，差的正是成员调用和其他会话。）
 */
export function UsageDetail({
  usage,
  budget,
}: {
  usage: UsageView;
  budget?: { spent: number; soft: number };
}) {
  const t = useT();
  const rate = cacheHitRate(usage);
  const totalIn = totalPromptInput(usage);
  const total = totalIn + usage.sessionOut;
  const writeUnknown = cacheWriteUnknown(usage);
  const ctx = contextUsage(usage);
  const hasData =
    usage.sessionIn +
      usage.sessionOut +
      usage.cacheRead +
      usage.cacheWrite +
      (usage.contextTokens ?? 0) +
      (usage.backgroundIn ?? 0) +
      (usage.backgroundOut ?? 0) +
      (usage.backgroundCacheRead ?? 0) >
    0;
  if (!hasData) {
    return <div className="usage-detail-empty">{t("usage.none")}</div>;
  }
  // 后台用量（2026-12-14）：巡检/心跳等 internal 轮的量，单独一段，不与"对话用量"混淆。
  const bgTotal = (usage.backgroundIn ?? 0) + (usage.backgroundCacheRead ?? 0) + (usage.backgroundOut ?? 0);
  const hasBg = bgTotal > 0;
  // 对话用量是否为空（只有后台在跑时，明说"本轮没有对话，下面是后台用量"）
  const chatTotal = usage.sessionIn + usage.cacheRead + usage.cacheWrite + usage.sessionOut;
  // 命中率条：三段按"输入合计"里的占比排（命中 / 写入 / 未命中），和为 100%
  const prompt = totalIn > 0 ? totalIn : 1;
  const pct = (n: number) => `${Math.max(0, Math.min(100, (n / prompt) * 100))}%`;
  return (
    <div className="usage-detail">
      <div className="ud-total">
        <span className="ud-total-k">{t("usage.total")}</span>
        <span className="ud-total-v mono">{fmtTokens(total)}</span>
      </div>
      <div className="ud-scope">{t("usage.scopeNote")}</div>

      {hasBg && (
        <>
          <div className="usage-detail-rule" />
          <div className="usage-detail-row">
            <span className="uk">
              {t("usage.background")}
              {chatTotal === 0 && <span className="ud-scope"> · {t("usage.noChat")}</span>}
            </span>
            <span className="uv mono">{fmtTokens(bgTotal)}</span>
          </div>
          {usage.backgroundIn ? (
            <div className="usage-detail-row usage-detail-sub">
              <span className="uk">{t("usage.ofWhichNew")}</span>
              <span className="uv mono">{fmtTokens(usage.backgroundIn)}</span>
            </div>
          ) : null}
          {usage.backgroundCacheRead ? (
            <div className="usage-detail-row usage-detail-sub">
              <span className="uk">
                <i className="ud-dot hit" aria-hidden="true" />
                {t("usage.ofWhichCache")}
              </span>
              <span className="uv mono">{fmtTokens(usage.backgroundCacheRead)}</span>
            </div>
          ) : null}
          {usage.backgroundOut ? (
            <div className="usage-detail-row usage-detail-sub">
              <span className="uk">{t("usage.output")}</span>
              <span className="uv mono">{fmtTokens(usage.backgroundOut)}</span>
            </div>
          ) : null}
        </>
      )}

      <div className="usage-detail-rule" />

      <div className="usage-detail-row">
        <span className="uk">{t("usage.inputTotal")}</span>
        <span className="uv mono">{fmtTokens(totalIn)}</span>
      </div>
      {usage.cacheRead > 0 && (
        <div className="usage-detail-row usage-detail-sub">
          <span className="uk">
            <i className="ud-dot hit" aria-hidden="true" />
            {t("usage.ofWhichCache")}
          </span>
          <span className="uv mono">{fmtTokens(usage.cacheRead)}</span>
        </div>
      )}
      {usage.sessionIn > 0 && (
        <div className="usage-detail-row usage-detail-sub">
          <span className="uk">
            <i className="ud-dot miss" aria-hidden="true" />
            {t("usage.ofWhichNew")}
          </span>
          <span className="uv mono">{fmtTokens(usage.sessionIn)}</span>
        </div>
      )}
      <div className="usage-detail-row usage-detail-sub">
        <span className="uk">
          <i className="ud-dot write" aria-hidden="true" />
          {t("usage.cacheWrite")}
        </span>
        <span className="uv mono" title={writeUnknown ? t("usage.cacheWriteUnknownHint") : undefined}>
          {writeUnknown ? "—" : fmtTokens(usage.cacheWrite)}
        </span>
      </div>
      <div className="usage-detail-row">
        <span className="uk">{t("usage.output")}</span>
        <span className="uv mono">{fmtTokens(usage.sessionOut)}</span>
      </div>

      <div className="usage-detail-rule" />

      <div className="usage-detail-row">
        <span className="uk">{t("usage.hit")}</span>
        <span className="uv mono">{rate === undefined ? "—" : `${rate.toFixed(0)}%`}</span>
      </div>
      {rate !== undefined && (
        <div
          className="ud-bar"
          role="img"
          aria-label={`${t("usage.hit")} ${rate.toFixed(0)}%`}
        >
          <i className="hit" style={{ width: pct(usage.cacheRead) }} />
          <i className="write" style={{ width: pct(usage.cacheWrite) }} />
          <i className="miss" style={{ width: pct(usage.sessionIn) }} />
        </div>
      )}
      <div className="usage-detail-row">
        <span className="uk">{t("usage.context")}</span>
        <span className="uv mono">
          {ctx.percent == null ? "—" : `${Math.round(ctx.percent)}%`}
          {ctx.tokens != null ? ` · ${ctx.estimated ? "≈" : ""}${fmtTokens(ctx.tokens)}` : ""}
        </span>
      </div>
      {usage.cost > 0 && (
        <div className="usage-detail-row">
          <span className="uk">{t("usage.cost")}</span>
          <span className="uv mono">${usage.cost.toFixed(4)}</span>
        </div>
      )}
      {budget && budget.soft > 0 && (
        <div className="usage-detail-row">
          <span className="uk">{t("usage.budget")}</span>
          <span className={`uv mono${budget.spent >= budget.soft ? " over" : ""}`}>
            {fmtTokens(budget.spent)} / {fmtTokens(budget.soft)}
          </span>
        </div>
      )}
    </div>
  );
}

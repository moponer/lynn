/**
 * 对话流顶部摘要条（Stage 3，2026-11-26）。
 *
 * 用户的抱怨是「没用重点，没有逻辑，没有层次」。根因是：简报卡、进展卡、回报卡、系统卡
 * 同样的宽度字号全在一条竖线上，需要拍板的事和巡检流水混在一起。
 *
 * 这条摘要条只做一件事：**把"这件事到哪了"固定在第一屏**——
 * 目标一句 / 在办几张（几张在跑）/ 待你拍板几件（可点进去）。
 * 数据全部来自内核同一份 ledgerView（模型每轮看到的也是它），不另拼一套。
 */
import { useT } from "../i18n";
import type { SessionLedger } from "../../shared/contract";

export function FeedSummaryBar({
  ledger,
  pendingCount,
  runningCount,
  onOpenPending,
  onOpenLedger,
}: {
  ledger?: SessionLedger;
  pendingCount: number;
  runningCount: number;
  onOpenPending?: () => void;
  onOpenLedger?: () => void;
}) {
  const t = useT();
  const liveCount = ledger?.tasks.filter((x) => x.status !== "done" && x.status !== "canceled").length ?? 0;
  // 空群且无事可拍板 → 不占地方（不画一条空的"目标：—"）
  if (!ledger?.objective && liveCount === 0 && pendingCount === 0) return null;

  return (
    <div className="feed-summary" role="status">
      <div className="feed-summary-goal" title={ledger?.objective ?? ""}>
        <span className="feed-summary-k">{t("feedSummary.objective")}</span>
        <span className="feed-summary-v">{ledger?.objective || t("runLedger.noObjective")}</span>
      </div>
      <div className="feed-summary-chips">
        {onOpenLedger ? (
          <button
            type="button"
            className="feed-summary-chip"
            onClick={onOpenLedger}
            title={t("feedSummary.liveHint")}
          >
            {t("feedSummary.live", { n: liveCount })}
            {runningCount > 0 ? ` · ${t("feedSummary.running", { n: runningCount })}` : ""}
          </button>
        ) : (
          <span className="feed-summary-chip" title={t("feedSummary.liveHint")}>
            {t("feedSummary.live", { n: liveCount })}
            {runningCount > 0 ? ` · ${t("feedSummary.running", { n: runningCount })}` : ""}
          </span>
        )}
        {pendingCount > 0 && (
          <button
            type="button"
            className="feed-summary-chip is-action"
            onClick={onOpenPending}
            title={t("feedSummary.pendingHint")}
          >
            {t("feedSummary.pending", { n: pendingCount })}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * 待拍板独立条（Stage 3，2026-11-26）。
 *
 * 用户抱怨「没用重点」：需要他拍板的事（契约卡 / 验收 / 审批）和巡检流水混在一条竖线里，
 * 得自己往下翻才找得到。这条把「待你拍板」从流里**提出来**，固定在输入框正上方——
 * 用户要动手的地方。
 *
 * 只做展示 + 跳转，不复制裁决逻辑：真正的裁决仍走右栏/验收台，避免两处状态分叉。
 */
import { useT } from "../i18n";
import type { DeskDecision, DeskJob } from "./model";

export function PendingStrip({
  decisions,
  jobs,
  onOpen,
}: {
  decisions: DeskDecision[];
  /** 需要验收（action=accept）的工单 */
  jobs: DeskJob[];
  onOpen: (jobId?: string) => void;
}) {
  const t = useT();
  const accepts = jobs.filter((j) => j.action === "accept");
  const total = decisions.length + accepts.length;
  if (total === 0) return null;

  // 只露前 2 条标题，其余收成「还有 N 件」——重点是"有东西等你",不是列清单
  const items: Array<{ key: string; label: string; jobId?: string }> = [
    ...decisions.map((d) => ({ key: `d-${d.id}`, label: d.question, jobId: d.jobId })),
    ...accepts.map((j) => ({ key: `j-${j.id}`, label: j.title, jobId: j.id })),
  ];
  const shown = items.slice(0, 2);
  const more = items.length - shown.length;

  return (
    <div className="pending-strip" role="region" aria-label={t("pendingStrip.title", { n: total })}>
      <span className="pending-strip-badge">{t("pendingStrip.title", { n: total })}</span>
      <div className="pending-strip-items">
        {shown.map((it) => (
          <button
            key={it.key}
            type="button"
            className="pending-strip-item"
            title={it.label}
            onClick={() => onOpen(it.jobId)}
          >
            {it.label}
          </button>
        ))}
        {more > 0 && <span className="pending-strip-more">{t("pendingStrip.more", { n: more })}</span>}
      </div>
      <button type="button" className="pending-strip-go" onClick={() => onOpen(shown[0]?.jobId)}>
        {t("pendingStrip.go")}
      </button>
    </div>
  );
}

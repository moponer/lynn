/**
 * 运行台账面板（P3，2026-11-26）：左栏「台账」视图。
 *
 * 与「工单」视图的区别：工单按状态分组看**单**；台账回答的是**这件事现在到哪了**——
 * 目标一句、在办单的轮次/证据/未过项、下一步动作，以及压缩后是否要重锚。
 * 数据来自内核同一份 ledgerView（模型每轮看到的也是它），不是前端自己拼。
 */
import { useT } from "../i18n";
import type { SessionLedger } from "../../shared/contract";

export function RunLedger({ ledger, onSelect }: { ledger?: SessionLedger; onSelect: (id: string) => void }) {
  const t = useT();
  if (!ledger || (!ledger.objective && ledger.tasks.length === 0)) {
    return <div className="ledger-empty">{t("runLedger.empty")}</div>;
  }
  return (
    <div className="run-ledger">
      <div className="run-ledger-goal">
        <span className="run-ledger-k">{t("runLedger.objective")}</span>
        <p>{ledger.objective || t("runLedger.noObjective")}</p>
      </div>

      {ledger.reanchorPending && <div className="run-ledger-reanchor">{t("runLedger.reanchorPending")}</div>}

      {ledger.tasks.length > 0 ? (
        <div className="run-ledger-list">
          {ledger.tasks.map((task) => (
            <button
              type="button"
              key={task.id}
              className="run-ledger-task"
              data-status={task.status}
              onClick={() => onSelect(task.id)}
              title={`${task.id}${task.stage ? ` · ${task.stage}` : ""}`}
            >
              <span className="run-ledger-dot" aria-hidden />
              <span className="run-ledger-main">
                <b>{task.title}</b>
                <small>
                  {task.member ?? t("sheet.lynn")} · {t("runLedger.attempt", { n: task.attempt })}
                  {task.progress !== undefined ? ` · ${task.progress}%` : ""}
                  {task.stage ? ` · ${task.stage}` : ""}
                </small>
                {task.notDone.length > 0 && (
                  <small className="run-ledger-notdone">
                    {t("runLedger.notDoneLine", { n: task.notDone.length, items: task.notDone.slice(0, 3).join("；") })}
                  </small>
                )}
              </span>
              <span className="run-ledger-ev mono">
                {task.evidence.verified}/{task.evidence.total}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="ledger-empty">{t("runLedger.empty")}</div>
      )}

      {ledger.nextAction && (
        <div className="run-ledger-next">
          <span className="run-ledger-k">{t("runLedger.next")}</span>
          <p>{ledger.nextAction}</p>
        </div>
      )}
    </div>
  );
}

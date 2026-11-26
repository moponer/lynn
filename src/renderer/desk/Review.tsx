// 审查台（2026-11-14）：从 Desk.tsx 拆出。装配函数 toReviewCase 与用例类型一起搬过来。
import { useEffect, useRef, useState } from "react";
import { useT, type TFn } from "../i18n";
import { Icon } from "../components/Icon";
import { fmtTime } from "./model";
import type { Desk, DeskJob, OpenPreview } from "./model";
import { SealGlyph } from "./Seals";
import { TopRail } from "./TopRail";

export function ReviewDesk({
  desk,
  job,
  onBack,
  onApprove,
  onReject,
  onPreview,
}: {
  desk: Desk;
  job: DeskJob;
  onBack: () => void;
  onApprove: () => void;
  /** 打回结果：null = 已受理，字符串 = 失败原因（三要素保留，改完可重发） */
  onReject: (reason: { what: string; expect: string; deadline: string }) => Promise<string | null>;
  onPreview?: OpenPreview;
}) {
  const t = useT();
  const r = reviewOf(job, t);
  const [what, setWhat] = useState(r.reject.what);
  const [expect, setExpect] = useState(r.reject.expect);
  const [deadline, setDeadline] = useState(r.reject.deadline);
  const [sent, setSent] = useState(false);
  /** 打回失败原因：不点了就假装成功，失败时三要素原样留在输入框里 */
  const [rejectErr, setRejectErr] = useState<string | null>(null);
  /** 打回在途：结果没回来之前不重复发 */
  const [rejecting, setRejecting] = useState(false);

  // 权威快照兜底：就算回调只是"发起"没给结果，打回轮次真的涨了也算成功
  const baseRejections = useRef(job.rejections);
  // 换了一张单审查：轮次基准与结果提示先复位，别把上一张单的"已打回"带过来
  useEffect(() => {
    baseRejections.current = job.rejections;
    setSent(false);
    setRejectErr(null);
    setRejecting(false);
  }, [job.id]);
  useEffect(() => {
    if (job.rejections > baseRejections.current) {
      baseRejections.current = job.rejections;
      setSent(true);
      setRejectErr(null);
    }
  }, [job.rejections]);

  // Esc = 返回任务台（审查台唯一的深页面，必须有键盘出口）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);

  const ac = r.ac;
  const canReject = what.trim() !== "" && expect.trim() !== "" && deadline.trim() !== "";
  /** 已经拍过板（归档 / 撤销）：动作区不再出现，别让用户对着"验收归档"发愣——它已经没有意义了 */
  const settled = job.status === "done" || job.status === "canceled";

  return (
    <div className="scene">
      <TopRail
        desk={desk}
        permission="ask"
        onPermission={() => {}}
        onOpenSettings={() => {}}
        mode="review"
        onBack={onBack}
      />
      <div className="body">
        <aside className="ledger" style={{ width: 230 }}>
          <div className="ledger-head">
            <span className="h-cap">{t("review.pack")}</span>
            <span className="h-count">
              {job.id} · v{job.version}
            </span>
          </div>
          <div className="ledger-scroll" style={{ paddingTop: 4 }}>
            <div className="grp-label" style={{ paddingTop: 8 }}>
              {t("review.member")}
            </div>
            <div className="job on">
              <div className="job-top">
                <span className="job-id">{t("review.deliverer")}</span>
                <span className={`st ${settled ? "st-done" : "st-wait"}`}>
                  {settled ? t("seal.doneHead") : job.action === "none" ? t("review.lynxVerifying") : t("review.awaitYou")}
                </span>
              </div>
              <div className="job-title">
                {job.member ?? t("review.byLynn")} · {job.memberRole ?? t("review.dispatchRole")}
              </div>
              <div className="job-meta">
                <span className="mono">{fmtTime(job.at)}</span>
              </div>
            </div>

            <div className="grp-label">验收标准 · {ac.length}</div>
            {ac.map((c, i) => (
              <div className="job" key={i}>
                <div className="job-top">
                  <span className="job-id">AC-{i + 1}</span>
                  <span className={`st ${c.ok ? "st-done" : "st-wait"}`}>{c.ok ? "满足" : "存疑"}</span>
                </div>
                <div className="job-title">{c.text}</div>
              </div>
            ))}

            {job.artifact && (
              <>
                <div className="grp-label">{t("review.artifactOne")}</div>
                <div className="job">
                  <div className="job-top">
                    <span className="job-id">FILE</span>
                    <span className="st st-done">{t("review.stored")}</span>
                  </div>
                  <div className="job-title">{job.artifact.name}</div>
                </div>
              </>
            )}

            <div className="grp-label">{t("review.briefFor", { who: job.member ?? t("review.member") })}</div>
            <div className="job">
              <div className="job-top">
                <span className="job-id">BRIEF</span>
                <span className="st st-done">{t("review.briefDelivered")}</span>
              </div>
              <div className="job-title">{job.statusNote}</div>
            </div>

            {/* 次要出口：主出口在顶栏「返回任务台」+ Esc；这里不再用斜体空态样式伪装 */}
            <div className="grp-label" style={{ paddingTop: 10 }}>
              <a onClick={onBack} style={{ color: "var(--blue)", cursor: "pointer" }}>
                ← {t("top.back")}
              </a>
            </div>
          </div>
        </aside>

        <main className="center">
          <div className="sheet-wrap">
            <div className="sheet">
              <div className="sheet-head">
                {/* 眉标三段不再夹硬写的 / 分隔符（2026-11-25 用户："该换行的没有"）：
                    分隔交给 CSS 的 gap，整段才能在窄窗里整段换行，而不是把最后一段挤出纸面。 */}
                <div className="sheet-eyebrow">
                  <span>{t("review.packWithId", { id: job.id })}</span>
                  <span>{t("review.submittedAt", { at: fmtTime(job.at) })}</span>
                  <span>{t("review.noEvidenceNoDone")}</span>
                </div>
                <h1 className="sheet-title">{job.title}</h1>
                <div className="sheet-sub">{job.statusNote}</div>
              </div>

              <div className="sheet-body">
                <div className="work" style={{ paddingTop: 16 }}>
                  <div className="rev-pair">
                      <div>
                        <div className="h-cap" style={{ marginBottom: 8 }}>
                          {r.product.title}
                        </div>
                        <div className="diff" style={{ marginTop: 0 }}>
                          <div className="f">
                            <span className="s">{r.product.note.split("　")[0]}</span>
                            <span>{r.product.note.split("　")[1] ?? ""}</span>
                          </div>
                          {r.product.lines.map((l, i) => (
                            <div key={i} className="l">
                              <span className="ln">{l.no}</span>
                              {l.text}
                            </div>
                          ))}
                        </div>
                      </div>
                      <div>
                        <div className="h-cap" style={{ marginBottom: 8 }}>
                          {r.source.title}
                        </div>
                        <div className="diff" style={{ marginTop: 0 }}>
                          <div className="f">
                            <span className="s">{r.source.note.split("　")[0]}</span>
                            <span>{r.source.note.split("　")[1] ?? ""}</span>
                          </div>
                          {r.source.lines.map((l, i) => (
                            <div key={i} className="l">
                              <span className="ln">{l.no}</span>
                              {l.text}
                            </div>
                          ))}
                        </div>
                      </div>
                  </div>



                  <div className="artifact" style={{ maxWidth: 660 }}>
                    <div className="artifact-h">
                      <Icon name="pen" size="sm" />
                      <span>{t("review.mustWriteReject")}</span>
                      <span className="nm">{t("review.prefilled")}</span>
                    </div>
                    <div className="art-table">
                      {[
                        { k: "哪里不合格", v: what, set: setWhat, ph: "填：哪里不合格（不带理由的打回算她的失职）" },
                        { k: "期望是什么", v: expect, set: setExpect, ph: "填：期望怎么改、补什么" },
                        { k: "多久内重交", v: deadline, set: setDeadline, ph: "如 15 分钟" },
                      ].map((f) => (
                        <div className="art-row rev-row" key={f.k}>
                          <span className="no rev-k">{f.k}</span>
                          <textarea
                            className="rev-field"
                            value={f.v}
                            onChange={(e) => f.set(e.target.value)}
                            placeholder={f.ph}
                            rows={f.k === "多久内重交" ? 1 : 2}
                          />
                        </div>
                      ))}
                      <div className="art-foot">
                        <span>{t("review.rejectNoReason")}</span>
                        <span style={{ marginLeft: "auto" }}>{t("review.rejectRoundN", { n: job.rejections + 1 })}</span>
                      </div>
                    </div>
                  </div>
                </div>

              </div>

            </div>
          </div>

        </main>

        <aside className="right" style={{ width: 360 }}>
          {/* 2026-11-25：这张单已经收下（归档 / 撤销）就不再摆动作，只留一句交代。 */}
          {settled && <div className="sf-result ok" style={{ margin: "12px 0" }}>{t("seal.doneNote")}</div>}
          {!settled && (
          <div className="right-scroll">
            <div className="panel-h">
              <div className="l">
                <span className="t">{job.action === "none" ? t("review.lynxVerifying") : t("review.yourCall")}</span>
                <span className="n">{job.id}</span>
              </div>
              <span className="cap">
                第 {job.rejections + 1} 轮 / 共 {job.rejectLimit} 轮
              </span>
            </div>

            <div className="sealcard" style={{ marginTop: 2 }}>
              <div className="sealcard-h">
                <span className="k">{job.action === "none" ? t("review.notYourTodo") : t("review.awaitYou")}</span>
                <span className="mono" style={{ fontSize: "var(--fs-label)", color: "var(--ink-4)" }}>
                  {fmtTime(job.at)}
                </span>
              </div>
              <div className="sealcard-body">
                <SealGlyph big />
                <div className="sealcard-text">
                  <div className="who">
                    <b>{job.member ?? t("review.byLynn")}</b> {t("review.submitBy", { role: job.memberRole ?? t("review.dispatchRole") })}
                  </div>
                  <div className="ask">{t("review.canAccept")}</div>
                </div>
              </div>

              {ac.length > 0 && (
                <div className="accept">
                  <div className="k">{t("review.verifyingBody", { n: ac.length })}</div>
                  <ul>
                    {ac.map((c, i) => {
                      const ref = job.evidence[i]?.ref;
                      return (
                        <li key={i} className={c.ok ? "ok" : "bad"}>
                          <button
                            type="button"
                            className="ac-link"
                            disabled={!ref}
                            title={ref ? t("review.openRef", { ref }) : t("review.noOpenableFile")}
                            onClick={() => {
                              if (ref) onPreview?.(job.id, ref);
                            }}
                          >
                            <Icon name={c.ok ? "check" : "warn"} size="sm" />
                            <span>{c.text}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              <div className="seal-actions" style={{ flexDirection: "column" }}>
                <button type="button" className="btn btn-accept" onClick={onApprove}>
                  <Icon name="check" size="sm" /> 验收归档
                </button>
                <button
                  type="button"
                  className="btn btn-reject"
                  disabled={!canReject || rejecting}
                  style={{ justifyContent: "space-between", padding: "8px 12px" }}
                  onClick={() => {
                    if (!canReject || rejecting) return;
                    // 不点击即报成功：等 onReject 的真实结果——null 才亮"已打回"，
                    // 失败原因落下方红条，三要素一个字都不清
                    setSent(false);
                    setRejectErr(null);
                    setRejecting(true);
                    void onReject({ what: what.trim(), expect: expect.trim(), deadline: deadline.trim() })
                      .then((err) => {
                        if (err) setRejectErr(err);
                        else setSent(true);
                      })
                      .catch((e) => setRejectErr(e instanceof Error ? e.message : String(e)))
                      .finally(() => setRejecting(false));
                  }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <Icon name="undo" size="sm" /> 打回重做
                  </span>
                  <span className="mono" style={{ fontSize: "var(--fs-label)", color: "var(--ink-3)" }}>
                    {rejecting ? "打回中…" : canReject ? "理由已填好" : "三要素必填"}
                  </span>
                </button>
              </div>

              <div className="rounds">
                <span>{t("review.rejectRounds")}</span>
                {Array.from({ length: job.rejectLimit }, (_, i) => (
                  <span key={i} className={`sq${i < job.rejections ? " on" : ""}`} />
                ))}
                <span style={{ marginLeft: "auto" }}>{t("review.rejectLimitNote", { n: job.rejectLimit })}</span>
              </div>
            </div>

            {sent && <div className="sf-result ok" style={{ margin: "0 0 12px" }}>{t("review.rejected")}</div>}
            {rejectErr && (
              <div className="sf-result bad" style={{ margin: "0 0 12px" }}>
                {t("review.rejectFailed", { err: rejectErr })}
              </div>
            )}
          </div>
          )}
        </aside>
      </div>
    </div>
  );
}

/** 把真实工单装配成审查台需要的形状（没有的字段就留空，不编造内容） */
export function reviewOf(job: DeskJob, t: TFn) {
  const ev = job.evidence.filter((e) => e.level !== "pending");
  return {
    product: {
      title: t("review.productTitle", { who: job.member ?? t("review.member") }),
      note: t("review.conclusionNote", { text: job.report?.conclusion ?? job.statusNote }),
      lines: ev.map((e, i) => ({
        no: String(i + 1),
        text: `${e.verified ? "✓" : "?"} ${e.title} — ${e.ref ?? e.detail}`,
      })),
    },
    source: {
      title: t("review.evidenceIndex"),
      note: t("review.evidenceNote", { n: ev.length }),
      lines: job.evidence.map((e) => ({ no: e.verified ? "✓" : e.level === "warn" ? "!" : "—", text: e.detail })),
    },
    reject: job.rejectDraft ?? { what: "", expect: "", deadline: t("review.defaultDeadline") },
    report: job.report ?? { conclusion: "", evidence: "", unfinished: "", decision: "" },
    ac: ev.map((e) => ({ ok: !!e.verified, text: e.title })),
  };
}

// 上下文容量卡（2026-11-21）
// 目的：一个任务「上下文与 token 消耗在哪里」——顶栏一枚图标，点开是一张分类占比卡。
//
// 设计纪律：
//  · 卡片是只读测量，不改任何内核状态；数据全部来自快照里的 capacity 字段。
//  · 窗口占用（percent/used）和构成（估算）分开：前者是"此刻装进模型多少"，
//    后者是"这堆东西大致各占多少"，界面对估算一律标「≈」，不冒充计费。
//  · 成员是"本单累计吞吐"（含命中缓存输入），与窗口占用是两回事，单列一节，
//    并在标题下写明口径（风铃按整个会话算，成员按本单算），避免和服务商后台对不上时误解。
//  · 没有数据就如实显示「未知」/空态，绝不画假的 0。
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT } from "../i18n";
import { Icon } from "./Icon";
import { fmtTokens } from "../desk/model";
import type { ContextCapacity } from "../../shared/contract";

type Cat = { key: string; cls: string; label: string; tokens: number };

/**
 * 构成分类：只取估算到的、>0 的项；百分比按"估算总和"归一（不是按窗口），
 * 因为窗口占用可能是未知（压缩后首条回复前），而构成本身始终能算。
 */
function categories(cap: ContextCapacity, t: ReturnType<typeof useT>): Cat[] {
  // cls 写成字面量（不拼字符串）：design lint 靠源码里出现类名判断"没用的类"
  const list: Cat[] = [
    { key: "system", cls: "ctxcap-system", label: t("ctxcap.catSystem"), tokens: cap.systemTokens },
    { key: "tools", cls: "ctxcap-tools", label: t("ctxcap.catTools"), tokens: cap.toolTokens },
    { key: "mcp", cls: "ctxcap-mcp", label: t("ctxcap.catMcp"), tokens: cap.mcpTokens },
    { key: "skill", cls: "ctxcap-skill", label: t("ctxcap.catSkill"), tokens: cap.skillTokens },
    { key: "message", cls: "ctxcap-message", label: t("ctxcap.catMessage"), tokens: cap.messageTokens },
    { key: "other", cls: "ctxcap-other", label: t("ctxcap.catOther"), tokens: cap.otherTokens },
  ];
  return list.filter((c) => c.tokens > 0).sort((a, b) => b.tokens - a.tokens);
}

export function ContextCapacityCard({
  capacity,
  side = "bottom",
}: {
  capacity: ContextCapacity;
  side?: "top" | "bottom";
}) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const t = useT();

  useLayoutEffect(() => {
    if (!open || !btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    const width = 320;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    const top = side === "top" ? r.top - 8 : r.bottom + 8;
    setPos({ top, left });
  }, [open, side]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const tg = e.target as Node;
      if (btnRef.current?.contains(tg) || popRef.current?.contains(tg)) return;
      setOpen(false);
    };
    const close = () => setOpen(false);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const cats = categories(capacity, t);
  const estSum = cats.reduce((s, c) => s + c.tokens, 0);
  const pct = (n: number) => (estSum > 0 ? Math.round((n / estSum) * 1000) / 10 : 0);
  const ctxLabel =
    capacity.percent == null
      ? t("ctxcap.unknown")
      : `${fmtTokens(capacity.used ?? 0)}/${fmtTokens(capacity.window)}(${capacity.percent.toFixed(1)}%)`;

  return (
    <div className="ctxcap">
      <button
        type="button"
        className="usage-meter-btn"
        ref={btnRef}
        onClick={() => setOpen((v) => !v)}
        title={t("ctxcap.open")}
        aria-expanded={open}
        aria-label={t("ctxcap.open")}
      >
        <Icon name="layers" size="sm" />
      </button>
      {open &&
        createPortal(
          <div
            ref={popRef}
            className={`usage-pop ctxcap-pop side-${side}`}
            style={{ top: pos.top, left: pos.left }}
            role="dialog"
            aria-label={t("ctxcap.title")}
          >
            <div className="usage-pop-head">{t("ctxcap.title")}</div>
            <div className="ctxcap-body">
              <div className="ctxcap-headline">
                <span className="ctxcap-big mono">{ctxLabel}</span>
              </div>

              <div className="ctxcap-sec-title">
                {t("ctxcap.breakdown")}
                {capacity.toolCount > 0 && (
                  <span className="ctxcap-sub">{" · "}{t("ctxcap.toolCount", { n: capacity.toolCount })}</span>
                )}
              </div>
              {cats.length === 0 ? (
                <div className="ctxcap-empty">{t("ctxcap.unknown")}</div>
              ) : (
                <div className="ctxcap-bars">
                  {cats.map((c) => (
                    <div className="ctxcap-bar-row" key={c.key}>
                      <span className="ctxcap-bar-lab">{c.label}</span>
                      <span className="ctxcap-bar-track">
                        <i className={`ctxcap-bar-fill ${c.cls}`} style={{ width: `${pct(c.tokens)}%` }} />
                      </span>
                      <span className="ctxcap-bar-val mono">{pct(c.tokens)}%</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="ctxcap-note">{t("ctxcap.estimatedNote")}</div>

              <div className="ctxcap-rule" />

              <div className="ctxcap-sec-title">{t("ctxcap.membersTitle")}</div>
              <div className="ctxcap-row">
                <span className="ctxcap-k">{t("ctxcap.lynnTokens")}</span>
                <span className="ctxcap-v mono">{fmtTokens(capacity.lynnTotal)}</span>
              </div>
              <div className="ctxcap-row">
                <span className="ctxcap-k">{t("ctxcap.memberTokens")}</span>
                <span className="ctxcap-v mono">{fmtTokens(capacity.memberTotal)}</span>
              </div>
              <div className="ctxcap-row ctxcap-grand">
                <span className="ctxcap-k">{t("ctxcap.grandTokens")}</span>
                <span className="ctxcap-v mono">{fmtTokens(capacity.grandTotal)}</span>
              </div>
              {capacity.memberHasData ? (
                <div className="ctxcap-members">
                  {capacity.members
                    .filter((m) => m.tokens > 0)
                    .sort((a, b) => b.tokens - a.tokens)
                    .map((m, i) => (
                      <div className="ctxcap-member-row" key={`${m.teamId}::${m.name}::${i}`}>
                        <span className="ctxcap-member-name">{m.name}</span>
                        <span className="ctxcap-member-tok mono">{fmtTokens(m.tokens)}</span>
                        {m.hitRate != null ? (
                          <span className="ctxcap-member-hit">{m.hitRate.toFixed(0)}%</span>
                        ) : m.tokens > 0 && !m.cacheReported ? (
                          /* 端点没报缓存：命中率「—」，不显示假 0% */
                          <span className="ctxcap-member-hit unreported" title={t("usage.hitUnreported")}>—</span>
                        ) : null}
                      </div>
                    ))}
                </div>
              ) : (
                <div className="ctxcap-empty">{t("ctxcap.noMembers")}</div>
              )}
              <div className="ctxcap-note">{t("ctxcap.memberNote")}</div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

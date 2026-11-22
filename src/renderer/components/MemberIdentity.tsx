import { useEffect, useState } from "react";
import type { RpcContracts } from "../../shared/contract";
import { useT } from "../i18n";
import { RichText } from "./RichText";
import { MemberAvatar } from "../desk/MemberAvatar";

/**
 * 成员「角色与提示词」查看（2026-11-20）。
 *
 * 用户原话：*"可以查看每个成员的提示词角色身份词这些，了解这些角色创建的是否符合要求。"*
 *
 * 所以这里回答三个问题，顺序就是用户想的顺序：
 *  1. **这个岗位名会被当成哪个注册角色**（declared / inferred / fallback 三态如实标）；
 *  2. **他会拿到哪份岗位模板**（或"没有模板，走档案正文"——fallback 必须说出来）；
 *  3. **他实际收到的身份段落**：目标 / 边界 / 升级条件 / 岗位说明，外加工具与模型。
 *
 * 只读：改岗位仍走卡片上的「改岗位」。
 */

type Detail = RpcContracts["team.member.detail"]["result"];

export function MemberIdentity({
  teamId,
  name,
  avatarId,
  onClose,
}: {
  teamId: string;
  name: string;
  avatarId?: string;
  onClose: () => void;
}) {
  const t = useT();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    void window.lynn
      .rpc("team.member.detail", { teamId, name })
      .then((r) => {
        if (!alive) return;
        if (!r.ok) {
          setError(r.error ?? t("team.identityFailed"));
          return;
        }
        setDetail(r);
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [teamId, name, t]);

  const profile = detail?.profile;
  const role = detail?.resolvedRole;
  const sourceLabel =
    role?.source === "declared"
      ? t("team.roleDeclared")
      : role?.source === "inferred"
        ? t("team.roleInferred")
        : t("team.roleFallback");

  return (
    <div className="tm-sheet" role="region" aria-label={t("team.identity")}>
      <div className="tm-sheet-h">
        <MemberAvatar name={name} avatarId={avatarId} size={28} />
        <b>{name}</b>
        <span className="tm-sheet-cap">{t("team.identity")}</span>
        <button type="button" className="sf-btn" onClick={onClose}>
          {t("common.close")}
        </button>
      </div>

      {error && <div className="sf-result bad">{error}</div>}
      {!detail && !error && <p className="sf-empty">{t("team.identityLoading")}</p>}

      {detail && profile && (
        <div className="tm-sheet-body">
          <div className="tm-kv">
            <span className="k">{t("team.resolvedRole")}</span>
            <span className="v">
              <b>{role?.name ?? profile.role}</b>
              <span className="mono">{role?.roleId ?? "—"}</span>
              {role?.source === "fallback" && <span className="sf-badge warn">{t("team.roleFallbackBadge")}</span>}
              {role?.mixed && <span className="sf-badge warn">{t("team.roleMixed")}</span>}
            </span>
          </div>
          <div className="tm-kv">
            <span className="k">{t("team.roleSource")}</span>
            <span className="v">
              {sourceLabel}
              {role?.source === "inferred" ? t("team.roleConfidence", { p: Math.round((role.confidence ?? 0) * 100) }) : ""}
              {role?.domains?.length ? ` · ${role.domains.join(" / ")}` : ""}
            </span>
          </div>
          <div className="tm-kv">
            <span className="k">{t("team.roleTemplate")}</span>
            <span className="v mono">{role?.template ?? t("team.roleTemplateNone")}</span>
          </div>
          <div className="tm-kv">
            <span className="k">{t("team.goal")}</span>
            <span className="v">{profile.goal || t("team.goalEmpty")}</span>
          </div>
          <div className="tm-kv">
            <span className="k">{t("team.boundaries")}</span>
            <span className="v">
              {profile.boundaries.length ? (
                <ul className="tm-list">
                  {profile.boundaries.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              ) : (
                t("team.boundariesEmpty")
              )}
            </span>
          </div>
          <div className="tm-kv">
            <span className="k">{t("team.escalate")}</span>
            <span className="v">{profile.escalateWhen || "—"}</span>
          </div>
          <div className="tm-kv">
            <span className="k">{t("team.toolsLabel")}</span>
            <span className="v mono">{profile.tools.length ? profile.tools.join(" · ") : t("team.noTools")}</span>
          </div>
          <div className="tm-kv">
            <span className="k">{t("team.modelLimits")}</span>
            <span className="v mono">
              {profile.model} · {t("team.limits", {
                turns: profile.limits.maxTurns,
                budget: profile.limits.budgetTokens,
                minutes: profile.limits.wallClockMin,
              })}
            </span>
          </div>
          <div className="tm-kv">
            <span className="k">{t("team.outputContract")}</span>
            <span className="v">
              {profile.outputContract.deliverable}
              <br />
              <span className="mono">{profile.outputContract.evidence.join(" · ")}</span>
              <br />
              <span className="mono">{profile.outputContract.acceptance.join(" · ")}</span>
            </span>
          </div>

          <div className="tm-prompt">
            <div className="tm-prompt-h">{t("team.promptBody")}</div>
            {profile.body.trim() ? <RichText text={profile.body} /> : <p className="sf-empty">{t("team.promptEmpty")}</p>}
          </div>
        </div>
      )}
    </div>
  );
}

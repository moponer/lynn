import { useState } from "react";
import { useT } from "../i18n";
import type { ModelConfigView, PermissionMode } from "../../shared/contract";
import { Icon } from "../components/Icon";
import { WindowControls } from "../components/WindowControls";
import { THEMES, type ThemeId, type ThemeMode } from "./theme";

/**
 * 造铃向导（规范 §5 场景 3 / 计划书 §2.2）：
 * 主题 → 形象 → 模型 → 能力，四步都可"先用默认，之后再换"。
 * 右侧实时显示"你正在造的那只风铃"：皮 / 形 / 能 / 脑 + 班底。
 */

const STEP_NAMES = ["主题", "形象", "模型", "能力"] as const;

export interface WizardResult {
  theme: ThemeId;
  mode: ThemeMode;
  avatar: boolean;
  provider: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
}

export function Wizard({
  current,
  theme,
  mode,
  onTheme,
  onDone,
  onSkip,
}: {
  current: ModelConfigView;
  theme: ThemeId;
  mode: ThemeMode;
  onTheme: (id: ThemeId, mode: ThemeMode) => void;
  onDone: (r: WizardResult) => void;
  /** 先跳过：任何时候都能进主界面（别把人困在引导里） */
  onSkip?: () => void;
}) {
  const t = useT();
  const [step, setStep] = useState(0);
  const [avatar, setAvatar] = useState(true);
  const [provider, setProvider] = useState(current.provider || "DeepSeek");
  const [baseUrl, setBaseUrl] = useState(current.baseUrl || "https://api.deepseek.com/v1");
  const [model, setModel] = useState(current.model || "deepseek-chat");
  const [apiKey, setApiKey] = useState("");

  /** 当前主题对象（变量名不叫 t：会遮住 useT() 返回的翻译函数） */
  const themeDef = THEMES.find((x) => x.id === theme)!;

  const finish = (useDefaults: boolean) => {
    onDone({
      theme,
      mode,
      avatar: useDefaults ? true : avatar,
      provider: provider.trim(),
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      apiKey: apiKey.trim() || undefined,
    });
  };

  return (
    <div className="scene">
      <header className="rail-top">
        <div className="brand">
          <div className="brand-mark">
            <Icon name="bell" />
          </div>
          <div>
            <div className="brand-name">{t("wizard.brand")}</div>
            <div className="brand-sub">Lynn</div>
          </div>
        </div>
        <div className="spacer" />
        <div className="crumbs">
          <span className="seg">{t("wizard.firstRun")}</span>
          <Icon name="chev" size="sm" />
          <span className="cur">
            {t("wizard.stepOf", { i: step + 1, n: STEP_NAMES.length })}
          </span>
        </div>
        <div className="spacer" />
        <span className="mono" style={{ fontSize: "var(--fs-label)", color: "var(--ink-4)" }}>
          {t("wizard.defaultsNote")}
        </span>
        {onSkip && (
          <button className="ghost-btn" onClick={onSkip} title={t("wizard.skipTitle")}>
            {t("wizard.skip")}
          </button>
        )}
        <WindowControls />
      </header>

      <div className="body" style={{ padding: 0 }}>
        <div className="wiz">
          {/* 步骤条复用值台的 .steps 语言（同一个组件、同一套视觉）。
              2026-11-18 之前这里发明了 .step .n / .step-line 两个类名，
              但样式表里从未定义它们 —— 序号继承 body 的 16px，连接线是一个空 span。 */}
          <div className="steps wiz-steps">
            {STEP_NAMES.map((n, i) => {
              const done = i < step;
              const now = i === step;
              return (
                <span key={n} className={`step${done ? " done" : ""}${now ? " now" : ""}`}>
                  <span className="step-mark" aria-hidden="true">
                    {done ? (
                      <Icon name="check" size="xs" />
                    ) : (
                      <span className={`step-dot${done ? " on" : ""}`} />
                    )}
                  </span>
                  <span className="l">
                    <span className="wiz-step-no">{i + 1}</span>
                    {n}
                  </span>
                </span>
              );
            })}
          </div>

          <div className="wiz-body">
            {step === 0 && (
              <>
                <div className="wiz-h1">
                  {t("wizard.themeTitle")}<span>{t("wizard.themeTitleSub")}</span>
                </div>
                <div className="wiz-sub">
                  {t("wizard.themeBody")}
                </div>

                <div className="theme-row">
                  {THEMES.map((x) => {
                    const cc = x[mode];
                    return (
                      <div
                        key={x.id}
                        className={`theme${theme === x.id ? " on" : ""}`}
                        onClick={() => onTheme(x.id, mode)}
                      >
                        <div className="tp" style={{ background: cc.desk }}>
                          <div className="tp-top" style={{ background: cc.sheet, opacity: 0.14 }} />
                          <div className="tp-side" style={{ background: cc.desk, opacity: 0.9 }} />
                          <div className="tp-sheet" style={{ background: cc.sheet }} />
                          <div className="tp-line" style={{ background: cc.blue, width: 62 }} />
                          <div className="tp-line" style={{ background: cc.blue, width: 40, opacity: 0.55, top: 46 }} />
                          <div className="tp-box" style={{ background: cc.seal, opacity: 0.9 }} />
                          <div className="tp-dot" style={{ background: cc.brass }} />
                        </div>
                        <div className="theme-name">
                          <span className="t">{x.name}</span>
                        </div>
                        <div className="theme-desc">{x.hint}</div>
                        <div className="swatches">
                          <i style={{ background: cc.desk }} />
                          <i style={{ background: cc.blue }} />
                          <i style={{ background: cc.seal }} />
                          <i style={{ background: cc.brass }} />
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="sf-modes" style={{ marginTop: 14 }}>
                  <button className={`sf-btn${mode === "dark" ? " primary" : ""}`} onClick={() => onTheme(theme, "dark")}>
                    {t("wizard.dark")}
                  </button>
                  <button className={`sf-btn${mode === "light" ? " primary" : ""}`} onClick={() => onTheme(theme, "light")}>
                    {t("wizard.light")}
                  </button>
                  <span className="sf-note" style={{ marginLeft: 6 }}>
                    {t("wizard.themeSemantics")}
                  </span>
                </div>
              </>
            )}

            {step === 1 && (
              <>
                <div className="wiz-h1">
                  {t("wizard.avatarTitle")}<span>{t("wizard.avatarTitleSub")}</span>
                </div>
                <div className="wiz-sub">{t("wizard.avatarBody")}</div>

                <div className="wiz-avatar">
                  <div className="wiz-avatar-figure" aria-hidden="true">
                    <svg viewBox="0 0 120 160">
                      <circle cx="60" cy="52" r="26" fill="var(--sheet-3)" />
                      <path d="M20 160c0-28 18-44 40-44s40 16 40 44z" fill="var(--sheet-3)" />
                      <circle cx="86" cy="30" r="5" fill="var(--blue)" />
                    </svg>
                  </div>
                  <div className="wiz-avatar-text">
                    <div className="t">{t("wizard.avatarCardTitle")}</div>
                    <p>{t("wizard.avatarCardBody")}</p>
                    <div className="sf-modes">
                      <button className={`sf-btn${avatar ? " primary" : ""}`} onClick={() => setAvatar(true)}>
                        {t("wizard.installAvatar")}
                      </button>
                      <button className={`sf-btn${!avatar ? " primary" : ""}`} onClick={() => setAvatar(false)}>
                        {t("wizard.skipAvatar")}
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}

            {step === 2 && (
              <>
                <div className="wiz-h1">
                  {t("wizard.modelTitle")}<span>{t("wizard.modelTitleSub")}</span>
                </div>
                <div className="wiz-sub">{t("wizard.modelBody")}</div>

                <div className="wiz-form">
                  <label className="sf-field">
                    <span className="sf-label">{t("wizard.provider")}</span>
                    <input className="sf-input" value={provider} onChange={(e) => setProvider(e.target.value)} />
                  </label>
                  <label className="sf-field">
                    <span className="sf-label">Base URL</span>
                    <input className="sf-input" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
                  </label>
                  <label className="sf-field">
                    <span className="sf-label">{t("wizard.model")}</span>
                    <input className="sf-input" value={model} onChange={(e) => setModel(e.target.value)} />
                  </label>
                  <label className="sf-field">
                    <span className="sf-label">API Key</span>
                    <input
                      className="sf-input"
                      type="password"
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={current.apiKeySet ? t("wizard.keySaved") : "sk-…"}
                    />
                    <small className="sf-hint">{t("wizard.keyHint")}</small>
                  </label>
                </div>
              </>
            )}

            {step === 3 && (
              <>
                <div className="wiz-h1">
                  {t("wizard.capTitle")}<span>{t("wizard.capTitleSub")}</span>
                </div>
                <div className="wiz-sub">{t("wizard.capBody")}</div>

                <div className="wiz-caps">
                  <div className="wiz-cap">
                    <div className="wc-h">
                      <span className="t">{t("wizard.tools")}</span>
                      <span className="mono">{t("wizard.toolsMeta")}</span>
                    </div>
                    <div className="wc-d">{t("wizard.toolsBody")}</div>
                  </div>
                  <div className="wiz-cap">
                    <div className="wc-h">
                      <span className="t">{t("wizard.members")}</span>
                      <span className="mono">{t("wizard.membersMeta")}</span>
                    </div>
                    <div className="wc-d">{t("wizard.membersBody")}</div>
                  </div>
                  <div className="wiz-cap">
                    <div className="wc-h">
                      <span className="t">{t("wizard.missing")}</span>
                      <span className="mono">{t("wizard.missingMeta")}</span>
                    </div>
                    <div className="wc-d">{t("wizard.missingBody")}</div>
                  </div>
                </div>
              </>
            )}

            <div className="wiz-actions">
              {step > 0 && (
                <button className="sf-btn" onClick={() => setStep((s) => s - 1)}>
                  {t("wizard.prev")}
                </button>
              )}
              {step < STEP_NAMES.length - 1 ? (
                <>
                  <button
                    type="button"
                    className="btn btn-accept"
                    style={{ flex: "none", padding: "10px 26px", fontSize: "var(--fs-body)" }}
                    onClick={() => setStep((s) => s + 1)}
                  >
                    {t("wizard.next", { name: STEP_NAMES[step + 1] })}
                  </button>
                  <button className="ghost-btn" style={{ padding: "9px 16px", fontSize: "var(--fs-meta)" }} onClick={() => finish(true)}>
                    {t("wizard.useDefaults")}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-accept"
                    style={{ flex: "none", padding: "10px 26px", fontSize: "var(--fs-body)" }}
                    onClick={() => finish(false)}
                  >
                    {t("wizard.start")}
                  </button>
                  <button className="ghost-btn" style={{ padding: "9px 16px", fontSize: "var(--fs-meta)" }} onClick={() => finish(true)}>
                    {t("wizard.keepDefaults")}
                  </button>
                </>
              )}
              <span className="sf-hint">{t("wizard.threeMinutes")}</span>
            </div>
          </div>
        </div>

        <aside className="right" style={{ width: 412 }}>
          <div className="right-scroll" style={{ padding: "22px 18px" }}>
            <div className="h-cap" style={{ marginBottom: 14 }}>
              {t("wizard.sideTitle")}
            </div>

            <div className="idcard">
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <div className="brand-mark" style={{ width: 52, height: 52, borderRadius: 8 }}>
                  <Icon name="bell" size="lg" />
                </div>
                <div>
                  <div className="id-name">{t("wizard.name")}</div>
                  <div className="id-sub">{t("wizard.nameFixed")}</div>
                </div>
              </div>

              <div className="idgrid">
                <div className="idtile">
                  <div className="k">
                    <Icon name="layers" size="sm" />
                    <span>{t("wizard.tileSkin")}</span>
                  </div>
                  <div className="v">{themeDef.name}</div>
                  <div className="d">{t("wizard.skinDesc", { mode: mode === "dark" ? t("wizard.dark") : t("wizard.light") })}</div>
                </div>
                <div className="idtile">
                  <div className="k">
                    <Icon name="eye" size="sm" />
                    <span>{t("wizard.tileForm")}</span>
                  </div>
                  <div className="v">{avatar ? t("wizard.formDefault") : t("wizard.formOff")}</div>
                  <div className="d">{t("wizard.formDesc")}</div>
                </div>
                <div className="idtile">
                  <div className="k">
                    <Icon name="pkg" size="sm" />
                    <span>{t("wizard.tilePower")}</span>
                  </div>
                  <div className="v">{t("wizard.powerValue")}</div>
                  <div className="d">{t("wizard.powerDesc")}</div>
                </div>
                <div className="idtile">
                  <div className="k">
                    <Icon name="brain" size="sm" />
                    <span>{t("wizard.tileBrain")}</span>
                  </div>
                  <div className="v">{apiKey.trim() || current.apiKeySet ? model : t("wizard.brainNotYet")}</div>
                  <div className="d">{provider}</div>
                </div>
              </div>

              <ul className="give-list">
                <li>
                  <Icon name="check" size="sm" />
                  <span>
                    {t("wizard.giveCrew")}<b>{t("wizard.giveCrewB")}</b>{t("wizard.giveCrewBody")}
                  </span>
                </li>
                <li>
                  <Icon name="check" size="sm" />
                  <span>
                    {t("wizard.giveKeep")}<b>{t("wizard.giveKeepB")}</b>{t("wizard.giveKeepBody")}
                  </span>
                </li>
                <li>
                  <Icon name="check" size="sm" />
                  <span>
                    {t("wizard.giveSafe")}<b>{t("wizard.giveSafeB")}</b>{t("wizard.giveSafeBody")}
                  </span>
                </li>
              </ul>
            </div>

            <div className="note">
              <Icon name="lock" size="sm" />
              {t("wizard.privateNote")}
            </div>

            <div className="wiz-cant">
              <div className="h-cap" style={{ color: "var(--seal)", marginBottom: 7 }}>
                {t("wizard.cantTitle")}
              </div>
              <div className="wiz-cant-text">
                {t("wizard.cantBody")}
              </div>
            </div>

            <div style={{ marginTop: 12 }}>
              <div className="h-cap" style={{ marginBottom: 9 }}>
                {t("wizard.afterTitle")}
              </div>
              <div className="wiz-after">
                <div className="idtile">
                  <div className="k">
                    <Icon name="list" size="sm" />
                    <span>{t("wizard.afterBoard")}</span>
                  </div>
                  <div className="d" style={{ marginTop: 5 }}>
                    {t("wizard.afterBoardBody")}
                  </div>
                </div>
                <div className="idtile">
                  <div className="k">
                    <Icon name="users" size="sm" />
                    <span>{t("wizard.afterRoster")}</span>
                  </div>
                  <div className="d" style={{ marginTop: 5 }}>
                    {t("wizard.afterRosterBody")}
                  </div>
                </div>
                <div className="idtile">
                  <div className="k">
                    <Icon name="target" size="sm" />
                    <span>{t("wizard.afterResult")}</span>
                  </div>
                  <div className="d" style={{ marginTop: 5 }}>
                    {t("wizard.afterResultBody")}
                  </div>
                </div>
                <div className="idtile">
                  <div className="k">
                    <Icon name="shield" size="sm" />
                    <span>{t("wizard.afterPerm")}</span>
                  </div>
                  <div className="d" style={{ marginTop: 5 }}>
                    {t("wizard.afterPermBody")}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

/** 造铃完成后的权限档位默认值（首启不吓人：询问） */
export const DEFAULT_PERMISSION: PermissionMode = "ask";

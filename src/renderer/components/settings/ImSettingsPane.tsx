import { useEffect, useState } from "react";
import { ChannelIcon } from "../../components/ChannelIcon";
import { useT } from "../../i18n";

/**
 * IM 渠道设置页（2026-11-18 P14-2）。
 *
 * 为什么单独一个组件而不是塞进 `SettingsModal`：
 * 那个文件已经 2,814 行，再加一块会让维护更难。这里只依赖两个 RPC，
 * 边界干净。
 *
 * ## 安全设计（这是重点）
 *
 * **appSecret 走 safeStorage 加密落盘**，与模型 API Key 同一套路径：
 *  - 前端只传明文一次（用户点保存时）；
 *  - 内核立刻加密存盘，之后**只回传"已配置"标记，不回传明文**；
 *  - 界面上永远看不到已存的 secret，只能覆盖写。
 *
 * 这是"凭据只经内核注入，不下发渲染层"（项目既有约定）的具体落实。
 *
 * ## 白名单是必填的
 *
 * 飞书消息来自陌生人，而 Lynn 的成员有文件与命令权限。
 * 白名单为空时**渠道拒绝启动**——所以这里必须让用户填，不能留空就点保存。
 */
interface ImStatus {
  bridgeEnabled: boolean;
  feishu: {
    appId: string;
    /** 只回传"有没有配过"，不回传明文 */
    secretSet: boolean;
    allowOpenIds: string[];
    allowGroup: boolean;
    enabled: boolean;
    /** 见过的发送者（P18-2）：被白名单拒掉的也在，最有用 */
    seenSenders: { openId: string; chatType: string; at: string; inAllowList: boolean }[];
  } | null;
}

export function ImSettingsPane() {
  const t = useT();
  const [status, setStatus] = useState<ImStatus | null>(null);
  const [appId, setAppId] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [allowOpenIds, setAllowOpenIds] = useState("");
  const [allowGroup, setAllowGroup] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);


  const load = async () => {
    try {
      const r = await window.lynn.rpc("im.status");
      setStatus(r);
      if (r.feishu) {
        setAppId(r.feishu.appId);
        setAllowOpenIds(r.feishu.allowOpenIds.join("\n"));
        setAllowGroup(r.feishu.allowGroup);
        setEnabled(r.feishu.enabled);
      }
    } catch {
      setStatus({ bridgeEnabled: false, feishu: null });
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const ids = allowOpenIds
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const r = await window.lynn.rpc("im.saveFeishu", {
        appId: appId.trim(),
        // 空字符串 = 不修改已存的 secret（用户只改别的字段时不必重输）
        ...(appSecret.trim() ? { appSecret: appSecret.trim() } : {}),
        allowOpenIds: ids,
        allowGroup,
        enabled,
      });
      if (r.ok) {
        setAppSecret("");
        setMsg({ ok: true, text: t("im.saved") });
        await load();
      } else {
        setMsg({ ok: false, text: r.error ?? t("im.saveFailed") });
      }
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  /** 自检结果（P14-3）：逐步展示，用户不用开终端就知道哪里错了 */
  const [checks, setChecks] = useState<{ label: string; ok: boolean; detail: string }[]>([]);
  /** 自检查出的候选 open_id（P17-1）：点一下填进白名单，不用手抄 */
  const [candidates, setCandidates] = useState<{ openId: string; source: string; maybeBot?: boolean }[]>([]);
  const [probeNotes, setProbeNotes] = useState<string[]>([]);
  const [checking, setChecking] = useState(false);
  const runCheck = async () => {
    setChecking(true);
    setChecks([]);
    setCandidates([]);
    setProbeNotes([]);
    try {
      const r = await window.lynn.rpc("im.checkFeishu", {
        ...(appId.trim() ? { appId: appId.trim() } : {}),
        ...(appSecret.trim() ? { appSecret: appSecret.trim() } : {}),
      });
      setChecks(r.steps ?? []);
      setCandidates(r.candidates ?? []);
      setProbeNotes(r.notes ?? []);
    } catch (e) {
      setChecks([{ label: t("im.checkFailed"), ok: false, detail: e instanceof Error ? e.message : String(e) }]);
    } finally {
      setChecking(false);
    }
  };

  /** 其余国内渠道（P19-2）：共用一套表单，channel 决定写哪一格 */
  const [simple, setSimple] = useState<
    { channel: "dingtalk" | "qq" | "wecom" | "weixin"; primary: string; secret: string; enabled: boolean; ownerUserId: string; busy: boolean; msg: string }[]
  >(
    (["dingtalk", "qq", "wecom", "weixin"] as const).map((c) => ({
      channel: c,
      primary: "",
      secret: "",
      enabled: false,
      ownerUserId: "",
      busy: false,
      msg: "",
    })),
  );
  useEffect(() => {
    void (async () => {
      try {
        const r = await window.lynn.rpc("im.statusSimple");
        setSimple((prev) =>
          prev.map((s) => {
            const got = r.channels.find((c) => c.channel === s.channel);
            return got
              ? {
                  ...s,
                  primary: got.primary,
                  enabled: got.enabled,
                  ownerUserId: got.ownerUserId ?? "",
                }
              : s;
          }),
        );
      } catch {
        /* 读不到就保持默认空表单 */
      }
    })();
  }, []);

  const CHANNEL_LABEL: Record<string, string> = {
    dingtalk: t("im.dingtalk"),
    qq: t("im.qq"),
    wecom: t("im.wecom"),
    weixin: t("im.weixin"),
  };

  const saveSimple = async (idx: number) => {
    const s = simple[idx]!;
    setSimple((prev) => prev.map((x, i) => (i === idx ? { ...x, busy: true, msg: "" } : x)));
    try {
      const r = await window.lynn.rpc("im.saveSimple", {
        channel: s.channel,
        primary: s.primary.trim(),
        ...(s.secret.trim() ? { secret: s.secret.trim() } : {}),
        enabled: s.enabled,
        ...(s.ownerUserId.trim() ? { ownerUserId: s.ownerUserId.trim() } : {}),
      });
      setSimple((prev) =>
        prev.map((x, i) =>
          i === idx ? { ...x, busy: false, secret: "", msg: r.ok ? t("im.saved") : (r.error ?? t("im.saveFailed")) } : x,
        ),
      );
    } catch (e) {
      setSimple((prev) =>
        prev.map((x, i) => (i === idx ? { ...x, busy: false, msg: e instanceof Error ? e.message : String(e) } : x)),
      );
    }
  };

  const f = status?.feishu;

  /** 当前选中的渠道 tab。feishu 有富表单；其余四个共用同一套简单表单。 */
  const [activeChannel, setActiveChannel] = useState<"feishu" | "dingtalk" | "qq" | "wecom" | "weixin">("feishu");

  /** 渠道 tab 数据：key / 名字 / 是否已配置（用来在 tab 上打点） */
  const channelTabs = [
    { key: "feishu" as const, label: t("im.feishuTitle"), on: Boolean(f?.enabled) },
    ...(["dingtalk", "qq", "wecom", "weixin"] as const).map((c) => {
      const s = simple.find((x) => x.channel === c);
      return { key: c, label: CHANNEL_LABEL[c], on: Boolean(s?.enabled) };
    }),
  ];

  const activeSimple = simple.find((s) => s.channel === activeChannel);

  return (
    <div className="sf-pane">
      <h3>{t("im.title")}</h3>

      {/* 渠道 tab：一个渠道一屏，不再一铺到底（2026-11-19 用户要求） */}
      <div className="im-tabs" role="tablist" aria-label={t("im.title")}>
        {channelTabs.map((c) => (
          <button
            key={c.key}
            type="button"
            role="tab"
            aria-selected={activeChannel === c.key}
            className={`im-tab${activeChannel === c.key ? " on" : ""}`}
            onClick={() => setActiveChannel(c.key)}
          >
            {/* 品牌图标：五个渠道之前共用一枚通用气泡，只能靠颜色区分（2026-11-22） */}
            <ChannelIcon channel={c.key} size={16} className="im-tab-ic" />
            {c.label}
            <i className={`im-tab-dot${c.on ? " on" : ""}`} aria-hidden="true" />
          </button>
        ))}
      </div>

      {activeChannel === "feishu" ? (
        <div className="sf-group">
          <div className="sf-group-head">
            {/* 分组头也换成品牌图标：tab 是它、标题是它，点进去才对得上 */}
            <span className="im-brand">
              <ChannelIcon channel="feishu" size={20} />
            </span>
            <b>{t("im.feishuTitle")}</b>
            <small>{t("im.feishuHint")}</small>
          </div>

          {/* Notion 的 property list：左标签列固定 168，右控件对齐同一条竖线 */}
          <div className="sf-props">
            <label className="sf-prop">
              <span className="sf-prop-k">{t("im.appId")}</span>
              <input
                className="sf-input"
                value={appId}
                onChange={(e) => setAppId(e.target.value)}
                placeholder="cli_xxxxxxxxxxxxxxxx"
                spellCheck={false}
              />
            </label>

            <label className="sf-prop">
              <span className="sf-prop-k">
                {t("im.appSecret")}
                {f?.secretSet && <span className="badge badge-ok">{t("im.secretSet")}</span>}
              </span>
              <span className="sf-prop-v">
                <input
                  className="sf-input"
                  type="password"
                  value={appSecret}
                  onChange={(e) => setAppSecret(e.target.value)}
                  placeholder={f?.secretSet ? t("im.secretKeep") : t("im.secretPlaceholder")}
                  spellCheck={false}
                  autoComplete="off"
                />
                <small className="sf-hint">{t("im.secretHint")}</small>
              </span>
            </label>

            <label className="sf-prop">
              <span className="sf-prop-k">{t("im.allowList")}</span>
              <span className="sf-prop-v">
                <textarea
                  className="sf-input"
                  rows={3}
                  value={allowOpenIds}
                  onChange={(e) => setAllowOpenIds(e.target.value)}
                  placeholder={"ou_xxxxxxxxxxxxxxxx\nou_yyyyyyyyyyyyyyyy"}
                  spellCheck={false}
                />
                <small className="sf-hint">{t("im.allowListHint")}</small>
              </span>
            </label>

            <div className="sf-prop">
              <span className="sf-prop-k">{t("im.allowGroup")}</span>
              <span className="sf-prop-v">
                <button
                  type="button"
                  role="switch"
                  aria-checked={allowGroup}
                  className={`switch${allowGroup ? " on" : ""}`}
                  onClick={() => setAllowGroup((v) => !v)}
                >
                  <i />
                </button>
              </span>
            </div>

            <div className="sf-prop">
              <span className="sf-prop-k">{t("im.enable")}</span>
              <span className="sf-prop-v">
                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  className={`switch${enabled ? " on" : ""}`}
                  onClick={() => setEnabled((v) => !v)}
                >
                  <i />
                </button>
              </span>
            </div>
          </div>

          <div className="sf-actions">
            <button type="button" className="sf-btn primary" disabled={busy} onClick={() => void save()}>
              {busy ? t("im.saving") : t("im.save")}
            </button>
            <button type="button" className="sf-btn" disabled={checking} onClick={() => void runCheck()}>
              {checking ? t("im.checking") : t("im.check")}
            </button>
          </div>

          {msg && <div className={`sf-result ${msg.ok ? "ok" : "bad"}`}>{msg.text}</div>}

          {(f?.seenSenders ?? []).length > 0 && (
            <div className="sf-list">
              <div className="sf-row">
                <div className="sf-row-main">
                  <b>{t("im.seenTitle")}</b>
                  <small>{t("im.seenHint")}</small>
                </div>
              </div>
              {(f?.seenSenders ?? []).map((s) => (
                <div className="sf-row" key={s.openId}>
                  <div className="sf-row-main">
                    <b>{s.openId}</b>
                    <small>
                      {s.chatType || "?"} · {new Date(s.at).toLocaleString()}
                      {s.inAllowList ? ` · ${t("im.inList")}` : ` · ${t("im.notInList")}`}
                    </small>
                  </div>
                  {!s.inAllowList && (
                    <button
                      type="button"
                      className="sf-btn"
                      onClick={() => {
                        const cur2 = allowOpenIds.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
                        if (!cur2.includes(s.openId)) cur2.push(s.openId);
                        setAllowOpenIds(cur2.join("\n"));
                      }}
                    >
                      {t("im.useThis")}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {candidates.length > 0 && (
            <div className="sf-list">
              <div className="sf-row">
                <div className="sf-row-main">
                  <b>{t("im.candidatesTitle")}</b>
                  <small>{t("im.candidatesHint")}</small>
                </div>
              </div>
              {candidates.map((c) => (
                <div className="sf-row" key={c.openId}>
                  <div className="sf-row-main">
                    <b>{c.openId}</b>
                    <small>
                      {c.source}
                      {c.maybeBot ? ` · ${t("im.maybeBot")}` : ""}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="sf-btn"
                    onClick={() => {
                      const cur2 = allowOpenIds.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
                      if (!cur2.includes(c.openId)) cur2.push(c.openId);
                      setAllowOpenIds(cur2.join("\n"));
                    }}
                  >
                    {t("im.useThis")}
                  </button>
                </div>
              ))}
            </div>
          )}

          {probeNotes.length > 0 && (
            <div className="sf-result">
              {probeNotes.map((n, i) => (
                <div key={i}>{n}</div>
              ))}
            </div>
          )}

          {checks.length > 0 && (
            <div className="sf-list">
              {checks.map((c, i) => (
                <div className="sf-row" key={i}>
                  <div className="sf-row-main">
                    <b>{c.ok ? "✅" : "✖"} {c.label}</b>
                    {c.detail && <small>{c.detail}</small>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : activeSimple ? (
        <div className="sf-group">
          <div className="sf-group-head">
            <span className="im-brand">
              <ChannelIcon channel={activeSimple.channel} size={20} />
            </span>
            <b>{CHANNEL_LABEL[activeSimple.channel]}</b>
            <small>{t("im.simpleHint")}</small>
          </div>
          <div className="sf-props">
            <label className="sf-prop">
              <span className="sf-prop-k">{t("im.primaryLabel")}</span>
              <input
                className="sf-input"
                value={activeSimple.primary}
                onChange={(e) => {
                  const v = e.target.value;
                  setSimple((prev) => prev.map((x) => (x.channel === activeSimple.channel ? { ...x, primary: v } : x)));
                }}
                placeholder={t("im.primaryPlaceholder")}
                spellCheck={false}
              />
            </label>
            <label className="sf-prop">
              <span className="sf-prop-k">{t("im.appSecret")}</span>
              <input
                className="sf-input"
                type="password"
                value={activeSimple.secret}
                onChange={(e) => {
                  const v = e.target.value;
                  setSimple((prev) => prev.map((x) => (x.channel === activeSimple.channel ? { ...x, secret: v } : x)));
                }}
                placeholder={t("im.secretPlaceholder")}
                spellCheck={false}
                autoComplete="off"
              />
            </label>
            {activeSimple.channel === "weixin" && (
              <label className="sf-prop">
                <span className="sf-prop-k">{t("im.ownerLabel")}</span>
                <input
                  className="sf-input"
                  value={activeSimple.ownerUserId}
                  onChange={(e) => {
                    const v = e.target.value;
                    setSimple((prev) => prev.map((x) => (x.channel === activeSimple.channel ? { ...x, ownerUserId: v } : x)));
                  }}
                  placeholder={t("im.ownerPlaceholder")}
                  spellCheck={false}
                />
              </label>
            )}
            <div className="sf-prop">
              <span className="sf-prop-k">{t("im.enable")}</span>
              <span className="sf-prop-v">
                <button
                  type="button"
                  role="switch"
                  aria-checked={activeSimple.enabled}
                  className={`switch${activeSimple.enabled ? " on" : ""}`}
                  onClick={() => {
                    setSimple((prev) => prev.map((x) => (x.channel === activeSimple.channel ? { ...x, enabled: !x.enabled } : x)));
                  }}
                >
                  <i />
                </button>
              </span>
            </div>
          </div>
          <div className="sf-actions">
            <button
              type="button"
              className="sf-btn primary"
              disabled={activeSimple.busy}
              onClick={() => void saveSimple(simple.indexOf(activeSimple))}
            >
              {activeSimple.busy ? t("im.saving") : t("im.save")}
            </button>
            {activeSimple.msg && <small className="sf-hint">{activeSimple.msg}</small>}
          </div>
        </div>
      ) : null}

      {/* 本地端点：不是渠道，是"基础设施"。折叠成一行状态，附一句人话。 */}
      <details className="im-bridge">
        <summary>
          <span className="im-bridge-k">{t("im.bridgeTitle")}</span>
          <span className={`chip${status?.bridgeEnabled ? " ok" : " fact"}`}>
            {status?.bridgeEnabled ? t("im.bridgeOn") : t("im.bridgeOff")}
          </span>
        </summary>
        <p className="sf-hint">{t("im.bridgeExplain")}</p>
        {!status?.bridgeEnabled && <p className="sf-hint">{t("im.bridgeEnvHint")}</p>}
      </details>

      {/* 怎么拿到 open_id：不写这一步用户会卡住 */}
      <details className="im-bridge">
        <summary>
          <span className="im-bridge-k">{t("im.howToTitle")}</span>
        </summary>
        <ol className="sf-about-lines">
          <li>{t("im.howTo1")}</li>
          <li>{t("im.howTo2")}</li>
          <li>{t("im.howTo3")}</li>
          <li>{t("im.howTo4")}</li>
        </ol>
      </details>
    </div>
  );
}

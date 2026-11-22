import { useEffect, useMemo, useState } from "react";
import type { RpcContracts } from "../../shared/contract";
import { useT } from "../i18n";
import { RichText, HighlightedCode } from "./RichText";
import { Icon } from "./Icon";
import { fmtTime } from "../desk/model";

/**
 * 插件详情（2026-11-20）：像看一个 GitHub 仓库那样看一个插件。
 *
 * 三个页签对应三种问题，顺序固定：
 *  概览 —— 这是什么、有哪几个包、README 说什么、每个包开没开；
 *  文件 —— 它由哪些文件组成（只在插件目录内列，state/ 不展示），点开看源码；
 *  版本 —— 改坏了怎么回去（每一版都能一键回滚，当前版也会先归档）。
 *
 * 列表层按名称合并同名包（工具 + 工作台是同一个产品），所以这里以"一组包"为单位；
 * 开关按包落——两个包可以分别启停，界面不替用户做合并假设。
 */

type PluginRow = RpcContracts["plugins.list"]["result"]["plugins"][number];
export interface PluginGroup {
  key: string;
  name: string;
  rows: PluginRow[];
}

/** 同名（去空白）的包合成一组：同一件产品拆成工具/界面两个包时，列表里只该出现一次 */
export function groupPlugins(rows: PluginRow[]): PluginGroup[] {
  const map = new Map<string, PluginGroup>();
  for (const row of rows) {
    const name = (row.name || row.id).trim();
    const hit = map.get(name);
    if (hit) hit.rows.push(row);
    else map.set(name, { key: name, name, rows: [row] });
  }
  return [...map.values()];
}

function MiniSwitch({ on, onToggle, title }: { on: boolean; onToggle: () => void; title?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={title}
      title={title}
      className={`cap-sw${on ? " on" : ""}`}
      onClick={onToggle}
    >
      <i />
    </button>
  );
}

export function PluginDetail({
  group,
  onBack,
  onToggle,
  onChanged,
  onMsg,
}: {
  group: PluginGroup;
  onBack: () => void;
  onToggle: (id: string, enabled: boolean) => void;
  onChanged: () => void;
  onMsg: (text: string, ok: boolean) => void;
}) {
  const t = useT();
  const [tab, setTab] = useState<"overview" | "files" | "versions">("overview");
  const [pkgAt, setPkgAt] = useState(0);
  const pkg = group.rows[Math.min(pkgAt, group.rows.length - 1)];

  const [files, setFiles] = useState<{ path: string; bytes: number }[]>([]);
  const [filesTruncated, setFilesTruncated] = useState(false);
  const [filesErr, setFilesErr] = useState("");
  const [pick, setPick] = useState<string | null>(null);
  const [code, setCode] = useState<{ path: string; text: string; truncated: boolean } | null>(null);
  const [readmes, setReadmes] = useState<Record<string, string | null>>({});
  const [vers, setVers] = useState<{ dir: string; version: string; at: string; bytes: number }[]>([]);
  const [verErr, setVerErr] = useState("");

  /**
   * 换包才重拉文件清单与 README。
   *
   * 不能把 `t`/`useCallback` 放进依赖：`useT()` 每次渲染都是新函数，
   * 回调跟着变 → effect 每次渲染都重跑 → 刚拉到的清单被下一次"清空"覆盖，
   * 界面永远停在"这个包里没有可展示的文件"（2026-11-20 走查实机踩到）。
   */
  useEffect(() => {
    let alive = true;
    setFiles([]);
    setFilesTruncated(false);
    setFilesErr("");
    setPick(null);
    setCode(null);
    void window.lynn.rpc("plugins.files", { id: pkg.id }).then(
      (r) => {
        if (!alive) return;
        if (!r.ok) {
          setFilesErr(r.error ?? t("plugins.filesEmpty"));
          return;
        }
        setFiles(r.files);
        setFilesTruncated(r.truncated === true);
      },
      (err: unknown) => {
        if (alive) setFilesErr(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      alive = false;
    };
  }, [pkg.id]);

  // README 按包缓存（切页签不该重复读盘）；同样只依赖 pkg.id
  useEffect(() => {
    let alive = true;
    setReadmes((prev) => (pkg.id in prev ? prev : { ...prev, [pkg.id]: null }));
    void window.lynn.rpc("plugins.file", { id: pkg.id, path: "README.md" }).then(
      (r) => {
        if (!alive) return;
        setReadmes((prev) => ({ ...prev, [pkg.id]: r.ok && r.text ? r.text : null }));
      },
      () => {
        if (alive) setReadmes((prev) => ({ ...prev, [pkg.id]: null }));
      },
    );
    return () => {
      alive = false;
    };
  }, [pkg.id]);

  useEffect(() => {
    if (tab !== "versions") return;
    setVerErr("");
    void window.lynn
      .rpc("plugins.versions", { id: pkg.id })
      .then((r) => setVers(r.versions ?? []))
      .catch((err: unknown) => setVerErr(err instanceof Error ? err.message : String(err)));
  }, [tab, pkg.id]);

  const openFile = async (path: string) => {
    setPick(path);
    try {
      const r = await window.lynn.rpc("plugins.file", { id: pkg.id, path });
      if (!r.ok) {
        setCode({ path, text: r.error ?? "", truncated: false });
        return;
      }
      setCode({ path, text: r.text ?? "", truncated: r.truncated === true });
    } catch (err) {
      setCode({ path, text: err instanceof Error ? err.message : String(err), truncated: false });
    }
  };

  const caps = useMemo(() => {
    const set = new Set<string>();
    for (const r of group.rows) {
      if (r.theme || r.style) set.add(t("plugins.kindTheme"));
      if ((r.slots?.length ?? 0) > 0 || r.view) set.add(t("plugins.kindView"));
      if (r.tier === "L1") set.add(t("plugins.kindTool"));
      if (r.tier === "L2") set.add(t("plugins.kindCmd"));
      if (r.tier === "U") set.add(t("plugins.kindDeclarative"));
    }
    return [...set];
  }, [group.rows, t]);

  return (
    <div className="plug-detail">
      <div className="plug-detail-h">
        <button type="button" className="sf-btn plug-back" onClick={onBack}>
          <Icon name="back" size="xs" />
          {t("plugins.back")}
        </button>
        <b>{group.name}</b>
        <span className="plug-caps">
          {caps.map((c) => (
            <span className="sf-badge" key={c}>
              {c}
            </span>
          ))}
        </span>
        {group.rows.length > 1 && <span className="plug-cap">{t("plugins.pkgCount", { n: group.rows.length })}</span>}
      </div>

      <div className="plug-tabs" role="tablist">
        {(["overview", "files", "versions"] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            className={`plug-tab${tab === k ? " on" : ""}`}
            onClick={() => setTab(k)}
          >
            {k === "overview" ? t("plugins.tabOverview") : k === "files" ? t("plugins.tabFiles") : t("plugins.tabVersions")}
          </button>
        ))}
      </div>

      {tab === "overview" && (
        <div className="plug-pane">
          <div className="plug-pkgs">
            {group.rows.map((r) => (
              <div className="plug-pkg" key={r.id}>
                <div className="plug-pkg-h">
                  <b>{r.id}</b>
                  <span className="plug-cap mono">v{r.version} · {r.tier}</span>
                  <button
                    type="button"
                    className="sf-btn plug-probe"
                    onClick={() =>
                      void window.lynn
                        .rpc("plugins.probe", { id: r.id })
                        .then((res) => onMsg(t("plugins.probeResult", { id: r.id, detail: res.detail }), res.ok))
                    }
                  >
                    {t("plugins.probe")}
                  </button>
                  <MiniSwitch
                    on={r.enabled}
                    title={r.enabled ? t("plugins.disable") : t("common.enable")}
                    onToggle={() => onToggle(r.id, !r.enabled)}
                  />
                </div>
                <p className="plug-pkg-desc">{r.description || "—"}</p>
                <div className="plug-readme">
                  <div className="plug-sub">{t("plugins.readme")}</div>
                  {readmes[r.id] ? <RichText text={readmes[r.id] ?? ""} /> : <p className="sf-empty">{t("plugins.noReadme")}</p>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === "files" && (
        <div className="plug-pane plug-files">
          {group.rows.length > 1 && (
            <div className="plug-pkgs-switch" role="tablist" aria-label={t("plugins.packages")}>
              {group.rows.map((r, i) => (
                <button
                  key={r.id}
                  type="button"
                  role="tab"
                  aria-selected={r.id === pkg.id}
                  className={`plug-pill${r.id === pkg.id ? " on" : ""}`}
                  onClick={() => setPkgAt(i)}
                >
                  {r.id}
                </button>
              ))}
            </div>
          )}
          <div className="plug-file-grid">
            <div className="plug-tree">
              {filesErr && <p className="sf-empty">{filesErr}</p>}
              {!filesErr && files.length === 0 && <p className="sf-empty">{t("plugins.filesEmpty")}</p>}
              {files.map((f) => (
                <button
                  key={f.path}
                  type="button"
                  className={`plug-file${pick === f.path ? " on" : ""}`}
                  title={`${f.path} · ${f.bytes} B`}
                  onClick={() => void openFile(f.path)}
                >
                  <span className="p">{f.path}</span>
                  <span className="n mono">{f.bytes >= 1024 ? `${Math.round(f.bytes / 1024)}KB` : `${f.bytes}B`}</span>
                </button>
              ))}
              {filesTruncated && <p className="plug-hint">{t("plugins.filesTruncated")}</p>}
            </div>
            <div className="plug-code">
              {code ? (
                <>
                  <div className="plug-code-h">
                    <span className="mono">{code.path}</span>
                    {code.truncated && <span className="plug-hint">{t("plugins.fileTruncated")}</span>}
                  </div>
                  <HighlightedCode code={code.text} path={code.path} />
                </>
              ) : (
                <p className="sf-empty">{t("plugins.pickFile")}</p>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === "versions" && (
        <div className="plug-pane">
          {group.rows.length > 1 && (
            <div className="plug-pkgs-switch" role="tablist" aria-label={t("plugins.packages")}>
              {group.rows.map((r, i) => (
                <button
                  key={r.id}
                  type="button"
                  role="tab"
                  aria-selected={r.id === pkg.id}
                  className={`plug-pill${r.id === pkg.id ? " on" : ""}`}
                  onClick={() => setPkgAt(i)}
                >
                  {r.id}
                </button>
              ))}
            </div>
          )}
          {verErr && <p className="sf-empty">{verErr}</p>}
          {!verErr && vers.length === 0 && <p className="sf-empty">{t("plugins.versionsEmpty")}</p>}
          {vers.map((v) => (
            <div className="plug-ver" key={v.dir}>
              <b className="mono">v{v.version}</b>
              <span className="mono">{fmtTime(v.at)}</span>
              <span className="mono">{Math.max(1, Math.round(v.bytes / 1024))}KB</span>
              <button
                type="button"
                className="sf-btn"
                onClick={() =>
                  void window.lynn.rpc("plugins.rollbackVersion", { id: pkg.id, versionDir: v.dir }).then((r) => {
                    if (r.ok) {
                      onMsg(t("plugins.rollbackVersionOk", { version: r.version ?? "" }), true);
                      onChanged();
                    } else {
                      onMsg(r.issues.map((i) => i.message).join("；"), false);
                    }
                  })
                }
              >
                {t("plugins.rollbackToThis")}
              </button>
            </div>
          ))}
          <p className="plug-hint">{t("plugins.versionsKeep", { n: 5 })}</p>
        </div>
      )}
    </div>
  );
}

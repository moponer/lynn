/**
 * 交付箱（2026-11-27 重做）。
 *
 * 用户的原话：「任务多了之后，列表一堆的内容，根本无法区分或者没有自动归档、删除清理」。
 * 旧实现是一长条扁平卡片：越用越长、分不清项目与年代、清理只能一份份右键。
 *
 * 现在的结构（自上而下）：
 *   搜索框 ─ 类型 chips ─ 分组切换（项目/时间/类型）─ 批量开关
 *   分组头（可折叠，显示「N 件 · 12.3MB」）
 *     行：图标 + 文件名 + 所属任务 + 大小/时间（批量模式下前面多一个勾选框）
 *   较早（30 天前）默认折起 —— 不删文件，只是不再挡视线
 *   批量底栏：已选 N 件 · X MB → 「移除记录」/「连同文件删除」
 *
 * 判据全部来自 shared/outputs-view（纯函数，有单测）；这里只负责摆放。
 */
import { useMemo, useState } from "react";
import { useT } from "../i18n";
import { Icon } from "../components/Icon";
import { FileIcon } from "../components/FileIcon";
import { ask, askConfirm } from "../components/ConfirmCard";
import type { DeskOutput } from "./model";
import {
  filterOutputs,
  groupOutputs,
  kindLabel,
  sumBytes,
  toViewItems,
  fmtWhen,
  type GroupBy,
  type OutputKind,
  type OutputViewItem,
} from "../../shared/outputs-view";

const KINDS: OutputKind[] = ["doc", "sheet", "slide", "code", "image", "other"];
/** 交付箱默认只把最近 30 天摆在明面上；更早的折进「较早」 */
const STALE_DAYS = 30;

function fmtBytes(n: number): string {
  if (!n) return "";
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`;
  if (n >= 1024) return `${Math.round(n / 1024)}KB`;
  return `${n}B`;
}

export function OutputsPane({
  outputs,
  onPreview,
  onContextMenu,
  onRemove,
}: {
  outputs: DeskOutput[];
  onPreview?: (taskId: string, ref: string) => void;
  onContextMenu: (out: DeskOutput, e: React.MouseEvent) => void;
  /** 批量移除：deleteFile=false 只删记录，true 连磁盘文件一起删 */
  onRemove: (items: DeskOutput[], deleteFile: boolean) => void;
}) {
  const t = useT();
  const [q, setQ] = useState("");
  const [kinds, setKinds] = useState<OutputKind[]>([]);
  const [by, setBy] = useState<GroupBy>("project");
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [folded, setFolded] = useState<Set<string>>(new Set());

  const items = useMemo(() => toViewItems(outputs), [outputs]);
  const shown = useMemo(() => filterOutputs(items, { q, kinds }), [items, q, kinds]);
  const groups = useMemo(() => groupOutputs(shown, { by, staleDays: STALE_DAYS }), [shown, by]);

  // 绝对路径 → 原始 DeskOutput（批量删除要拿 ref + job.id）
  const byAbs = useMemo(() => {
    const m = new Map<string, DeskOutput>();
    for (const o of outputs) m.set(o.abs, o);
    return m;
  }, [outputs]);

  const selectMode = picked !== null;
  const pickedItems = selectMode ? shown.filter((it) => picked!.has(it.abs)) : [];
  const staleGroups = groups.filter((g) => g.stale);
  const liveGroups = groups.filter((g) => !g.stale);
  const olderOpen = folded.has("__older");

  const togglePick = (abs: string) =>
    setPicked((prev) => {
      const next = new Set(prev ?? []);
      if (next.has(abs)) next.delete(abs);
      else next.add(abs);
      return next;
    });

  const toggleFold = (key: string) =>
    setFolded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const runBulk = async (deleteFile: boolean) => {
    const chosen = pickedItems.map((it) => byAbs.get(it.abs)).filter(Boolean) as DeskOutput[];
    if (!chosen.length) return;
    if (!deleteFile) {
      const ok = await askConfirm({
        title: t("ledger.outRemoveTitle", { n: chosen.length }),
        body: t("ledger.outRemoveBody"),
        confirmLabel: t("ledger.outRemoveRecords"),
      });
      if (!ok) return;
    } else {
      const pick = await ask({
        title: t("ledger.outRemoveTitle", { n: chosen.length }),
        body: t("ledger.outDeleteBody"),
        note: t("ledger.irreversible"),
        danger: true,
        actions: [
          { label: t("common.cancel"), value: "no", tone: "ghost" },
          { label: t("ledger.outDeleteFiles"), value: "yes", tone: "danger" },
        ],
      });
      if (pick !== "yes") return;
    }
    onRemove(chosen, deleteFile);
    setPicked(new Set());
  };

  const renderRow = (it: OutputViewItem, groupLabel: string) => {
    const openable = !!it.ref && !/^[a-zA-Z]:[\\/]/.test(it.ref) && !it.ref.startsWith("/");
    /**
     * 窄栏两行法（2026-11-27 截图复盘）：原来元信息占右侧一列，文件名被挤成「reconcil…」。
     * 现在名字独占第一行（ellipsis + hover 全名），第二行放「大小 · 相对时间」；
     * 组名与任务名相同时不再重复一遍（按项目分组时几乎总是相同）。
     */
    const showJob = it.jobTitle && it.jobTitle !== groupLabel;
    const meta = [showJob ? it.jobTitle : "", fmtBytes(it.bytes ?? 0), it.at ? fmtWhen(it.at) : "", it.jobs > 1 ? t("ledger.outUpdated", { n: it.jobs }) : ""]
      .filter(Boolean)
      .join(" · ");
    return (
      <li className="out-row" key={it.abs}>
        {selectMode && (
          <input
            type="checkbox"
            className="out-pick"
            checked={picked!.has(it.abs)}
            onChange={() => togglePick(it.abs)}
            aria-label={it.name}
          />
        )}
        <button
          type="button"
          className="out-line"
          title={`${it.abs}\n${t("ledger.outFromJob", { title: it.jobTitle })}`}
          onClick={() => {
            if (selectMode) {
              togglePick(it.abs);
              return;
            }
            if (openable) onPreview?.(it.jobId, it.ref);
          }}
          onContextMenu={(e) => {
            const o = byAbs.get(it.abs);
            if (o) onContextMenu(o, e);
          }}
        >
          <FileIcon name={it.name} />
          <span className="out-line-main">
            <b className="out-line-name" title={it.name}>{it.name}</b>
            <span className="mono out-line-meta">{meta}</span>
          </span>
        </button>
      </li>
    );
  };

  const renderGroup = (g: (typeof groups)[number]) => {
    const open = !folded.has(g.key);
    return (
      <div className="out-group" key={g.key}>
        <button type="button" className="out-group-h" onClick={() => toggleFold(g.key)} aria-expanded={open}>
          <span className="out-caret" aria-hidden>
            {open ? "▾" : "▸"}
          </span>
          <span className="out-group-name">{g.label}</span>
          <span className="mono out-group-n">
            {t("ledger.outCount", { n: g.items.length })}
            {g.bytes ? ` · ${fmtBytes(g.bytes)}` : ""}
          </span>
        </button>
        {open && <ul className="out-list">{g.items.map((it) => renderRow(it, g.label))}</ul>}
      </div>
    );
  };

  return (
    <div className="out-pane">
      <label className="search">
        <Icon name="search" size="sm" />
        <span className="scope-tag">{t("rail.outputs")}</span>
        <input
          className="qin"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("ledger.outSearch")}
        />
      </label>

      <div className="out-tools">
        <div className="out-chips" role="group" aria-label={t("ledger.outFilter")}>
          <button
            type="button"
            className={`out-chip${kinds.length === 0 ? " on" : ""}`}
            onClick={() => setKinds([])}
          >
            {t("ledger.outAll")}
          </button>
          {KINDS.map((k) => (
            <button
              type="button"
              key={k}
              className={`out-chip${kinds.includes(k) ? " on" : ""}`}
              onClick={() => setKinds((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]))}
            >
              {kindLabel(k)}
            </button>
          ))}
        </div>
        <div className="out-tools-r">
          <select
            className="out-by"
            value={by}
            onChange={(e) => setBy(e.target.value as GroupBy)}
            aria-label={t("ledger.outGroupBy")}
          >
            <option value="project">{t("ledger.outByProject")}</option>
            <option value="time">{t("ledger.outByTime")}</option>
            <option value="kind">{t("ledger.outByKind")}</option>
          </select>
          <button
            type="button"
            className={`ghost-btn out-batch${selectMode ? " on" : ""}`}
            onClick={() => setPicked(selectMode ? null : new Set())}
          >
            {selectMode ? t("ledger.outCancelSelect") : t("ledger.outSelect")}
          </button>
        </div>
      </div>

      <div className="ledger-scroll">
        {items.length === 0 && <div className="ledger-empty">{t("ledger.outputsEmpty")}</div>}
        {items.length > 0 && shown.length === 0 && <div className="ledger-empty">{t("ledger.noOutMatch")}</div>}
        {liveGroups.map(renderGroup)}

        {staleGroups.length > 0 && (
          <div className="out-older">
            <button type="button" className="out-group-h" onClick={() => toggleFold("__older")} aria-expanded={olderOpen}>
              <span className="out-caret" aria-hidden>
                {olderOpen ? "▾" : "▸"}
              </span>
              <span className="out-group-name">{t("ledger.outOlder", { days: STALE_DAYS })}</span>
              <span className="mono out-group-n">
                {t("ledger.outCount", { n: staleGroups.reduce((n, g) => n + g.items.length, 0) })}
              </span>
            </button>
            {olderOpen && staleGroups.map(renderGroup)}
          </div>
        )}
      </div>

      {selectMode && (
        <div className="out-bulkbar">
          <span className="mono">
            {t("ledger.outPicked", { n: pickedItems.length })}
            {pickedItems.length ? ` · ${fmtBytes(sumBytes(pickedItems))}` : ""}
          </span>
          <button
            type="button"
            className="ghost-btn"
            disabled={!pickedItems.length}
            onClick={() => void runBulk(false)}
          >
            {t("ledger.outRemoveRecords")}
          </button>
          <button
            type="button"
            className="danger-btn"
            disabled={!pickedItems.length}
            onClick={() => void runBulk(true)}
          >
            {t("ledger.outDeleteFiles")}
          </button>
        </div>
      )}
    </div>
  );
}

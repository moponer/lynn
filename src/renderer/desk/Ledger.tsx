// 左栏（2026-11-14）：从 Desk.tsx 拆出的 Ledger —— 群列表 / 工单台账 / 交付箱。
//
// 它自己持有少量纯视图状态（搜索词、台账分组、重命名输入、右键菜单位置），
// 不碰中栏与右栏的编排状态，所以可以整块搬。
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT } from "../i18n";
import type { I18nKey } from "../../shared/i18n-strings";
import { Icon, IconTile } from "../components/Icon";
import { MemberAvatar } from "./MemberAvatar";
import type { TaskStatus } from "../../shared/contract";
import type { JobGroup } from "../../shared/task-groups";
import {
  STATUS_KEY,
  fmtTime,
  outputsOf,
  statusChipClass,
  type Desk,
  type DeskJob,
  type DeskOutput,
  type OpenPreview,
} from "./model";
import { JobMenu, OutputMenu, ThreadMenu } from "./Menus";
import { ask, askConfirm } from "../components/ConfirmCard";
import { groupArchived } from "../../shared/archive-groups";
import { useUiPlugins } from "./ui-host";
import type { UiPluginEntry } from "./ui-host";
import { RunLedger } from "./RunLedger";
import { OutputsPane } from "./Outputs";


const THREAD_SEARCH_DEBOUNCE_MS = 300;
/** 归档带只把最近这些天的单摆在明面上；更早的折起一行（不删，随时可展开） */
const ARCHIVE_DAYS = 7;

/** 验收状态徽标（与内核 acceptanceView 同一口径） */
const ACCEPT_KEY: Record<string, I18nKey> = {
  pass: "accept.pass",
  pending: "accept.pending",
  blocked: "accept.blocked",
  na: "accept.na",
};

export function Ledger({
  desk,
  activeId,
  onSelect,
  onThread,
  onThreadNew,
  onThreadSearch,
  onThreadRename,
  onThreadRemove,
  onThreadPin,
  onCancelTask,
  onDismissTask,
  onRemoveTask,
  onGrantRead,
  onRevokeRead,
  onSnapshotProject,
  onExportTask,
  onPreview,
  onOpenDeliverable,
  onRevealDeliverable,
  onRemoveDeliverable,
  onOpenWorkbench,
}: {
  desk: Desk;
  activeId?: string;
  /** 交付物点开走内置预览 */
  onPreview?: OpenPreview;
  onSelect: (id: string) => void;
  onThread?: (id: string) => void;
  onThreadNew?: () => void;
  onThreadSearch?: (q: string) => Promise<{ id: string; title: string; hits: string[] }[]>;
  /** 会话改名 / 删除（C5：列表只增不减、按时间找不到人） */
  onThreadRename?: (id: string, title: string) => void;
  onThreadRemove?: (id: string) => void;
  /** 置顶 / 取消置顶（群列表微信式） */
  onThreadPin?: (id: string, pinned: boolean) => void;
  /** 停一张在跑的单（此前只能解散全队止损） */
  onCancelTask?: (taskId: string) => void;
  /** 取消一张单（→ 归档带）/ 彻底删除（不可恢复） */
  onDismissTask?: (taskId: string) => void;
  onRemoveTask?: (taskId: string) => void;
  /** 只读授权：成员能读这个目录，写仍限工作区 */
  onGrantRead?: (taskId: string) => void;
  onRevokeRead?: (taskId: string) => void;
  /** 审查快照：拷进任务沙箱再跑测试 */
  onSnapshotProject?: (taskId: string) => void;
  /** 导出卷宗 zip */
  onExportTask?: (taskId: string) => void;
  /** 交付物：用系统程序打开 / 在文件管理器里定位 / 从交付箱移除（2026-11-13） */
  onOpenDeliverable?: (taskId: string, ref: string) => void;
  onRevealDeliverable?: (taskId: string, ref: string) => void;
  onRemoveDeliverable?: (taskId: string, ref: string, deleteFile: boolean) => void;
  /** 打开插件工作台（右栏显示 iframe 容器） */
  onOpenWorkbench?: (plugin: UiPluginEntry) => void;
}) {
  const { enabled: uiPlugins } = useUiPlugins();
  const workbenchPlugins = uiPlugins.filter((p) => p.workbench);
  const [wbOpen, setWbOpen] = useState(true); // 默认展开；点击标题可收起
  const [q, setQ] = useState("");
  const [showAllArchive, setShowAllArchive] = useState(false);
  /** 较早归档是否展开（默认收起：它们在视觉上不该占位置） */
  const [showOldArchive, setShowOldArchive] = useState(false);
  // 归档行右键删除确认（改动进行中）：先落状态位让编译过，确认 UI 接上后读这个值
  const [, setArchDeleting] = useState<string | null>(null);
  /** 归档删除两段确认：第一次点亮「确认」，第二次才真删 */

  /** 归档折叠：按「会话 + 归一化标题」分组，多记录的组默认收起；只影响展示，不合并、不删除数据 */
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  /** 左栏视图：会话 / 工单 / 交付箱 / 运行台账（P3） */
  const [view, setView] = useState<"threads" | "jobs" | "outputs" | "ledger">("threads");
  // 对话流顶部摘要条点「在办」时切到台账视图（Stage 3）：用轻量事件，避免跨层传 prop
  useEffect(() => {
    const onOpen = () => setView("ledger");
    window.addEventListener("lynn:open-ledger", onOpen);
    return () => window.removeEventListener("lynn:open-ledger", onOpen);
  }, []);
  const [tq, setTq] = useState("");
  const [hits, setHits] = useState<{ id: string; title: string; hits: string[] }[]>([]);
  const [threadSearching, setThreadSearching] = useState(false);
  const [threadSearchError, setThreadSearchError] = useState<string | null>(null);
  const threadSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const threadSearchSeq = useRef(0);
  useEffect(() => () => {
    // 卸载后计时器与晚到响应都失效，不能再写已卸载组件的状态。
    threadSearchSeq.current += 1;
    if (threadSearchTimer.current !== null) clearTimeout(threadSearchTimer.current);
  }, []);
  const changeThreadSearch = (value: string) => {
    setTq(value);
    const request = ++threadSearchSeq.current;
    if (threadSearchTimer.current !== null) clearTimeout(threadSearchTimer.current);
    if (!value.trim()) {
      setHits([]);
      setThreadSearching(false);
      setThreadSearchError(null);
      return;
    }
    setHits([]);
    setThreadSearching(true);
    setThreadSearchError(null);
    threadSearchTimer.current = setTimeout(() => {
      threadSearchTimer.current = null;
      void Promise.resolve()
        .then(() => onThreadSearch?.(value) ?? [])
        .then((rows) => {
          if (request === threadSearchSeq.current) setHits(rows);
        })
        .catch((err: unknown) => {
          if (request !== threadSearchSeq.current) return;
          setHits([]);
          setThreadSearchError(`搜索失败：${err instanceof Error ? err.message : String(err)}`);
        })
        .finally(() => {
          if (request === threadSearchSeq.current) setThreadSearching(false);
        });
    }, THREAD_SEARCH_DEBOUNCE_MS);
  };
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  /** 群操作菜单（群列表行尾的 ⋯ 或右键群行都走它） */
  const [threadMenu, setThreadMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  /** 工单卡右键菜单：卡住的单原来只能在台账里干瞪眼 */
  const [menu, setMenu] = useState<{ job: DeskJob; x: number; y: number } | null>(null);
  /** 交付箱行的右键菜单与「查看所属」资料卡（2026-11-13） */
  const [outMenu, setOutMenu] = useState<{ out: DeskOutput; x: number; y: number } | null>(null);
  const [outInfo, setOutInfo] = useState<DeskOutput | null>(null);
  const t = useT();
  const match = (j: DeskJob) => !q || `${j.id} ${j.title} ${j.member ?? ""}`.toLowerCase().includes(q.toLowerCase());

  // 分组只认 desk.jobs[].group（shared/task-groups）：等你的只有 in_review，
  // 卡住是单独一组，未开工的 backlog/todo 不再混进"进行中"。
  const visible = desk.jobs.filter(match);
  const byGroup = (g: JobGroup) => visible.filter((j) => j.group === g);
  const archived = desk.archived.filter((a) => !q || `${a.id} ${a.title}`.toLowerCase().includes(q.toLowerCase()));
  /**
   * 自动归档（2026-11-27 用户：「没有自动归档、删除清理」）：
   * 完成/取消的单本来就进归档带，但**越积越多**——一屏几十行照样没法看。
   * 这里按完成时间分两段：近 ${ARCHIVE_DAYS} 天照常列，更早的折成一行「较早（N 张）」，
   * 并给一个"清空较早"的批量入口。删的是记录（卷宗与文件都在），不是静默销毁。
   */
  const archivedRecent = archived.filter((a) => a.at && Date.parse(a.at) >= Date.now() - ARCHIVE_DAYS * 86_400_000);
  const archivedOld = archived.filter((a) => !a.at || Date.parse(a.at) < Date.now() - ARCHIVE_DAYS * 86_400_000);
  // 分组只用于渲染；archived 里的每一条仍原样保留，展开后可逐张打开 / 删除。
  const archiveGroups = groupArchived(archivedRecent);
  const archiveOldGroups = groupArchived(archivedOld);
  /**
   * 交付箱：跨任务汇总「用户要带走的东西」，物理文件不搬家。
   *
   * 2026-11-13 修重复：此前按**任务**平铺，于是「后一张单原地更新了同一个文件」会列成两行
   * （实机：audit-report.md 出现两次，任务号不同）。产出是**文件**不是记录——
   * 按物理路径合并成一条，后更新的那张单上位，并标出被更新过几次。
   */
  // 交付箱口径抽到 model.outputsOf（任务台与全景台共用）：按解析后的绝对路径合并，
  // 只认 deliverables，含归档单，后写的单上位。
  const outputs = useMemo<DeskOutput[]>(() => outputsOf(desk), [desk]);
  /**
   * 三处删除共用同一张确认卡片（2026-11-15）：
   * 标题写清"删的是哪一个"，正文写清"连带什么、什么会留"，不可恢复单独一行警示。
   * 之前分别是：群列表里一行小字 + 两个小按钮、归档行按钮自己变红字、菜单里换一页。
   */
  const askRemoveThread = async (th: { id: string; title: string }) => {
    const ok = await askConfirm({
      title: t("ledger.deleteThreadTitle", { title: th.title || t("ledger.untitled") }),
      body: t("ledger.deleteThreadBody"),
      note: t("ledger.irreversible"),
      confirmLabel: t("ledger.threadDelete"),
      danger: true,
    });
    if (ok) onThreadRemove?.(th.id);
  };

  const askRemoveArchived = async (id: string, title: string) => {
    const ok = await askConfirm({
      title: t("ledger.deleteArchiveTitle", { id }),
      body: t("ledger.deleteTaskBody", { title }),
      note: t("ledger.irreversible"),
      confirmLabel: "删除",
      danger: true,
    });
    if (ok) onRemoveTask?.(id);
  };

  /** 工单撤回：不是删除，卷宗留着；所以语气是普通的，按钮也不标红 */
  const askDismissJob = async (job: DeskJob) => {
    const ok = await askConfirm({
      title: t("ledger.dismissJobTitle", { id: job.id }),
      body: t("ledger.dismissJobBody", { title: job.title }),
      confirmLabel: t("ledger.withdraw"),
    });
    if (ok) onDismissTask?.(job.id);
  };

  const askRemoveJob = async (job: DeskJob) => {
    const ok = await askConfirm({
      title: t("ledger.deleteJobTitle", { id: job.id }),
      body: t("ledger.deleteTaskBody", { title: job.title }),
      note: t("ledger.irreversible"),
      confirmLabel: "删除",
      danger: true,
    });
    if (ok) onRemoveTask?.(job.id);
  };

  /** 交付物删除有两种后果：只移除记录 / 连磁盘文件一起删——卡片里给两个明确按钮，不猜 */
  const askRemoveOutput = async (out: DeskOutput) => {
    const name = out.abs.split(/[\\/]/).filter(Boolean).pop() ?? out.path;
    const pick = await ask({
      title: t("ledger.deleteOutputTitle", { name }),
      body: t("ledger.deleteOutputBody", { title: out.job.title }),
      note: t("ledger.deleteOutputNote"),
      danger: true,
      // 只有"真正不可恢复"那一项上强色：三项都上色会变成一排等重的按钮
      actions: [
        { label: t("ledger.removeRecordOnly"), value: "record", tone: "ghost" },
        { label: t("ledger.removeWithFile"), value: "file", tone: "danger" },
      ],
    });
    if (!pick) return;
    onRemoveDeliverable?.(out.job.id, out.ref, pick === "file");
  };

  return (
    <aside className="ledger">
      {/* 左栏第一屏就是"会话"：对话历史不再藏在一个按钮后面 */}
      <div className="rail-seg">
        <button
          type="button"
          className={`rail-seg-item${view === "threads" ? " on" : ""}`}
          onClick={() => setView("threads")}
        >
          {t("rail.threads")}
        </button>
        <button
          type="button"
          className={`rail-seg-item${view === "jobs" ? " on" : ""}`}
          onClick={() => setView("jobs")}
        >
          {t("rail.jobs")}
        </button>
        <button
          type="button"
          className={`rail-seg-item${view === "outputs" ? " on" : ""}`}
          onClick={() => setView("outputs")}
          title={t("ledger.outputsHint")}
        >
          {t("rail.outputs")}
        </button>
        <button
          type="button"
          className={`rail-seg-item${view === "ledger" ? " on" : ""}`}
          onClick={() => setView("ledger")}
          title={t("rail.ledgerHint")}
        >
          {t("rail.ledger")}
        </button>
        <button
          type="button"
          className="icon-btn rail-new"
          onClick={onThreadNew}
          title={t("top.newThread")}
          aria-label={t("top.newThread")}
        >
          <Icon name="plus" size="sm" />
        </button>
      </div>

      {view === "threads" && (
        <>
          <label className="search qrow">
            <Icon name="search" size="sm" />
            {/* E4：同族搜索框必须亮明搜索范围，不然用户把工单号敲进全文框还以为数据丢了 */}
            <span className="scope-tag">{t("top.scopeThreads")}</span>
            <input
              className="thread-q qin"
              value={tq}
              placeholder={t("top.searchHistory")}
              onChange={(e) => changeThreadSearch(e.target.value)}
            />
          </label>
          <div className="ledger-scroll thread-scroll">
          {tq.trim()
            ? threadSearching
              ? <p className="sf-empty" role="status">{t("ledger.searching")}</p>
              : threadSearchError
                ? <p className="sf-empty" role="alert">{threadSearchError}</p>
                : hits.map((h) => (
                <button
                  type="button"
                  key={h.id}
                  className="thread-row"
                  onClick={() => onThread?.(h.id)}
                >
                  <b>{h.title}</b>
                  <small>{h.hits[0]}</small>
                </button>
              ))
            : [...desk.threads]
                // 微信式群列表：置顶的排最前，其余按**最近有消息**的时刻排。
                // 2026-11-22 修：原用 updatedAt 排序，而点开群会因 setProjectId/setRoots 等
                // 元数据写入刷新 updatedAt → 一"点开"就跳到列表顶部，来回移动像在乱跳。
                // updatedAt 现在只作兜底（老群没有 lastAt），主序用 lastAt（真有消息才变）。
                .sort(
                  (a, b) =>
                    Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
                    (b.lastAt ?? b.updatedAt ?? "").localeCompare(a.lastAt ?? a.updatedAt ?? ""),
                )
                .map((th) => {
                const on = th.id === desk.thread.id;
                // C5：会话列表要能改名/删除，否则列表只增不减、按时间也找不到人
                const edit = renaming && renaming.id === th.id ? renaming : null;
                return (
                  <div className="thread-line" key={th.id}>
                    {edit ? (
                      <input
                        className="thread-q thread-rename"
                        autoFocus
                        value={edit.title}
                        aria-label={t("ledger.threadRename")}
                        placeholder={t("ledger.threadRenameHint")}
                        onChange={(e) => setRenaming({ id: th.id, title: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            const title = edit.title.trim();
                            if (title) onThreadRename?.(th.id, title);
                            setRenaming(null);
                          } else if (e.key === "Escape") {
                            setRenaming(null);
                          }
                        }}
                      />
                    ) : (
                      <>
                        <button
                          type="button"
                          className={`thread-row${on ? " on" : ""}`}
                          onClick={() => onThread?.(th.id)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setThreadMenu({ id: th.id, x: e.clientX, y: e.clientY });
                          }}
                        >
                          <span className="thread-av" aria-hidden>
                            {(th.title || "群").slice(0, 1)}
                          </span>
                          <span className="thread-main">
                            <span className="thread-row1">
                              <span className="thread-name">
                                <span className="thread-name-text">{th.title || t("ledger.untitled")}</span>
                                {th.pinned && <span className="thread-pin">{t("ledger.pinned")}</span>}
                              </span>
                              <span className="thread-time mono">{fmtTime(th.updatedAt)}</span>
                            </span>
                            {th.projectName && (
                              <span className="thread-proj" title={t("thread.projectHint", { name: th.projectName })}>
                                <Icon name="folder" size="sm" /> {th.projectName}
                              </span>
                            )}
                            <span className="thread-prev">{th.lastPreview ?? ""}</span>
                          </span>
                          {/* 未读只留一个安静的小点（2026-11-25 用户："数字徽章到处都很乱"）；
                              具体条数悬停可见，不再每行挂一枚红色数字胶囊。 */}
                          {th.unread ? (
                            <span className="thread-dot" title={th.unread > 99 ? "99+" : String(th.unread)} />
                          ) : null}
                        </button>
                        <span className="thread-acts">
                          <button
                            type="button"
                            className="thread-act thread-more"
                            title={t("ledger.threadOps")}
                            aria-haspopup="menu"
                            onClick={(e) => {
                              const r = e.currentTarget.getBoundingClientRect();
                              setThreadMenu({ id: th.id, x: r.left, y: r.bottom });
                            }}
                          >
                            ⋯
                          </button>
                        </span>
                      </>
                    )}
                  </div>
                );
              })}
          {tq.trim() && !threadSearching && !threadSearchError && hits.length === 0 && (
            <p className="sf-empty">{t("ledger.noHistoryMatch")}</p>
          )}
          {/* 会话删光了：列表不能只剩一个搜索框，给一句说明 + 顺手开的动作 */}
          {!tq.trim() && desk.threads.length === 0 && (
            <div className="thread-none">
              <p>{t("rail.threadsNone")}</p>
              <button type="button" className="ghost-btn" onClick={onThreadNew}>
                {t("rail.threadsNoneCta")}
              </button>
            </div>
          )}
          </div>
        </>
      )}

      {view === "jobs" && (
        <>
      <label className="search">
        <Icon name="search" size="sm" />
        {/* E4：与「会话全文」框同族，必须亮明这里是本台账范围 */}
        <span className="scope-tag">{t("ledger.scopeBoard")}</span>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("top.searchBoard")}
          style={{ background: "none", border: 0, outline: 0, color: "inherit", font: "inherit", flex: 1, minWidth: 0 }}
        />
      </label>

      <div className="ledger-scroll">
        {/* 空组不占位（原来每组一句斜体提示，读起来像一条工单）；首屏空态居中成引导，不像一条被禁用的记录（D5） */}
        {desk.jobs.length === 0 && (
          <div className="ledger-lede">
            <span className="t">{t("ledger.ledeTitle")}</span>
            <span className="h">{t("ledger.runningEmpty")}</span>
          </div>
        )}
        {desk.jobs.length > 0 && visible.length === 0 && <div className="ledger-empty">{t("ledger.noMatch")}</div>}
        {GROUP_META.map((g) => {
          const items = byGroup(g.k);
          if (items.length === 0) return null;
          return (
            <div key={g.k}>
              <div className="grp-label">
                <span className="dot" style={{ background: g.color }} /> {t(g.labelKey, { n: items.length })}
              </div>
              {items.map((j) => (
                <JobRow
                  key={j.id}
                  job={j}
                  active={j.id === activeId}
                  showTeam={desk.teamCount > 1}
                  onClick={() => onSelect(j.id)}
                  onCancel={desk.running.includes(j.id) ? onCancelTask : undefined}
                  onMenu={(e) => setMenu({ job: j, x: e.clientX, y: e.clientY })}
                />
              ))}
            </div>
          );
        })}

        {archived.length > 0 && (
          <div className="archive-band">
            <div className="ab-h">
              <Icon name="archive" size="sm" />
              <span>{t("ledger.archiveStrip")}</span>
              <span
                className="mono"
                style={{ marginLeft: "auto" }}
                title={t("ledger.archiveCountTitle", { n: archived.length, g: archiveGroups.length })}
              >
                {archived.length}
              </span>
            </div>
            <ol>
              {(showAllArchive ? archiveGroups : archiveGroups.slice(0, ARCHIVE_PREVIEW)).map((g) => {
                const open = expandedGroups.has(g.key);
                const toggle = () =>
                  setExpandedGroups((prev) => {
                    const next = new Set(prev);
                    if (next.has(g.key)) next.delete(g.key);
                    else next.add(g.key);
                    return next;
                  });
                // 组内每一条仍是独立归档行：可点开、可逐张删除；右键本行也能进入删除确认。
                const rows = g.items.map((a) => (
                  <li
                    className="arch-row"
                    key={a.id}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setArchDeleting(a.id);
                    }}
                  >
                    <button
                      type="button"
                      className={`arch-item${a.id === activeId ? " on" : ""}`}
                      title={t("ledger.openTaskAt", { id: a.id })}
                      onClick={() => onSelect(a.id)}
                    >
                      <span className="arch-title">{a.title || a.id}</span>
                      <span className="arch-state">{t(STATUS_KEY[(a.status ?? "done") as TaskStatus], {})}</span>
                    </button>
                    <button
                      type="button"
                      className="arch-del"
                      title={t("ledger.archDeleteHint")}
                      aria-label={t("ledger.archDeleteLabel")}
                      onClick={() => void askRemoveArchived(a.id, a.title ?? a.id)}
                    >
                      <Icon name="x" size="sm" />
                    </button>
                  </li>
                ));
                // 单条组没有折叠意义，直接显示，不额外增加一次点击。
                if (g.count === 1) return rows[0];
                return (
                  <li className="arch-group" key={g.key}>
                    <button
                      type="button"
                      className="arch-group-h"
                      aria-expanded={open}
                      title={open ? t("ledger.archiveLess") : t("ledger.archiveExpand", { n: g.count })}
                      onClick={toggle}
                    >
                      <span className="arch-caret" aria-hidden>{open ? "▾" : "▸"}</span>
                      <span className="arch-title">{g.title}</span>
                      <span className="arch-count mono">×{g.count}</span>
                    </button>
                    {open && <ol className="arch-sub">{rows}</ol>}
                  </li>
                );
              })}
            </ol>
            {archiveOldGroups.length > 0 && (
              <div className="arch-old">
                <button
                  type="button"
                  className="strip-link"
                  aria-expanded={showOldArchive}
                  onClick={() => setShowOldArchive((v) => !v)}
                >
                  {showOldArchive
                    ? t("ledger.archiveOldLess")
                    : t("ledger.archiveOldMore", { n: archivedOld.length, days: ARCHIVE_DAYS })}
                </button>
                {showOldArchive && (
                  <ol>
                    {archiveOldGroups.map((g) => (
                      <li className="arch-row" key={`old-${g.key}`}>
                        <span className="arch-item">
                          <span className="arch-title">{g.title}</span>
                          <span className="arch-count mono">×{g.count}</span>
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
                <button
                  type="button"
                  className="ghost-btn arch-purge"
                  title={t("ledger.archivePurgeHint", { days: ARCHIVE_DAYS })}
                  onClick={() => {
                    void (async () => {
                      const ok = await askConfirm({
                        title: t("ledger.archivePurgeTitle", { n: archivedOld.length, days: ARCHIVE_DAYS }),
                        body: t("ledger.archivePurgeBody"),
                        confirmLabel: t("ledger.archivePurgeCta"),
                        danger: true,
                      });
                      if (!ok) return;
                      for (const a of archivedOld) onRemoveTask?.(a.id);
                    })();
                  }}
                >
                  {t("ledger.archivePurgeCta")}
                </button>
              </div>
            )}

            {archiveGroups.length > ARCHIVE_PREVIEW && (
              <button type="button" className="strip-link" onClick={() => setShowAllArchive((v) => !v)}>
                {showAllArchive ? t("ledger.archiveLess") : t("ledger.archiveAll", { n: archived.length })}
              </button>
            )}
          </div>
        )}

      </div>
        </>
      )}
      {threadMenu &&
        (() => {
          const th = desk.threads.find((x) => x.id === threadMenu.id);
          if (!th) return null;
          return (
            <ThreadMenu
              title={th.title || t("ledger.untitled")}
              pinned={th.pinned}
              x={threadMenu.x}
              y={threadMenu.y}
              onClose={() => setThreadMenu(null)}
              onPin={(p) => onThreadPin?.(th.id, p)}
              onRename={() => setRenaming({ id: th.id, title: th.title })}
              onDelete={() => {
                setRenaming(null);
                void askRemoveThread({ id: th.id, title: th.title });
              }}
            />
          );
        })()}
      {menu && (
        <JobMenu
          job={menu.job}
          x={menu.x}
          y={menu.y}
          running={desk.running.includes(menu.job.id)}
          onClose={() => setMenu(null)}
          onOpen={() => {
            onSelect(menu.job.id);
            setMenu(null);
          }}
          onThread={
            menu.job.threadId && onThread
              ? () => {
                  onThread(menu.job.threadId!);
                  setMenu(null);
                }
              : undefined
          }
          onStop={
            onCancelTask && desk.running.includes(menu.job.id)
              ? () => {
                  onCancelTask(menu.job.id);
                  setMenu(null);
                }
              : undefined
          }
          onDismiss={
            onDismissTask
              ? () => {
                  const job = menu.job;
                  setMenu(null);
                  void askDismissJob(job);
                }
              : undefined
          }
          onRemove={
            onRemoveTask
              ? () => {
                  const job = menu.job;
                  setMenu(null);
                  void askRemoveJob(job);
                }
              : undefined
          }
          onGrantRead={
            onGrantRead
              ? () => {
                  onGrantRead(menu.job.id);
                  setMenu(null);
                }
              : undefined
          }
          onRevokeRead={
            onRevokeRead && (menu.job.readRoots?.length ?? 0) > 0
              ? () => {
                  onRevokeRead(menu.job.id);
                  setMenu(null);
                }
              : undefined
          }
          onSnapshotProject={
            onSnapshotProject
              ? () => {
                  onSnapshotProject(menu.job.id);
                  setMenu(null);
                }
              : undefined
          }
          onExport={
            onExportTask
              ? () => {
                  onExportTask(menu.job.id);
                  setMenu(null);
                }
              : undefined
          }
        />
      )}
      {outMenu && (
        <OutputMenu
          out={outMenu.out}
          x={outMenu.x}
          y={outMenu.y}
          onClose={() => setOutMenu(null)}
          onOpen={() => {
            onOpenDeliverable?.(outMenu.out.job.id, outMenu.out.ref);
            setOutMenu(null);
          }}
          onReveal={() => {
            onRevealDeliverable?.(outMenu.out.job.id, outMenu.out.ref);
            setOutMenu(null);
          }}
          onInfo={() => {
            setOutInfo(outMenu.out);
            setOutMenu(null);
          }}
          onDelete={() => {
            const out = outMenu.out;
            setOutMenu(null);
            void askRemoveOutput(out);
          }}
        />
      )}
      {outInfo && <OutputInfo out={outInfo} onClose={() => setOutInfo(null)} />}

      {view === "ledger" && <RunLedger ledger={desk.ledger} onSelect={onSelect} />}

      {view === "outputs" && (
        <OutputsPane
          outputs={outputs}
          onPreview={onPreview ? (taskId, ref) => onPreview(taskId, ref) : undefined}
          onContextMenu={(out, e) => {
            e.preventDefault();
            setOutMenu({ out, x: e.clientX, y: e.clientY });
          }}
          onRemove={(items, deleteFile) => {
            for (const o of items) onRemoveDeliverable?.(o.job.id, o.ref, deleteFile);
          }}
        />
      )}

      {/* 插件工作台入口（2026-11-20 重做）：只列带 workbench 声明的已启用插件；
          没有插件时整组不出现，不占位置。标题行缩成分组标签，条目变成
          「图标方块 + 名称 + 一句说明」的卡片——原来那排纯文字行看着像没做完的设置项。 */}
      {workbenchPlugins.length > 0 && (
        <section className="plugin-rail" aria-label={t("workbench.plugins")}>
          <button type="button" className="plugin-rail-h" onClick={() => setWbOpen((v) => !v)} aria-expanded={wbOpen}>
            <span className="t">{t("workbench.plugins")}</span>
            <span className="n">{workbenchPlugins.length}</span>
            <Icon name={wbOpen ? "chev-up" : "chev-down"} size="xs" />
          </button>
          {wbOpen && (
            <div className="plugin-rail-list">
              {workbenchPlugins.map((p) => (
                <button
                  type="button"
                  key={p.id}
                  className="plugin-rail-item"
                  onClick={() => onOpenWorkbench?.(p)}
                  title={p.description ?? p.workbench?.title ?? p.name}
                >
                  <IconTile name="plug" tone="green" size={24} />
                  <span className="body">
                    <b>{p.workbench?.title ?? p.name}</b>
                    <small>{p.description ?? t("workbench.open")}</small>
                  </span>
                  <Icon name="chev-right" size="xs" className="go" />
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {/* 自动化 / 能力与插件 / 编制统一从「我的风铃」进（相同功能入口只留一个） */}
    </aside>
  );
}

export function JobRow({
  job,
  active,
  showTeam,
  onClick,
  onCancel,
  onMenu,
}: {
  job: DeskJob;
  active: boolean;
  /** 多团队时首行显示团队名（=这张单属于哪条任务线）；单团队不啰嗦 */
  showTeam?: boolean;
  onClick: () => void;
  onCancel?: (taskId: string) => void;
  onMenu?: (e: React.MouseEvent) => void;
}) {
  const t = useT();
  const running = job.status === "in_progress";
  return (
    // 外层用 div：里面要放「停」按钮，button 套 button 是非法结构
    <div
      className={`job${active ? " on" : ""}`}
      data-status={job.status}
      data-group={job.group}
      data-running={running ? "1" : undefined}
      role="button"
      tabIndex={0}
      // 工单号不再占据首行（没人记得 WO-2418）：需要时悬停看，审计在图纸里
      title={`${job.id}${job.teamName ? ` · ${job.teamName}` : ""}`}
      onClick={onClick}
      onContextMenu={(e) => {
        if (!onMenu) return;
        e.preventDefault();
        onMenu(e);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
    >
      <div className="job-top">
        <span className="job-mark" />
        {showTeam && job.teamName ? (
          <span className="job-team">
            <Icon name="users" size="sm" /> {job.teamName}
          </span>
        ) : (
          <span className="job-id">{job.id}</span>
        )}
        <span className={`st ${statusChipClass(job)}`}>
          {running && <span className="pip" />}
          {t(STATUS_KEY[job.status] ?? "status.todo")}
        </span>
        {/* 验收看板（2026-11-20）：台账就能扫到"已归档/受阻"，不用点进详情 */}
        {job.verdict && job.verdict !== "pending" && (
          <span
            className={`job-verdict ${job.verdict}`}
            title={job.blocker ?? ""}
          >
            {t(ACCEPT_KEY[job.verdict] ?? "accept.pending")}
            {job.blockerStreak !== undefined && job.blockerStreak >= 2 ? ` ×${job.blockerStreak}` : ""}
          </span>
        )}
      </div>
      <div className="job-title" title={job.title}>{job.title}</div>
      {/* 阶段账（2026-11-15）：全局进展在台账就能看见走到第几段，不用点开详情问风铃 */}
      {job.flow && job.flow.total > 0 && (
        <div className="job-stage">
          <span className="mono">{t("ledger.stage", { a: job.flow.done, b: job.flow.total })}</span>
          {job.flow.current && <span className="job-stage-cur">{job.flow.current}</span>}
        </div>
      )}
      <div className="job-meta">
        <MemberAvatar name={job.member ?? t("sheet.lynn")} size={20} />
        <span className="job-who">{job.member ?? t("sheet.lynn")}</span>
        <span className="job-dot">·</span>
        <span className="mono">{fmtTime(job.at)}</span>
        {running && onCancel && (
          <button
            type="button"
            className="ghost-btn"
            title={t("ledger.stopTitle")}
            style={{ marginLeft: "auto" }}
            onClick={(e) => {
              e.stopPropagation();
              onCancel(job.id);
            }}
          >
            {t("ledger.stop")}
          </button>
        )}
      </div>
    </div>
  );
}

/** 归档带默认只露最近 5 条：历史列表不占满整条左栏，其余走「查看全部」 */
const ARCHIVE_PREVIEW = 5;

/** 台账分组（数组顺序即渲染顺序）；空组直接不渲染，不留占位假条目 */
const GROUP_META: { k: Exclude<JobGroup, "archived">; labelKey: I18nKey; color: string; stoppable: boolean }[] = [
  { k: "waiting", labelKey: "ledger.awaiting", color: "var(--seal)", stoppable: false },
  // 卡住=朱砂（2026-11-15 拍板）：与"等你拍板"同色，靠文案区分；浅绿色只留给预算
  { k: "stuck", labelKey: "ledger.stuck", color: "var(--seal)", stoppable: true },
  { k: "running", labelKey: "ledger.running", color: "var(--blue)", stoppable: true },
  { k: "queued", labelKey: "ledger.queued", color: "var(--ink-4)", stoppable: false },
  // 已终止（2026-11-15）：用户按了「终止任务」，这些单不再催人但也没被销毁，
  // 单独一组放着——既不混进"等你拍板"，也不会凭空消失让人以为丢了。
  { k: "halted", labelKey: "ledger.halted", color: "var(--ink-4)", stoppable: false },
];

/**
 * 「查看所属」资料卡（2026-11-13）：这个文件是谁、为了什么、什么时候产出的。
 * 内容全是权威工单里的事实，不推测。
 */
function OutputInfo({ out, onClose }: { out: DeskOutput; onClose: () => void }) {
  const t = useT();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const name = out.abs.split(/[\\/]/).filter(Boolean).pop() ?? out.path;
  const rows: { k: string; v: string }[] = [
    { k: "项目", v: out.job.projectName || "（旧单没有记录项目）" },
    { k: "目标", v: out.job.title },
    {
      k: "产出者",
      v: out.job.member ? `${out.job.member}${out.job.memberRole ? ` · ${out.job.memberRole}` : ""}` : "—",
    },
    { k: "最后更新", v: fmtTime(out.updatedAt) },
    {
      k: "大小",
      v:
        out.bytes == null
          ? "—"
          : out.bytes < 1024
            ? `${out.bytes} B`
            : out.bytes < 1048576
              ? `${(out.bytes / 1024).toFixed(1)} KB`
              : `${(out.bytes / 1048576).toFixed(1)} MB`,
    },
    {
      k: "产出次数",
      v: out.jobs > 1 ? `${out.jobs} 次（后一轮在原文件上更新）` : "1 次",
    },
    { k: "工单", v: `${out.job.id}${out.job.teamName ? ` · ${out.job.teamName}` : ""}` },
    { k: "文件名", v: name },
  ];
  return createPortal(
    <div className="mdetail-overlay" onClick={onClose} role="presentation">
      <div className="mdetail-card" role="dialog" aria-label={t("ledger.outputOwner")} onClick={(e) => e.stopPropagation()}>
        <header className="mdetail-hd">
          <Icon name="pkg" size="sm" />
          <div className="mdetail-id">
            <b>{name}</b>
            <span className="mdetail-role">{out.job.projectName || "未关联项目"}</span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t("common.close")}>
            <Icon name="x" size="sm" />
          </button>
        </header>
        <div className="mdetail-body">
          <section className="mdetail-sec">
            <h4 className="mdetail-sec-h">{t("ledger.sectionProducer")}</h4>
            <dl className="mdetail-dl">
              {rows.map((r) => (
                <div className="mdetail-row" key={r.k}>
                  <dt>{r.k}</dt>
                  <dd>{r.v}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section className="mdetail-sec">
            <h4 className="mdetail-sec-h">{t("ledger.sectionLocation")}</h4>
            <dl className="mdetail-dl">
              <div className="mdetail-row">
                <dt>{t("ledger.path")}</dt>
                <dd className="mono">{out.abs}</dd>
              </div>
            </dl>
          </section>
        </div>
      </div>
    </div>,
    document.body,
  );
}

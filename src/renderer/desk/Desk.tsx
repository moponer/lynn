import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type CaptureShot, type FeedCard, type PermissionMode } from "../../shared/contract";
import { jobsInThread, type Desk, type OpenPreview } from "./model";

import { AmbientLayer } from "./AmbientLayer";
import { useStageVisible } from "../components/stage-visibility";
import type { AmbientMode, AmbientParams } from "../../shared/ambient";
import { PreviewDrawer } from "../components/PreviewDrawer";
import { RefMenu } from "./Menus";
import { Ledger } from "./Ledger";
import { PluginWorkbench, type UiPluginEntry } from "./ui-host";
import { Roster } from "./Roster";
import { Sheet } from "./Sheet";
import { ComposerZone } from "./Composer";
import { PendingStrip } from "./PendingStrip";
import { ReviewDesk } from "./Review";
import { TopRail } from "./TopRail";
import type { StageView, StageViewOption } from "../components/StageSwitch";
import { CommandPalette, KeymapOverlay } from "./Palette";

// ============================ LEDGER ============================

// ============================ SHEET ============================

// ============================ ROSTER + SEAL ============================


// ============================ COMPOSER ============================

// ============================ REVIEW DESK（场景 2） ============================

// ============================ DESK ============================

export function DeskView({
  desk,
  permission,
  configured,
  ambient,
  ambientMode,
  onPermission,
  onSend,
  onAbort,
  onQueue,
  onDecision,
  onDecisionResolve,
  onFileSearch,
  onFeedAction,
  onOpenSettings,
  onPickProject,
  onRenameProject,
  onClearWorkspace,
  onUseDefaultWorkspace,
  onAddReadRoots,
  onRemoveReadRoot,
  onTrustProject,
  onStandby,
  onNew,
  onUndo,
  onThread,
  onThreadNew,
  onThreadSearch,
  onThreadRename,
  onThreadRemove,
  onThreadPin,
  onAnnounce,
  onHalt,
  onTaskFeed,
  onCreateTeam,
  onManageTeam,
  onOpenCapability,
  onCancelTask,
  onDismissTask,
  onRemoveTask,
  onGrantRead,
  onRevokeRead,
  onSnapshotProject,
  onExportTask,
  onOpenDeliverable,
  onRevealDeliverable,
  onRemoveDeliverable,
  captureShot,
  stage,
  stageViews,
  onStage,
}: {
  desk: Desk;
  permission: PermissionMode;
  configured: boolean;
  ambient: AmbientParams;
  ambientMode: AmbientMode;
  onPermission: (m: PermissionMode) => void;
  /** 发送结果：null = 成功，字符串 = 失败原因（输入台等结果才清草稿） */
  onSend: (
    text: string,
    mode: "queue" | "steer",
    attachments?: { files?: string[]; images?: { name: string; data: string }[] },
  ) => void | Promise<string | null>;
  /** 项目工作区文件检索（@ 提及补全，M1-16） */
  onFileSearch?: (q: string) => Promise<{ path: string; size: number }[]>;
  onAbort: () => void;
  onQueue: (action: "clear" | "remove" | "update" | "now", id?: string, text?: string) => void;
  /** 裁决结果：null = 已受理，字符串 = 失败原因（审查台打回据此保留或放行三要素） */
  onDecision: (
    taskId: string,
    action: "approve" | "reject",
    reason?: { what: string; expect: string; deadline: string },
  ) => void | Promise<string | null>;
  onDecisionResolve: (id: string, action: "answer" | "start" | "revise" | "reject", text?: string, always?: boolean) => void;
  onFeedAction: (card: FeedCard) => void;
  onOpenSettings: () => void;
  /** 换当前会话的工作区 */
  onPickProject?: () => void;
  /** 改项目显示名（跟着项目走：所有绑在它上面的群一起变） */
  onRenameProject?: (name: string) => void;
  /** 这次不用工作区（产出落卷宗沙箱） */
  onClearWorkspace?: () => void;
  /** 使用设置里的默认工作区 */
  onUseDefaultWorkspace?: () => void;
  /** 给当前会话加只读目录（可多选） */
  onAddReadRoots?: () => void;
  onRemoveReadRoot?: (path: string) => void;
  /** 改当前项目的信任（项目级 MCP 与技能只在信任时生效） */
  onTrustProject?: (trusted: boolean) => void;
  onStandby: () => void;
  onNew?: () => void;
  onUndo?: () => void;
  /** 会话线程（M1-14） */
  onThread?: (id: string) => void;
  onThreadNew?: () => void;
  onThreadSearch?: (q: string) => Promise<{ id: string; title: string; hits: string[] }[]>;
  onThreadRename?: (id: string, title: string) => void;
  onThreadRemove?: (id: string) => void;
  /** 置顶 / 取消置顶（群列表微信式） */
  onThreadPin?: (id: string, pinned: boolean) => void;
  /** 写群公告（全局段） */
  onAnnounce?: (text: string) => void;
  /** 终止本群所有进行中的工作（2026-11-15）：成员停机 + 心跳/巡检/验收叫醒全停 */
  onHalt?: () => void;
  /** 工单往来（跨会话追溯）：工单出发会话 ≠ 当前会话时按 threadId 回读 */
  onTaskFeed?: (taskId: string) => Promise<{ cards: FeedCard[]; threadId?: string; threadTitle?: string }>;
  /** 建团队（§4.10.3 修正）：用户只给名字，ID 由系统生成 */
  onCreateTeam?: (name: string) => void;
  /** 打开「我的风铃 → 团队」：手动改岗位 / 移出成员 / 解散团队 */
  onManageTeam?: () => void;
  /** 打开设置的能力中心（工作台提示配套工具未启用时用） */
  onOpenCapability?: () => void;
  /** 停一张在跑的单 */
  onCancelTask?: (taskId: string) => void;
  /** 取消一张单（→ 归档带）/ 彻底删除（不可恢复） */
  onDismissTask?: (taskId: string) => void;
  onRemoveTask?: (taskId: string) => void;
  /** 只读授权：成员能读这个目录，写仍限工作区 */
  onGrantRead?: (taskId: string) => void;
  onRevokeRead?: (taskId: string) => void;
  /** 审查快照：把工作区复制进任务沙箱再跑测试（原项目不动） */
  onSnapshotProject?: (taskId: string) => void;
  /** 导出卷宗 zip */
  onExportTask?: (taskId: string) => void;
  /** 交付物右键菜单（2026-11-13）：打开文件 / 定位目录 / 移除 */
  onOpenDeliverable?: (taskId: string, ref: string) => void;
  onRevealDeliverable?: (taskId: string, ref: string) => void;
  onRemoveDeliverable?: (taskId: string, ref: string, deleteFile: boolean) => void;
  /** 全局快捷键截好的图（只进本轮随附；App 已按所属会话过滤，别群的截图不会传进来） */
  captureShot?: CaptureShot | null;
  /** 顶栏视图切换：任务台 / 全景台（固定在同一槽位，不浮在内容上） */
  /** 当前真正呈现的主视图 id（插件停用时由 App 回落，这里只透传给顶栏切换器） */
  stage: StageView;
  /** 可选主视图全列表（desk 恒在 + console + stage.view 插件） */
  stageViews: StageViewOption[];
  onStage: (v: StageView) => void;
}) {
  /** 本群的活（2026-11-15）：右栏印章、顶栏待办数、频道提示都只认它，别群的单不串进来。
   *  口径统一在 model.jobsInThread——全景台与态势球也走同一处，避免各写一遍后漂移。 */
  /**
   * 可见性走外部仓库（2026-11-21）：舞台 keep-alive 之后，隐藏那一栏被 <Freeze>
   * 冻住，props 不再更新 —— 但动效层必须知道"我在后台"，否则会一直全速画。
   */
  const deskVisible = useStageVisible("desk");
  const jobsHere = useMemo(() => jobsInThread(desk), [desk]);
  const waitingFirst = useMemo(() => {
    // 归档/已取消的单不能再被默认选中：否则左栏「工单 0」，主区却霸着一张旧单的详情，
    // 看起来像"凭空冒出一张单"（2026-11-11 修）。用户显式点归档项仍可打开。
    const live = jobsHere.filter((j) => j.group !== "archived");
    return live.find((j) => j.action !== "none") ?? live[0];
  }, [jobsHere]);
  /**
   * 群里可点名的人（@ 补全候选）：本群工单的承办成员排前面。
   * 本群先、别群后——群里 @ 一个听不见的人没有意义。
   */
  const mentionMembers = useMemo(() => {
    const inGroup = new Set(
      desk.jobs.filter((j) => j.threadId === desk.thread.id && j.member).map((j) => j.member as string),
    );
    return [...desk.members]
      .sort((a, b) => Number(inGroup.has(b.name)) - Number(inGroup.has(a.name)))
      .map((m) => ({ name: m.name, role: m.role }));
  }, [desk.jobs, desk.members, desk.thread.id]);
  /** 右键成员「@他说话」：把名字插进输入框（群聊模式） */
  const [atTarget, setAtTarget] = useState<{ name: string; nonce: number } | null>(null);
  /** 文字草稿按会话隔离的草稿匣（key=thread.id）：附件不入匣，切会话即清空 */
  const draftByThread = useRef(new Map<string, string>());
  const saveDraft = useCallback(
    (d: string) => {
      draftByThread.current.set(desk.thread.id, d);
    },
    [desk.thread.id],
  );
  /**
   * 插件命令把文本填进输入台（P11-1）。
   *
   * 为什么需要一个 state 而不是直接改 ref：`draftByThread` 是 ref（不触发渲染），
   * 而 `ComposerZone` 靠 `key` 重建来接收 `initialDraft`。要让新草稿立刻出现在
   * 输入台里，必须改 key 让它重建一次——`draftSeq` 就是这个"请重建"的信号。
   *
   * 为什么是"填进去"而不是"直接发送"：命令是省打字，不是代替用户决定。
   * 用户还能改几个字再发。
   */
  const [draftSeq, setDraftSeq] = useState(0);
  const runPluginPrompt = useCallback(
    (text: string) => {
      draftByThread.current.set(desk.thread.id, text);
      setDraftSeq((n) => n + 1);
    },
    [desk.thread.id],
  );
  // 默认永远是「会话频道」：用户与风铃的完整对话不会被任何工单抢走。
  // 需要拍板的单走右栏/频道提示，用户点开才切工单详情（2026-11-11 修）。
  const [activeId, setActiveId] = useState<string | undefined>(undefined);
  const [reviewId, setReviewId] = useState<string | null>(null);
  /** 窄窗（≤1280）右栏抽屉：顶栏「待办 (n)」开关 */
  const [rightOpen, setRightOpen] = useState(false);
  /**
   * 有新的「要你动手」的事到达时自动展开右栏：藏在抽屉里等于没看见。
   * 不只裁决——成员交了**待验收**的活同样要弹出来，否则用户只知道顶栏数字变了，还得自己找单。
   */
  const prevPending = useRef(0);
  useEffect(() => {
    const n = desk.decisions.length + jobsHere.filter((j) => j.action === "accept").length;
    if (n > prevPending.current) setRightOpen(true);
    prevPending.current = n;
  }, [desk.decisions.length, jobsHere]);
  // E6：Ctrl+K 命令面板 / Ctrl+/ 快捷键清单——能力实际存在就必须可发现
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [keymapOpen, setKeymapOpen] = useState(false);
  /** 内置预览抽屉：交付箱 / 证据链 / 验收标准三处共用，不启外部程序 */
  const [preview, setPreview] = useState<{ taskId: string; ref: string } | null>(null);
  const openPreview = useCallback<OpenPreview>((taskId, ref) => setPreview({ taskId, ref }), []);
  /** 当前打开的插件工作台（占满中栏：中栏 + 原右栏；关掉后回到会话与编制栏） */
  const [workbench, setWorkbench] = useState<UiPluginEntry | null>(null);
  const openWorkbench = useCallback((p: UiPluginEntry) => {
    setWorkbench(p);
    setRightOpen(false); // 插件页接管中栏，右栏必须让位；窄窗也不能再弹抽屉挡住它
  }, []);
  /**
   * 切群 / 切单 / 新建会话时退出工作台。
   *
   * 工作台是「当前会话视图」的一个区域，不是全局浮层：用户切到别的群，
   * 期望看到那个群的对话，而不是上一屏还挂着清理台。会话 id 或当前单变化
   * 都算离开当前视图；放在 effect 里，所有入口（左栏线程、工单、快捷键）都覆盖。
   */
  useEffect(() => {
    setWorkbench(null);
  }, [desk.thread.id, activeId]);
  /** 产物右键菜单（2026-11-13）：对话里的产物 chip 也能定位文件 / 复制路径 */
  const [refMenu, setRefMenu] = useState<{ taskId: string; ref: string; label: string; x: number; y: number } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        setCmdkOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.key === "/") {
        e.preventDefault();
        setKeymapOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const current = activeId ? desk.jobs.find((j) => j.id === activeId) : undefined;
  const reviewJob = desk.jobs.find((j) => j.id === reviewId);
  const pendingCount = desk.decisions.length + jobsHere.filter((j) => j.action === "accept").length;
  // 任务线分割用：jobId → 标题。按内容做键稳定引用，避免每帧新对象击穿 FeedView memo
  const jobTitlesKey = useMemo(() => desk.jobs.map((j) => `${j.id}\u0001${j.title}`).join("\u0002"), [desk.jobs]);
  const jobTitlesHere = useMemo(() => {
    const m: Record<string, string> = {};
    for (const j of desk.jobs) m[j.id] = j.title;
    return m;
  }, [jobTitlesKey]);

  // 选中的单被删掉/不再上台账时回到频道，别留一张"幽灵详情"在中间。
  useEffect(() => {
    if (activeId && !desk.jobs.some((j) => j.id === activeId)) setActiveId(undefined);
  }, [activeId, desk.jobs]);

  useEffect(() => {
    if (!rightOpen && !workbench) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setRightOpen(false);
      setWorkbench(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rightOpen, workbench]);

  if (reviewJob) {
    return (
      <>
        <ReviewDesk
        desk={desk}
        job={reviewJob}
        onBack={() => setReviewId(null)}
        onPreview={openPreview}
        onApprove={() => {
          onDecision(reviewJob.id, "approve");
          setReviewId(null);
        }}
        onReject={async (reason) => {
          // 适配层：把裁决结果（null=受理 / 字符串=失败原因）原样递给审查台，
          // 审查台只在真正成功（或权威快照打回轮次增加）时才显示"已打回"
          const r = await onDecision(reviewJob.id, "reject", reason);
          return r ?? null;
        }}
        />
        {preview && (
          <PreviewDrawer taskId={preview.taskId} fileRef={preview.ref} onClose={() => setPreview(null)} />
        )}
      </>
    );
  }

  return (
    <div className="scene">
      {/* 隐藏时直接关帧（不是"降档"）：舞台是 keep-alive 的，任务台切走后还在树上，
          降到 5fps 仍然在后台烧 GPU —— mode="off" 才真的不起 rAF（见 ambient.ts 的 frameInterval）。 */}
      <AmbientLayer params={ambient} mode={deskVisible ? ambientMode : "off"} standby={false} />
      <TopRail
        desk={desk}
        permission={permission}
        onPermission={onPermission}
        onOpenSettings={onOpenSettings}
        onUndo={onUndo}
        pending={pendingCount}
        rightOpen={rightOpen}
        onToggleRight={() => setRightOpen((v) => !v)}
        onPickProject={onPickProject}
        onClearWorkspace={onClearWorkspace}
        onUseDefaultWorkspace={onUseDefaultWorkspace}
        defaultWorkspace={desk.defaultWorkspace}
        onAddReadRoots={onAddReadRoots}
        onRemoveReadRoot={onRemoveReadRoot}
        onTrustProject={onTrustProject}
        stageViews={stageViews}
        stage={stage}
        onStage={onStage}
      />
      {rightOpen && !workbench && (
        <button type="button" className="right-backdrop only-narrow" aria-label="close" onClick={() => setRightOpen(false)} />
      )}
      <div className="body">
        <Ledger
          desk={desk}
          activeId={current?.id}
          onSelect={setActiveId}
          onThread={onThread}
          onThreadNew={onThreadNew}
          onThreadSearch={onThreadSearch}
          onThreadRename={onThreadRename}
          onThreadRemove={onThreadRemove}
          onThreadPin={onThreadPin}
          onCancelTask={onCancelTask}
          onDismissTask={onDismissTask}
          onRemoveTask={onRemoveTask}
          onGrantRead={onGrantRead}
          onRevokeRead={onRevokeRead}
          onSnapshotProject={onSnapshotProject}
          onExportTask={onExportTask}
          onPreview={openPreview}
          onOpenDeliverable={onOpenDeliverable}
          onRevealDeliverable={onRevealDeliverable}
          onRemoveDeliverable={onRemoveDeliverable}
          onOpenWorkbench={openWorkbench}
          />
        <main className={`center${workbench ? " center-plugin" : ""}`}>
          {workbench ? (
            <PluginWorkbench
              plugin={workbench}
              onClose={() => setWorkbench(null)}
              onOpenSettings={onOpenCapability}
            />
          ) : (
            <>
          <div className="sheet-wrap">
            <Sheet
              key={current?.id ?? "none"}
              job={current}
              feed={desk.feed}
              threadId={desk.thread.id}
              threadTitle={desk.threads.find((x) => x.id === current?.threadId)?.title}
              channelTitle={desk.thread.title}
              halted={desk.thread.halted}
              onHalt={onHalt}
              onTaskFeed={onTaskFeed}
              onThread={onThread}
              onFeedAction={onFeedAction}
              onExample={(t) => onSend(t, "queue")}
              onNewThread={onThreadNew}
              onBackToChannel={() => setActiveId(undefined)}
              pendingJob={waitingFirst ? { id: waitingFirst.id, title: waitingFirst.title } : undefined}
              onOpenJob={setActiveId}
              onPreview={openPreview}
              running={desk.running}
              project={{
                id: desk.workspaceProjectId,
                name: desk.workspaceProjectName ?? (desk.workspacePrimary ? desk.project : undefined),
                primary: desk.workspacePrimary,
                extras: desk.workspaceExtras,
              }}
              onPickProject={onPickProject}
              onRenameProject={onRenameProject}
              onRefMenu={(taskId, ref, label, x, y) => setRefMenu({ taskId, ref, label, x, y })}
              turn={desk.turn}
              ledger={desk.ledger}
              pendingCount={pendingCount}
              runningCount={desk.running.length}
              onOpenPending={() => {
                const first = desk.decisions[0]?.jobId ?? jobsHere.find((j) => j.action === "accept")?.id;
                if (first) setActiveId(first);
              }}
              onOpenLedger={() => window.dispatchEvent(new CustomEvent("lynn:open-ledger"))}
              jobTitles={jobTitlesHere}
            />
          </div>
          {/* Stage 3：待拍板独立条——钉在输入框上方，不再混进对话流水 */}
          <PendingStrip
            decisions={desk.decisions}
            jobs={jobsHere}
            onOpen={(jobId) => {
              if (jobId) setActiveId(jobId);
            }}
          />
          <ComposerZone
            // 会话 key 重建输入台（产品行为）：切会话时 @ 文件与图片附件随旧实例卸载清空，
            // 不会把 A 会话选的附件误发进 B 会话；文字草稿则按会话隔离——
            // 每个会话在草稿匣里各存一份，切回来接着写，不是一刀切清空。
            key={`${desk.thread.id || "none"}#${draftSeq}`}
            threadId={desk.thread.id}
            projectLabel={desk.workspaceProjectName ?? (desk.workspacePrimary ? desk.project : undefined)}
            onPickProject={onPickProject}
            onClearWorkspace={onClearWorkspace}
            onUseDefaultWorkspace={onUseDefaultWorkspace}
            onAddReadRoots={onAddReadRoots}
            onRemoveReadRoot={onRemoveReadRoot}
            onTrustProject={onTrustProject}
            workspacePrimary={desk.workspacePrimary}
            workspaceExtras={desk.workspaceExtras}
            defaultWorkspace={desk.defaultWorkspace}
            projectGated={desk.projectGated}
            projectTrusted={desk.projectTrusted}
            initialDraft={draftByThread.current.get(desk.thread.id) ?? ""}
            onDraftChange={saveDraft}
            configured={configured}
            turn={desk.turn}
            busyElsewhere={desk.busyElsewhere}
            queue={desk.queue}
            members={mentionMembers}
            pendingAt={atTarget}
            usage={desk.usage}
            tokensUsed={desk.tokensUsed}
            onStandby={onStandby}
            onSend={onSend}
            onFileSearch={onFileSearch}
            onAbort={onAbort}
            onQueue={onQueue}
            captureShot={captureShot}
          />
            </>
          )}
        </main>
        {!workbench && (
        <Roster
          desk={desk}
          current={current}
          onAccept={(id) => onDecision(id, "approve")}
          onReject={(id, reason) => onDecision(id, "reject", reason)}
          onOpenReview={(id) => setReviewId(id)}
          onPlan={(id, action, text, always) => onDecisionResolve(id, action, text, always)}
          onAnswer={(id, text) => onDecisionResolve(id, "answer", text)}
          onSelectJob={(id) => {
            setActiveId(id);
            setRightOpen(false);
          }}
          onCreateTeam={onCreateTeam}
          onManageTeam={onManageTeam}
          onAt={(name) => setAtTarget({ name, nonce: Date.now() })}
          onAnnounce={(text) => onAnnounce?.(text)}
          onThread={(id) => {
            setRightOpen(false);
            onThread?.(id);
          }}
          open={rightOpen}
        />
        )}
      </div>
      {cmdkOpen && (
        <CommandPalette
          desk={desk}
          onClose={() => setCmdkOpen(false)}
          onSelectJob={(id) => {
            setReviewId(null);
            setActiveId(id);
          }}
          onThread={(id) => {
            onThread?.(id);
          }}
          onOpenSettings={onOpenSettings}
          onStandby={onStandby}
          onNew={onNew}
          onPickProject={onPickProject}
          onClearWorkspace={onClearWorkspace}
          onAddReadRoots={onAddReadRoots}
          onRunPrompt={runPluginPrompt}
        />
      )}
      {keymapOpen && <KeymapOverlay onClose={() => setKeymapOpen(false)} />}
      {preview && (
        <PreviewDrawer taskId={preview.taskId} fileRef={preview.ref} onClose={() => setPreview(null)} />
      )}
      {refMenu && (
        <RefMenu
          taskId={refMenu.taskId}
          fileRef={refMenu.ref}
          label={refMenu.label}
          x={refMenu.x}
          y={refMenu.y}
          onClose={() => setRefMenu(null)}
          onOpen={() => {
            void window.lynn.rpc("evidence.open", { taskId: refMenu.taskId, ref: refMenu.ref });
            setRefMenu(null);
          }}
          onReveal={() => {
            void window.lynn.rpc("app.revealPath", { taskId: refMenu.taskId, ref: refMenu.ref });
            setRefMenu(null);
          }}
        />
      )}
    </div>
  );
}
 
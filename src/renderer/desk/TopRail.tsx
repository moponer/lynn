// 顶栏（2026-11-14）：Desk 与审查台都用它，所以独立成文件（放 Desk 里会造成循环引用）。
import { useRef, useState } from "react";
import { useT } from "../i18n";
import { Icon } from "../components/Icon";
import { WorkspaceMenu } from "./WorkspaceMenu";
import { WindowControls } from "../components/WindowControls";
import { Slot, SandboxHtml } from "./ui-host";
import { fmtTokens } from "./model";
import { UsageMeter } from "../components/UsageMeter";
import { ContextCapacityCard } from "../components/ContextCapacityCard";
import { StageSwitch, type StageView, type StageViewOption } from "../components/StageSwitch";
import type { Desk } from "./model";
import type { PermissionMode } from "../../shared/contract";
import type { I18nKey } from "../../shared/i18n-strings";

// ============================ TOP RAIL ============================

export function TopRail({
  desk,
  permission,
  onPermission,
  onOpenSettings,
  onUndo,
  pending,
  rightOpen,
  onToggleRight,
  mode = "desk",
  onBack,
  onPickProject,
  onClearWorkspace,
  onAddReadRoots,
  onRemoveReadRoot,
  onTrustProject,
  defaultWorkspace,
  onUseDefaultWorkspace,
  stage,
  stageViews,
  onStage,
}: {
  desk: Desk;
  permission: PermissionMode;
  onPermission: (m: PermissionMode) => void;
  onOpenSettings: () => void;
  onUndo?: () => void;
  /** 等你的件数（只在窄窗显示成按钮，宽屏右栏本来就一直看得见） */
  pending?: number;
  rightOpen?: boolean;
  onToggleRight?: () => void;
  mode?: "desk" | "review";
  /** 审查台返回任务台（E2）：唯一的深页面必须有显式出口，不能靠空态里的斜体链接 */
  onBack?: () => void;
  /** 换当前会话的工作区（项目根） */
  onPickProject?: () => void;
  /** 这次不用工作区（主根清空，产出落卷宗沙箱） */
  onClearWorkspace?: () => void;
  /** 给当前会话加只读目录（可多选） */
  onAddReadRoots?: () => void;
  /** 撤掉一个会话附加根 */
  onRemoveReadRoot?: (path: string) => void;
  /** 改当前项目的信任（项目级 MCP 与技能只在信任时生效） */
  onTrustProject?: (trusted: boolean) => void;
  /** 设置里的默认工作区（工作区菜单的「使用默认工作区」） */
  defaultWorkspace?: string;
  onUseDefaultWorkspace?: () => void;
  /** 当前主视图；只有 Desk 会传（审查台是深页面，不显示视图切换） */
  stage?: StageView;
  /** 可选主视图全列表：只剩一档时切换器整个不出现（2026-11-21 起为动态列表） */
  stageViews?: StageViewOption[];
  /** 切主视图：固定在品牌右侧，档位并列 */
  onStage?: (v: StageView) => void;
}) {
  const [wsMenu, setWsMenu] = useState(false);
  /** 菜单用 fixed 定位：顶栏与图纸都有 overflow / 层叠上下文，absolute 会被裁掉或盖住 */
  const [wsPos, setWsPos] = useState({ top: 0, left: 0 });
  const wsRef = useRef<HTMLDivElement | null>(null);
  const wsBtnRef = useRef<HTMLButtonElement | null>(null);
  const extras = desk.workspaceExtras;
  const t = useT();
  /** 没有工作区时不要把数据层兜底的"临时"印在芯片上（2026-11-20） */
  const wsLabel = desk.workspaceProjectName ?? (desk.workspacePrimary ? desk.project : t("top.noWorkspace"));
  /** 信任：只有目录里真有"被信任才生效"的东西时才给入口（2026-11-13） */
  const projectGated = desk.projectGated;
  const projectTrusted = desk.projectTrusted ?? false;
  return (
    <header
      className="rail-top"
      onDoubleClick={() => {
        // 拖拽区双击 = 最大化/还原（no-drag 控件不受影响）
        try {
          Promise.resolve(window.lynn.rpc("window.control", { action: "maximize" })).catch(() => undefined);
        } catch {
          /* 假桥环境下忽略 */
        }
      }}
    >
      <div className="brand">
        <div className="brand-mark" aria-hidden="true" />
        <div className="brand-name">{t("top.brand")}</div>
      </div>
      {mode !== "review" && onStage && (
        <StageSwitch views={stageViews ?? []} active={stage ?? "desk"} onSelect={onStage} />
      )}
      {mode === "review" && onBack && (
        <button type="button" className="ghost-btn" onClick={onBack} title={t("top.backTitle")}>
          <Icon name="undo" size="sm" /> {t("top.back")}
        </button>
      )}
      <div className="crumbs">
        {/* 工作区 chip：点开是"换目录 / 不用工作区 / 可读目录"三件事，不再只跳一次目录框 */}
        <div className="wsmenu-wrap" ref={wsRef}>
          <button
            type="button"
            ref={wsBtnRef}
            className="crumb-chip crumb-btn"
            onClick={() => {
              const r = wsBtnRef.current?.getBoundingClientRect();
              if (r) setWsPos({ top: r.bottom + 6, left: r.left });
              setWsMenu((v) => !v);
            }}
            title={desk.workspacePrimary ?? t("top.noWorkspaceHint")}
          >
            <Icon name="folder" size="sm" /> {wsLabel}
            {extras.length > 0 && <span className="wsmenu-badge">{extras.length}</span>}
            <Icon name="chev" size="sm" />
          </button>
          {wsMenu && (
            <WorkspaceMenu
              x={wsPos.left}
              y={wsPos.top}
              label={wsLabel}
              primary={desk.workspacePrimary}
              extras={extras}
              defaultWorkspace={defaultWorkspace}
              gated={projectGated}
              trusted={projectTrusted}
              onClose={() => setWsMenu(false)}
              ignore={wsRef}
              onPickProject={onPickProject}
              onClearWorkspace={onClearWorkspace}
              onUseDefault={onUseDefaultWorkspace}
              onAddReadRoots={onAddReadRoots}
              onRemoveReadRoot={onRemoveReadRoot}
              onTrustProject={onTrustProject}
            />
          )}
        </div>
      </div>
      <div className="spacer" />

      {/* 顶栏不再印工单号：左栏台账 + 右栏动态已经各有一处，第三个入口只是「—」这样的空占位 */}

      {/* 窄窗：右栏收成抽屉后，"等你拍板"必须有个进得去的入口（悬停边缘不算入口） */}
      {pending !== undefined && pending > 0 && onToggleRight && (
        <button
          type="button"
          className={`ghost-btn only-narrow pending-btn${rightOpen ? " on" : ""}`}
          onClick={onToggleRight}
          aria-pressed={rightOpen}
          title={t("top.pendingHint")}
        >
          <Icon name="shield" size="sm" /> {t("top.pending", { n: pending })}
        </button>
      )}

      {/* 审查台是深页面：权限档在这里是死按钮，干脆不渲染（E2） */}
      {mode !== "review" && (
        <>
          <div className="seg">
            {PERMISSIONS.map((p) => (
              <button
                type="button"
                key={p.mode}
                aria-pressed={permission === p.mode}
                className={`seg-item${p.mode === "full" ? " danger" : ""}${permission === p.mode ? " on" : ""}`}
                onClick={() => onPermission(p.mode)}
                title={t("top.switchTo", { label: t(p.labelKey) })}
              >
                {t(p.labelKey)}
              </button>
            ))}
          </div>

        </>
      )}

      {/* status.bar 卡槽：官方受限组件（用量读数） */}
      <Slot
        slot="status.bar"
        render={(p) =>
          p.html ? (
            <SandboxHtml plugin={p} width={132} height={26} />
          ) : p.sandbox ? null : (
            <span className="st st-idle" title={p.description ?? p.name}>
              {p.name} {fmtTokens(desk.tokensUsed)}
            </span>
          )
        }
      />

      {/* D3：会话级预算——真的配了软上限才出现（浅绿=预算的唯一样式归属，不画假数据） */}
      {desk.budget && (
        <span
          className={`budget-chip${desk.budget.spent >= desk.budget.soft ? " over" : ""}`}
          title={t("top.budgetTitle", {
            used: fmtTokens(desk.budget.spent),
            total: fmtTokens(desk.budget.soft),
          })}
        >
          {t("top.budget")} {Math.round((desk.budget.spent / desk.budget.soft) * 100)}%
        </span>
      )}

      {/* 用量计：会话 token 消耗 + 缓存命中率 + 上下文，点开看明细。
          替代原来的「上下文 12 格仪表 + 缓存命中率徽章」两个分散元素，口径统一（D3）。 */}
      <UsageMeter usage={desk.usage} budget={desk.budget} tokensUsed={desk.tokensUsed} />

      {/* 上下文容量卡（2026-11-21）：点开看上下文构成 + 全员（含成员）token 消耗。
          放在用量计旁边——都是"花了多少、花在哪"的入口，口径互相补足，不互相取代。 */}
      {desk.capacity && <ContextCapacityCard capacity={desk.capacity} />}

      {desk.turn.canUndo && onUndo && (
        <button
          className="ghost-btn"
          onClick={onUndo}
          title={t("top.undoTitle", { files: (desk.turn.changedFiles ?? []).join("、") })}
        >
          <Icon name="undo" size="sm" /> {t("top.undo")}
        </button>
      )}
      {mode !== "review" && (
        <>
          <button className="ghost-btn" onClick={onOpenSettings} title={t("top.settings")}>
            <Icon name="user" size="sm" /> {t("top.settings")}
          </button>
        </>
      )}
      {/* 自绘窗口按钮（frame:false）：拖拽由 .rail-top 的 -webkit-app-region: drag 提供 */}
      <WindowControls />
    </header>
  );
}

/**
 * 任务台（Dispatch Desk）—— 设计规范 §4 的三栏骨架：
 * 台账 258 / 图纸 flex / 编制表 384，底部指令台。
 * 三种声音：成员产出（等宽）/ 风铃（纸边批注）/ 你（朱砂印章）。
 */

export const PERMISSIONS: { mode: PermissionMode; labelKey: I18nKey; en: string }[] = [
  { mode: "plan", labelKey: "perm.plan", en: "PLAN" },
  { mode: "ask", labelKey: "perm.ask", en: "ASK" },
  { mode: "auto", labelKey: "perm.auto", en: "AUTO" },
  { mode: "full", labelKey: "perm.full", en: "FULL" },
];

// 工作区菜单（2026-11-20）：顶栏与输入台共用同一份。
//
// 用户的原话是"点工作区应该先出菜单，本次会话不设工作区、手动选择工作区等"。
// 以前输入台的芯片直接弹系统目录框——想"这单先不用工作区"的人被逼着先选一个目录，
// 所以菜单把"不设工作区"放第一项，选目录只是其中一种动作。
import type { RefObject } from "react";
import { useT } from "../i18n";
import { Icon } from "../components/Icon";
import { Menu, MenuCap } from "../components/Menu";

export interface WorkspaceExtra {
  path: string;
  mode: "rw" | "ro";
  label?: string;
}

export function WorkspaceMenu({
  x,
  y,
  label,
  primary,
  extras,
  defaultWorkspace,
  gated,
  trusted,
  onClose,
  onPickProject,
  onClearWorkspace,
  onUseDefault,
  onAddReadRoots,
  onRemoveReadRoot,
  onTrustProject,
  ignore,
}: {
  x: number;
  y: number;
  /** 菜单头的显示名（当前工作区名，或"无工作区"） */
  label: string;
  primary?: string;
  extras: WorkspaceExtra[];
  /** 设置里的默认工作区：有才给"使用默认工作区" */
  defaultWorkspace?: string;
  gated?: { mcp?: boolean; skills?: boolean };
  trusted?: boolean;
  onClose: () => void;
  onPickProject?: () => void;
  onClearWorkspace?: () => void;
  onUseDefault?: () => void;
  onAddReadRoots?: () => void;
  onRemoveReadRoot?: (path: string) => void;
  onTrustProject?: (trusted: boolean) => void;
  ignore?: RefObject<HTMLElement>;
}) {
  const t = useT();
  const shortName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
  /** 信任：只有目录里真有"被信任才生效"的东西时才给入口（2026-11-13） */
  const gatedHere = Boolean(gated?.mcp || gated?.skills);
  const pick = (fn?: () => void) => () => {
    onClose();
    fn?.();
  };
  return (
    <Menu
      x={x}
      y={y}
      estW={300}
      estH={360}
      className="wsmenu"
      label={t("top.workspaceMenu")}
      onClose={onClose}
      ignore={ignore}
    >
      {/* 头：先回答"这是哪个目录"，再列能做的事 */}
      <div className="jobmenu-h">
        <Icon name="folder" size="sm" />
        <span className="jobmenu-title">{label}</span>
      </div>
      <div className="jobmenu-sub mono" title={primary ?? undefined}>
        {primary ?? t("top.noWorkspaceHint")}
      </div>
      <button type="button" role="menuitem" className={`jobmenu-item${primary ? "" : " lead"}`} onClick={pick(onClearWorkspace)}>
        {t("top.noWorkspaceNow")}
        {!primary && <span className="wsmenu-badge">✓</span>}
      </button>
      <button type="button" role="menuitem" className={`jobmenu-item${primary ? " lead" : ""}`} onClick={pick(onPickProject)}>
        {t("top.pickWorkspace")}
      </button>
      {defaultWorkspace && (
        <button type="button" role="menuitem" className="jobmenu-item" onClick={pick(onUseDefault)} title={defaultWorkspace}>
          {t("top.useDefaultWorkspace")}
          <span className="wsmenu-badge mono">{shortName(defaultWorkspace)}</span>
        </button>
      )}
      {gatedHere && onTrustProject && (
        <>
          <MenuCap>{t("top.thisProject")}</MenuCap>
          <button
            type="button"
            role="menuitem"
            className="jobmenu-item"
            onClick={pick(() => onTrustProject(!trusted))}
            title={
              trusted
                ? "取消信任：项目级 MCP 与技能不再加载"
                : "信任：加载这个目录里的项目级 MCP 与技能（项目级 MCP 会启动外部进程）"
            }
          >
            {trusted ? "取消信任这个项目" : "信任这个项目"}
            <span className="wsmenu-badge">
              {[gated?.mcp && "MCP", gated?.skills && "技能"].filter(Boolean).join(" + ")}
            </span>
          </button>
        </>
      )}
      <MenuCap>{t("top.readRoots")}</MenuCap>
      {extras.length === 0 && <div className="wsmenu-empty">{t("top.noReadRoots")}</div>}
      {extras.map((x2) => (
        <div className="wsmenu-row" key={x2.path}>
          <span className="nm" title={t("top.rootModeTitle", { path: x2.path, mode: x2.mode === "rw" ? t("top.writable") : t("top.readOnly") })}>
            {x2.label ?? shortName(x2.path)}
            {x2.mode === "rw" && <b className="rw">{t("top.writable")}</b>}
          </span>
          {onRemoveReadRoot && (
            <button type="button" className="wsmenu-x" title={t("top.removeRoot")} onClick={() => onRemoveReadRoot(x2.path)}>
              ×
            </button>
          )}
        </div>
      ))}
      {onAddReadRoots && (
        <button type="button" role="menuitem" className="jobmenu-item" onClick={pick(onAddReadRoots)}>
          {t("top.addReadRoot")}
        </button>
      )}
    </Menu>
  );
}

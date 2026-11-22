// 主视图切换：任务台 / 全景台 / 插件整屏视图（stage.view，2026-11-21 契约升级）。
//
// 位置固定：两套顶栏都把它放在品牌右侧的同一格，属于标题栏而不是内容层。
// 视图列表是动态的：desk 恒在；console 只有插件占 stage.console 时出现；
// 占 stage.view 的 U 档插件（整屏 iframe 视图）按声明顺序排在后面。
// 可用性判定在调用方（App）：插件被禁用就从列表里消失，本地记的旧选择自动回落，
// 这里只负责"画列表 + 表达选中态"，不做任何假设。
import { useT } from "../i18n";

/**
 * 舞台视图 id："desk" / "console" / 占 stage.view 的插件 id。
 * 插件 id 是反向域名（lynn.x.y），不会撞上两个保留名；存本地、失效自动回落。
 */
export type StageView = string;

export interface StageViewOption {
  /** StageView id（desk / console / 插件 id） */
  id: string;
  /** 切换器里显示的名字：desk/console 走 i18n，插件用它的 name */
  label: string;
}

export function StageSwitch({
  views,
  active,
  onSelect,
}: {
  /** 可选视图全列表（含当前项）；只剩一档时整个切换器不出现 */
  views: StageViewOption[];
  /** 当前真正呈现的视图 id（不是本地偏好——插件停用时由调用方回落） */
  active: string;
  onSelect: (id: string) => void;
}) {
  const t = useT();
  if (views.length <= 1) return null;
  return (
    <div className="stage-switch" role="group" aria-label={t("app.viewSwitch")}>
      {views.map((v) => (
        <button
          key={v.id}
          type="button"
          aria-pressed={active === v.id}
          className={active === v.id ? "on" : undefined}
          onClick={() => onSelect(v.id)}
          title={v.label}
        >
          {v.label}
        </button>
      ))}
    </div>
  );
}

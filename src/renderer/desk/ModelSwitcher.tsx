import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { Icon } from "../components/Icon";
import { VendorBadge } from "../components/VendorBadge";
import { Menu } from "../components/Menu";
import type { ModelEntryView } from "../../shared/contract";
import "../styles/model-switcher.css";

/**
 * 顶栏模型切换器（2026-11-19）：让用户**看得见当前用的什么模型**，并就地切换。
 *
 * 之前只有设置页有模型选择，对话界面既不知道当前模型、也无法切换——
 * 而"当前是哪个模型"是每次对话的前提，不该藏进设置。
 *
 * 口径（与设置页一致，来自同一个 model.list RPC）：
 *  · activeModelId  = 真正生效的那个（跟随全局默认时就是默认模型）
 *  · threadModelId  = 本对话显式指定的（null = 跟随全局）
 *  · setThread(null) = 取消本对话覆盖，回到全局默认
 *
 * 交互：点芯片展开菜单，选模型即切本对话；菜单里单列一行"跟随全局默认"。
 * 切换后只刷新自己的状态——模型库本身由设置页管，这里不提供增删改。
 */
/**
 * 显示「模型名」，而不是「供应商名」（2026-11-23 用户）。
 *
 * 历史原因：未命名模型落盘时会回落到 provider（供应商），
 * 芯片上于是显示成 "MiniMax" / "DeepSeek" 这类供应商名，而不是真正的模型。
 * 现在优先用 model（真正的模型名）；只有 label 是用户自起的别名
 * （既不是供应商、也不等于模型名）时才用别名。
 */
function modelNameOf(m?: ModelEntryView): string {
  if (!m) return "";
  const label = (m.label ?? "").trim();
  const model = (m.model ?? "").trim();
  const provider = (m.provider ?? "").trim();
  if (label && label !== provider && label !== model) return label;
  return model || label || provider;
}

export function ModelSwitcher({ threadId }: { threadId?: string }) {
  const t = useT();
  const [models, setModels] = useState<ModelEntryView[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [threadId2, setThreadId2] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const btnRef = useRef<HTMLButtonElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await window.lynn.rpc("model.list");
      setModels(Array.isArray(r.models) ? r.models : []);
      setActiveId(r.activeModelId ?? null);
      setThreadId2(r.threadModelId ?? null);
    } catch {
      // 没有内核（预览/测试）时不装懂：显示"未配置"
    }
  }, []);

  // 换会话时重拉：threadModelId 是"当前会话"的，切换会话后必须更新
  useEffect(() => { void load(); }, [load, threadId]);

  // 设置页改了模型后同步刷新（设置页保存/切换会广播这个事件）
  useEffect(() => {
    const on = () => void load();
    window.addEventListener("lynn:models", on);
    return () => window.removeEventListener("lynn:models", on);
  }, [load]);

  const pick = async (id: string | null) => {
    setBusy(true);
    setOpen(false);
    try {
      await window.lynn.rpc("model.setThread", { id });
      await load();
    } finally {
      setBusy(false);
    }
  };

  const current = models.find((m) => m.id === activeId);
  const explicit = threadId2 !== null;

  return (
    <div className="model-switch" ref={wrapRef}>
      <button
        type="button"
        ref={btnRef}
        className={`model-chip${explicit ? " explicit" : ""}`}
        disabled={busy}
        title={
          current
            ? `${modelNameOf(current)} · ${current.provider}${explicit ? "（本对话指定）" : "（跟随全局默认）"}`
            : t("model.topNone")
        }
        onClick={() => {
          const r = btnRef.current?.getBoundingClientRect();
          if (r) setPos({ top: r.bottom + 6, left: r.left });
          setOpen((v) => !v);
        }}
      >
        <VendorBadge provider={current?.provider} label={current?.label} baseUrl={current?.baseUrl} size={16} />
        <span className="model-chip-name">{modelNameOf(current) || t("model.topNone")}</span>
        {explicit && <span className="model-chip-tag">{t("model.topThread")}</span>}
        <Icon name="chev" size="xs" />
      </button>

      {open && (
        <Menu
          x={pos.left}
          y={pos.top}
          estW={320}
          estH={Math.min(420, 80 + models.length * 56)}
          label={t("model.topTitle")}
          onClose={() => setOpen(false)}
          ignore={wrapRef}
          className="modelmenu"
        >
          <div className="jobmenu-h">
            <Icon name="cpu" size="sm" />
            <span className="jobmenu-title">{t("model.topTitle")}</span>
          </div>
          <div className="jobmenu-sub mono">
            {t("model.topCurrent", { name: modelNameOf(current) || t("model.topNone") })}
          </div>
          <div className="jobmenu-sep" />
          {models.length === 0 && <p className="sf-empty">{t("model.topEmpty")}</p>}
          {models.map((m) => (
            <button
              key={m.id}
              type="button"
              role="menuitem"
              className={`jobmenu-item model-item${m.id === activeId ? " on" : ""}`}
              onClick={() => void pick(m.id)}
            >
              <VendorBadge provider={m.provider} label={m.label} baseUrl={m.baseUrl} size={20} />
              {/* 名称与 id 分两行：id 是"这一行到底是哪个模型"的唯一凭据，不能挤在 10px 的 <small> 里 */}
              <span className="model-item-text">
                <span className="jobmenu-title">
                  {modelNameOf(m)}
                  {m.isDefault && <em className="jobmenu-badge">{t("model.topDefault")}</em>}
                </span>
                {/* 标题已是模型名时只补供应商；标题是自起别名时把真实模型号也带上，
                    别丢「这一行到底是哪个模型」这个唯一凭据。 */}
                <span className="mono model-item-meta">
                  {modelNameOf(m) === (m.model ?? "").trim() ? m.provider : `${m.provider} / ${m.model}`}
                </span>
              </span>
              {m.id === activeId && <Icon name="check" size="sm" />}
            </button>
          ))}
          {threadId2 !== null && (
            <>
              <div className="jobmenu-sep" />
              <button type="button" role="menuitem" className="jobmenu-item" onClick={() => void pick(null)}>
                <Icon name="undo" size="sm" />
                <span className="jobmenu-title">{t("model.topFollow")}</span>
              </button>
            </>
          )}
        </Menu>
      )}
    </div>
  );
}

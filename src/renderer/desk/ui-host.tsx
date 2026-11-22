import { useCallback, useEffect, useRef, useState } from "react";
import type { KernelEvent } from "../../shared/contract";
import {
  STAGE_ACTION_DEFS,
  STAGE_SNAPSHOT_DEBOUNCE_MS,
  isStageActionMsg,
  isStageExitMsg,
  isStageReadyMsg,
  stageActionResultMsg,
  stageEventMsg,
  stageInitMsg,
  stageSnapshotMsg,
  type StageHostMsg,
} from "../../shared/stage-bridge";
import { StageSwitch, type StageViewOption } from "../components/StageSwitch";
import { WindowControls } from "../components/WindowControls";
import { BUILTIN_UI_PLUGINS, enabledUiPlugins, pluginsForSlot, type UiPluginManifest, type UiSlot } from "../../shared/ui-plugin";
import type { Desk } from "./model";
import { PluginBoundary } from "../components/PluginBoundary";
import { useT } from "../i18n";
import { Icon } from "../components/Icon";

/**
 * U 插件宿主（计划书 §4.2.4）。
 *
 * - 官方受限组件：直接渲染在宿主里（受信）；
 * - 第三方：一律 iframe sandbox（allow-scripts，无 allow-same-origin、无外联），
 *   只通过 postMessage 与宿主通信，宿主校验 e.source 才收。
 * - 磁盘插件：主进程扫描 `~/.lynn/plugins/*`，只把校验过的 manifest + iframe 文档交给渲染层。
 */

/**
 * 磁盘插件的 iframe 文档有两个通道：
 *  · url —— `lynn-plugin://<id>/<entry>`（首选；文档不继承宿主 CSP，插件脚本能跑）；
 *  · html —— 兜底（预览/没有协议宿主时用 srcDoc）。
 */
export type UiPluginEntry = UiPluginManifest & { html?: string; url?: string; fromDisk?: boolean };

const KEY_DISABLED = "lynn.ui.disabled";
/** 设置面板改动插件启停后广播：顶栏/指令台/全景台即时生效 */
export const UI_PLUGINS_EVENT = "lynn:ui-plugins";

function readDisabled(): string[] {
  try {
    const raw = localStorage.getItem(KEY_DISABLED);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

/** 启停状态 + 磁盘插件（全局一份；设置面板改动后广播事件，顶栏/指令台即时生效） */
export function useUiPlugins(): {
  all: UiPluginEntry[];
  enabled: UiPluginEntry[];
  disabled: string[];
  errors: string[];
  toggle: (id: string) => void;
} {
  const [disabled, setDisabled] = useState<string[]>(readDisabled);
  const [disk, setDisk] = useState<UiPluginEntry[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [rev, setRev] = useState(0);

  useEffect(() => {
    const on = () => {
      setDisabled(readDisabled());
      // 主进程的启停（_state.json）也在这条事件上，重拉一次让卡槽跟着变
      setRev((n) => n + 1);
    };
    window.addEventListener(UI_PLUGINS_EVENT, on);
    window.addEventListener("storage", on);
    return () => {
      window.removeEventListener(UI_PLUGINS_EVENT, on);
      window.removeEventListener("storage", on);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const r = await window.lynn.rpc("ui.plugins");
        if (!alive || !r) return;
        const list = Array.isArray(r.plugins) ? r.plugins : [];
        setDisk(list.map((p) => ({ ...p, fromDisk: true })));
        setErrors(Array.isArray(r.errors) ? r.errors : []);
      } catch {
        // 没有内核（预览/测试）时只保留内置示例
      }
    })();
    return () => {
      alive = false;
    };
  }, [rev]);

  const builtin: UiPluginEntry[] = BUILTIN_UI_PLUGINS.map((p) => ({ ...p }));
  const seen = new Set(builtin.map((p) => p.id));
  const all = [...builtin, ...disk.filter((p) => !seen.has(p.id))];

  const toggle = (id: string) => {
    const next = readDisabled().includes(id) ? readDisabled().filter((x) => x !== id) : [...readDisabled(), id];
    localStorage.setItem(KEY_DISABLED, JSON.stringify(next));
    window.dispatchEvent(new Event(UI_PLUGINS_EVENT));
    setDisabled(next);
  };

  return {
    all,
    // 主进程判为停用的（_state.json）一律不渲染：卡槽的单一真相在主进程
    enabled: enabledUiPlugins(all, disabled).filter((p) => p.enabled !== false),
    disabled,
    errors,
    toggle,
  };
}

/**
 * 某个卡槽上的插件（按声明顺序）。
 *
 * 2026-11-17 P9-1：每个插件渲染位都套一层 `PluginBoundary`。
 *
 * 为什么必须在这里做而不是在调用处：卡槽有 8 个，调用处分散在 Composer/TopRail/
 * CapabilityCenter 等地方——指望每个调用处都记得套边界，迟早会漏一个。
 * 放在 `Slot` 里，**只要走卡槽就自动有隔离**，这是结构上的保证而不是纪律上的。
 *
 * 一个插件崩了：只留一张可读的错误卡（含插件 id + 摘要 + 重试/停用），
 * 同卡槽的其它插件与整个界面照常工作。
 */
export function Slot({
  slot,
  render,
  onDisable,
}: {
  slot: UiSlot;
  render: (p: UiPluginEntry) => React.ReactNode;
  /** 停用回调（可选）：崩了的插件要能一键关掉，不该逼用户去设置页翻 */
  onDisable?: (id: string) => void;
}) {
  const { enabled } = useUiPlugins();
  return (
    <>
      {pluginsForSlot(enabled, slot).map((p) => {
        const entry = p as UiPluginEntry;
        return (
          <PluginBoundary
            key={entry.id}
            pluginId={entry.id}
            pluginName={entry.name}
            {...(onDisable ? { onDisable: () => onDisable(entry.id) } : {})}
          >
            {render(entry)}
          </PluginBoundary>
        );
      })}
    </>
  );
}

/** 磁盘插件的 iframe 宿主：只下发颜色 Token，只收 action/resize */
export function SandboxHtml({
  plugin,
  width = 150,
  height = 32,
  onAction,
}: {
  plugin: UiPluginEntry;
  width?: number;
  height?: number;
  onAction?: (label: string) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);

  /** 把宿主当前主题色发给 iframe：iframe 的画布不会自己变透明，必须被"涂成宿主底色" */
  const pushTheme = useCallback((target: HTMLIFrameElement | null) => {
    if (!target?.contentWindow) return;
    const css = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
    target.contentWindow.postMessage(
      {
        lynn: true,
        type: "init",
        plugin: plugin.id,
        theme: {
          // 关键：bg 是"这个 iframe 该涂的底色"，等于它坐在哪块面上
          bg: css("--desk-2") || css("--desk"),
          desk: css("--desk"),
          desk2: css("--desk-2"),
          sheet: css("--sheet-3"),
          ink: css("--ink"),
          ink3: css("--ink-3"),
          ink4: css("--ink-4"),
          rule: css("--rule"),
          ok: css("--ok"),
          warn: css("--brass"),
          danger: css("--seal"),
          pillBg: css("--hover-bg-2") || css("--rule-soft"),
          pillBgHover: css("--edge"),
        },
      },
      "*",
    );
  }, [plugin.id]);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const d = e.data as { lynn?: boolean; type?: string; label?: string; height?: number };
      if (!d || d.lynn !== true) return;
      if (d.type === "action" && d.label && onAction) onAction(String(d.label).slice(0, 40));
      if (d.type === "resize" && d.height) {
        frame.current.style.height = `${Math.min(80, Math.max(20, d.height))}px`;
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [onAction]);

  /** 主题切换时重新下发（深/浅色切换不必重载 iframe） */
  useEffect(() => {
    pushTheme(frame.current);
  }, [pushTheme]);

  return (
    <iframe
      ref={frame}
      title={plugin.name}
      /* scrolling="no"：状态栏卡槽是固定高度的小件，出现滚动条上/下箭头
         （2026-11-19 现场：132×22 的槽里塞了 28px 的内容，Chromium 画出
         了两个箭头按钮 + 把内容糊成一片）——宁可不滚，也不让人看见滚动条 */
      scrolling="no"
      sandbox="allow-scripts"
      // 首选协议 URL：srcDoc 继承宿主 CSP（script-src 'self'），插件内联脚本会被整段拦掉。
      // 只有拿不到 URL（内置示例/预览）时才退回 srcDoc。
      {...(plugin.url ? { src: plugin.url } : { srcDoc: plugin.html ?? "" })}
      onLoad={() => pushTheme(frame.current)}
      // colorScheme: "transparent" —— iframe 的默认画布是白色，即使文档里写
      // background: transparent 也不生效（2026-11-19 实机：深色主题下胶囊底下是一块惨白板）。
      // 显式允许透明 + 让 UA 按宿主主题渲染表单控件与滚动条。
      style={{
        border: 0,
        width,
        height,
        background: "transparent",
        colorScheme: "normal",
        verticalAlign: "middle",
        overflow: "hidden",
        display: "block",
      }}
    />
  );
}

/** 内置第三方示例：iframe 里的按钮只发 postMessage，绝不碰宿主 DOM */
export function SandboxAction({
  plugin,
  onAction,
}: {
  plugin: UiPluginEntry;
  onAction: (label: string) => void;
}) {
  const t = useT();
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const d = e.data as { lynn?: boolean; plugin?: string; type?: string; label?: string };
      if (!d || d.lynn !== true || d.plugin !== plugin.id) return;
      if (d.type === "action" && d.label) onAction(String(d.label).slice(0, 40));
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [plugin.id, onAction]);

  // 磁盘插件用自己的 iframe 文档；内置示例用下面的最小文档
  if (plugin.html) return <SandboxHtml plugin={plugin} width={128} height={32} onAction={onAction} />;

  const srcDoc = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
  html,body{margin:0;background:transparent;font:12px/1.4 "Segoe UI","PingFang SC",sans-serif;overflow:hidden}
  button{border:0;border-radius:5px;padding:6px 10px;cursor:pointer;background:#2a3745;color:#e4eaef;font:inherit}
  button:hover{filter:brightness(1.1)}
</style></head><body>
<button id="b" title=${JSON.stringify(t("uihost.demoTitle"))}>⏱ ${t("uihost.demoAction")}</button>
<script>
  const b = document.getElementById('b');
  const send = (m) => parent.postMessage(Object.assign({ lynn: true, plugin: ${JSON.stringify(plugin.id)} }, m), '*');
  b.addEventListener('click', () => send({ type: 'action', label: ${JSON.stringify(t("uihost.demoAction"))} }));
  window.addEventListener('message', (e) => {
    const d = e.data || {};
    if (d.type !== 'init' || !d.theme) return;
    if (typeof d.theme.desk === 'string') document.body.style.background = d.theme.desk;
    if (typeof d.theme.sheet === 'string') b.style.background = d.theme.sheet;
    if (typeof d.theme.ink === 'string') b.style.color = d.theme.ink;
  });
  send({ type: 'resize', height: 32 });
</script></body></html>`;

  return (
    <iframe
      ref={frame}
      title={plugin.name}
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      onLoad={() => {
        const css = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
        frame.current?.contentWindow?.postMessage(
          { lynn: true, plugin: plugin.id, type: "init", theme: { desk: css("--desk"), sheet: css("--sheet-3"), ink: css("--ink") } },
          "*",
        );
      }}
      style={{ border: 0, width: 128, height: 32, background: "transparent", verticalAlign: "middle" }}
    />
  );
}

/**
 * stage.view 整屏舞台宿主（2026-11-21 契约升级）。
 *
 * 占 stage.view 的 U 档插件自带整份 iframe 文档，铺满主舞台——与任务台 / 全景台
 * 并列出现在 StageSwitch 里，换视图 = 换掉主区那一个节点。
 *
 * 数据从哪来（与 ConsoleViewProps 同一条纪律：视图不自己取数）：
 *  · App 把与任务台/全景台同一份 Desk 模型推下来（stage-snapshot，150ms 尾沿合并）；
 *  · 内核事件原样转发（stage-event）：流式补字等还没合并进快照的增量靠它保实时；
 *  · 插件发 stage-ready（脚本晚于 onLoad 注册监听）→ 宿主立刻补发 init + 快照。
 *
 * 插件永远拿不到 window.lynn 与通用 RPC——桥只有读，没有写；
 * 宿主收消息只认 stage-ready / stage-exit，且每次都校验 e.source 与 plugin id。
 */
export function StageFrame({
  plugin,
  desk,
  onExit,
  stageViews,
  onStage,
}: {
  plugin: UiPluginEntry;
  desk: Desk;
  /** 插件请求退回任务台（stage-exit）。整屏视图必须自备退出钮，宿主在此兑现 */
  onExit?: () => void;
  /** 全部舞台视图（宿主兜底切换器用）：插件被禁用即从列表消失 */
  stageViews?: StageViewOption[];
  /** 宿主兜底切换器的切换回调 */
  onStage?: (id: string) => void;
}) {
  const t = useT();
  const frame = useRef<HTMLIFrameElement>(null);
  const deskRef = useRef(desk);
  deskRef.current = desk;
  const snapshotTimer = useRef<number | null>(null);

  /** postMessage 一律走这里：结构化克隆失败（数据里混进不可克隆对象）退 JSON，双败丢帧等下一帧 */
  const post = useCallback((msg: StageHostMsg) => {
    const w = frame.current?.contentWindow;
    if (!w) return;
    try {
      w.postMessage(msg, "*");
    } catch {
      try {
        w.postMessage(JSON.parse(JSON.stringify(msg)), "*");
      } catch {
        /* 丢帧：下一帧快照会带着最新数据再来 */
      }
    }
  }, []);

  /** 主题令牌整表下发：整屏画布必须由插件自己涂满（--desk），iframe 默认白底会露白 */
  const pushTheme = useCallback(
    (target: HTMLIFrameElement | null) => {
      if (!target?.contentWindow) return;
      const css = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
      target.contentWindow.postMessage(
        stageInitMsg(plugin.id, {
          bg: css("--desk"),
          desk: css("--desk"),
          desk2: css("--desk-2"),
          desk3: css("--desk-3"),
          sheet: css("--sheet-2") || css("--sheet"),
          sheet2: css("--sheet-2"),
          sheet3: css("--sheet-3"),
          ink: css("--ink"),
          ink2: css("--ink-2"),
          ink3: css("--ink-3"),
          ink4: css("--ink-4"),
          rule: css("--rule"),
          ruleSoft: css("--rule-soft"),
          blue: css("--blue"),
          ok: css("--ok"),
          warn: css("--brass"),
          danger: css("--seal"),
        }),
        "*",
      );
    },
    [plugin.id],
  );

  const pushSnapshot = useCallback(() => {
    post(stageSnapshotMsg(plugin.id, deskRef.current));
  }, [post, plugin.id]);

  // 挂载：立刻补一发主题 + 快照（协议文档 onLoad 时插件脚本已执行完，监听已就位）
  useEffect(() => {
    pushTheme(frame.current);
    pushSnapshot();
  }, [pushTheme, pushSnapshot]);

  // desk 变化：150ms 尾沿合并。待发帧读的是 deskRef——发的永远是最新数据，
  // 流式补字连发十次也只推一帧，不会一字一帧把 postMessage 打成洪水。
  useEffect(() => {
    if (snapshotTimer.current !== null) return;
    snapshotTimer.current = window.setTimeout(() => {
      snapshotTimer.current = null;
      pushSnapshot();
    }, STAGE_SNAPSHOT_DEBOUNCE_MS);
  }, [desk, pushSnapshot]);
  useEffect(
    () => () => {
      if (snapshotTimer.current !== null) window.clearTimeout(snapshotTimer.current);
    },
    [],
  );

  // 内核事件原样转发：iframe 订不到 window.lynn，这里替它听
  useEffect(() => {
    if (!window.lynn?.onEvent) return;
    return window.lynn.onEvent((ev: KernelEvent) => {
      post(stageEventMsg(plugin.id, ev));
    });
  }, [plugin.id, post]);

  // 已申报动作的执行：申报 ∧ 注册表 ∧ 参数整形，三关全过才进真实 RPC。
  // requestId 一一对应回执；插件拿不到别的——注册表之外不存在任何写通道。
  const runAction = useCallback(
    (msg: { action: string; requestId: string; params?: Record<string, unknown> }) => {
      const reply = (ok: boolean, value?: unknown, error?: string) =>
        post(stageActionResultMsg(plugin.id, msg.requestId, ok, value, error));
      const declared = plugin.actions ?? [];
      if (!declared.includes(msg.action)) {
        reply(false, undefined, `动作 "${msg.action}" 未申报（declared: ${declared.join("、") || "无"}）`);
        return;
      }
      const def = STAGE_ACTION_DEFS[msg.action];
      if (!def) {
        reply(false, undefined, `动作 "${msg.action}" 不在注册表里`);
        return;
      }
      const shaped = def.shape(msg.params ?? {});
      if (!shaped) {
        reply(false, undefined, "参数不合法");
        return;
      }
      void (window.lynn.rpc as unknown as (m: string, p?: unknown) => Promise<unknown>)(def.rpc, shaped).then(
        (r) => {
          const res = r as { ok?: boolean; error?: string } | undefined;
          if (res && res.ok === false) reply(false, undefined, res.error ?? "动作被拒绝");
          else reply(true, res);
        },
        (err: unknown) => reply(false, undefined, err instanceof Error ? err.message : String(err)),
      );
    },
    [plugin.id, plugin.actions, post],
  );

  // 插件消息：stage-ready → 补发 init + 快照（幂等）；stage-exit → 退回任务台；
  // stage-action → 跑已申报动作。白名单之外一概不收。
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      if (isStageReadyMsg(e.data, plugin.id)) {
        pushTheme(frame.current);
        pushSnapshot();
      }
      if (isStageExitMsg(e.data, plugin.id)) onExit?.();
      if (isStageActionMsg(e.data, plugin.id)) runAction(e.data);
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [plugin.id, pushTheme, pushSnapshot, onExit, runAction]);

  return (
    <div className="stage-frame">
      {/**
       * 舞台窗框栏（2026-11-22）：UI 插件开发默认必备——标题栏可拖动 + 窗口控制。
       * 以前切到 stage.view 插件时，宿主把任务台那套自绘标题栏（-webkit-app-region:drag +
       * 最小化/最大化/关闭）一并隐藏了，用户既拖不动窗口、也找不到窗口按钮。
       * 现在由宿主统一提供，任何 stage.view 插件都自动获得，不用插件各写一遍。
       * 双击 = 最大化/还原（与 .rail-top 同一行为）。
       */}
      <div
        className="stage-frame-bar"
        onDoubleClick={() => {
          try {
            Promise.resolve(window.lynn.rpc("window.control", { action: "maximize" })).catch(() => undefined);
          } catch {
            /* 假桥环境忽略 */
          }
        }}
      >
        <span className="stage-frame-title">{plugin.name}</span>
        <div className="stage-frame-ctl">
          {/* 回任务台：与右下角兜底切换器同一动作，但放在窗框栏更直观（用户不必去角落找） */}
          {onExit && (
            <button type="button" className="stage-frame-exit" onClick={onExit} title={t("stage.backToDeskTitle")}>
              {t("stage.backToDesk")}
            </button>
          )}
          {/* 窗口控制：最小化/最大化/关闭（frame:false 自绘，与任务台同一套） */}
          <WindowControls />
        </div>
      </div>
      <iframe
        ref={frame}
        title={plugin.name}
        sandbox="allow-scripts"
        {...(plugin.url ? { src: plugin.url } : { srcDoc: plugin.html ?? "" })}
        onLoad={() => {
          pushTheme(frame.current);
          pushSnapshot();
        }}
        style={{ border: 0, width: "100%", flex: 1, minHeight: 0, display: "block", background: "transparent" }}
      />
      {/* 宿主兜底切换器（2026-11-21）：插件关不掉——就算插件忘了自备退出钮，
          用户也永远能从右下角这枚常驻切换器回任务台/切别的舞台视图。
          插件布局应给右下角留空（约 220×32），契约文档有写。 */}
      {stageViews && stageViews.length > 1 && onStage && (
        <div className="stage-float">
          <StageSwitch views={stageViews} active={plugin.id} onSelect={onStage} />
        </div>
      )}
    </div>
  );
}

/**
 * 插件工作台容器（2026-11-19，2026-11-20 移到中栏）：中栏整页跑 U 插件的 workbench HTML。
 *
 * 与顶栏小胶囊（SandboxHtml，132×26）的区别：
 *  · 这里填满整个中栏（原中栏 + 原右栏的宽度），由宿主控制尺寸；
 *  · 只允许白名单动作（ui.panelAction），绝不把通用 rpc 暴露给 iframe；
 *  · 每次消息都校验 e.source 与 pluginId，requestId 一一对应回传。
 *
 * 生命周期：打开才挂载 iframe；关闭/切换会卸载，插件内部状态不保留（它是视图，不是会话）。
 */
export function PluginWorkbench({
  plugin,
  onClose,
  onOpenSettings,
}: {
  plugin: UiPluginEntry;
  onClose: () => void;
  /** 工具未启用时，iframe 请求打开「能力中心」的回调 */
  onOpenSettings?: () => void;
}) {
  const t = useT();
  const frame = useRef<HTMLIFrameElement>(null);
  const [error, setError] = useState<string | null>(null);

  /** 把主题令牌推给 iframe —— 它必须自己涂满画布，不能靠 transparent（深色下会露白板） */
  const pushTheme = useCallback((target: HTMLIFrameElement | null) => {
    if (!target?.contentWindow) return;
    const css = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
    target.contentWindow.postMessage(
      {
        lynn: true,
        type: "init",
        plugin: plugin.id,
        theme: {
          // 工作台的"纸面"跟着宿主的壁纸设置走：壁纸开启时下发 --read 与
          // --wall-paper 混出的半透明纸色；关闭时下发实色 --sheet。
          // 插件只写 background: var(--bg)，不需要自己判断壁纸/透明度。
          bg:
            document.documentElement.dataset.wallpaper === "on"
              ? `color-mix(in srgb, ${css("--read") || css("--sheet") || "#191919"} ${css("--wall-paper") || "80%"}, transparent)`
              : css("--sheet") || css("--desk"),
          desk: css("--desk"),
          desk2: css("--desk-2"),
          desk3: css("--desk-3"),
          sheet: css("--sheet-2") || css("--sheet"),
          sheet2: css("--sheet-2"),
          sheet3: css("--sheet-3"),
          ink: css("--ink"),
          ink2: css("--ink-2"),
          ink3: css("--ink-3"),
          ink4: css("--ink-4"),
          rule: css("--rule"),
          ruleSoft: css("--rule-soft"),
          blue: css("--blue"),
          ok: css("--ok"),
          warn: css("--brass"),
          danger: css("--seal"),
        },
      },
      "*",
    );
  }, [plugin.id]);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      // 必须来自本 iframe 的 contentWindow
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const d = e.data as {
        lynn?: boolean; type?: string; plugin?: string; action?: string; requestId?: string;
      };
      if (!d || d.lynn !== true || d.plugin !== plugin.id) return;
      // iframe 请求打开设置（配套工具未启用时）：只收这一个额外消息，不给通用 RPC
      if (d.type === "openSettings") {
        onOpenSettings?.();
        return;
      }
      if (d.type !== "action") return;
      const requestId = d.requestId;
      const action = d.action;
      if (
        action !== "scan" &&
        action !== "dryRun" &&
        action !== "clean" &&
        action !== "deepClean" &&
        action !== "report"
      ) {
        frame.current?.contentWindow?.postMessage(
          { lynn: true, type: "action-result", plugin: plugin.id, requestId, ok: false, error: "不支持的动作" },
          "*",
        );
        return;
      }
      // 只走白名单 RPC；iframe 拿不到通用 rpc
      void window.lynn.rpc("ui.panelAction", { plugin: plugin.id, action, requestId }).then(
        (r) => {
          frame.current?.contentWindow?.postMessage(
            {
              lynn: true,
              type: "action-result",
              plugin: plugin.id,
              requestId,
              ok: Boolean((r as { ok?: boolean })?.ok),
              value: (r as { value?: unknown })?.value,
              error: (r as { error?: string })?.error,
              errorCode: (r as { errorCode?: string })?.errorCode,
            },
            "*",
          );
        },
        (err: unknown) => {
          frame.current?.contentWindow?.postMessage(
            {
              lynn: true,
              type: "action-result",
              plugin: plugin.id,
              requestId,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            },
            "*",
          );
        },
      );
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [plugin.id, onOpenSettings]);

  useEffect(() => { pushTheme(frame.current); }, [pushTheme]);

  // 协议 URL 优先；html 只作兜底（见 shared/plugin-url.ts 头注：srcdoc 会继承宿主 CSP）
  const url = plugin.workbench?.url ?? plugin.url ?? "";
  const html = plugin.workbench?.html ?? plugin.html ?? "";
  if (!url && !html) {
    return (
      <div className="workbench">
        <div className="workbench-head">
          <b>{plugin.workbench?.title ?? plugin.name}</b>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t("common.close")}>
            <Icon name="x" size="sm" />
          </button>
        </div>
        <div className="workbench-body"><p className="sf-empty">{t("workbench.noHtml")}</p></div>
      </div>
    );
  }

  return (
    <div className="workbench">
      <div className="workbench-head">
        <b>{plugin.workbench?.title ?? plugin.name}</b>
        <button type="button" className="icon-btn" onClick={onClose} aria-label={t("common.close")}>
          <Icon name="x" size="sm" />
        </button>
      </div>
      {error ? (
        <div className="workbench-body"><p className="sf-empty">{error}</p></div>
      ) : (
        <iframe
          ref={frame}
          className="workbench-frame"
          title={plugin.workbench?.title ?? plugin.name}
          sandbox="allow-scripts"
          {...(url ? { src: url } : { srcDoc: html })}
          onLoad={() => pushTheme(frame.current)}
          onError={() => setError(t("workbench.loadFailed"))}
        />
      )}
    </div>
  );
}

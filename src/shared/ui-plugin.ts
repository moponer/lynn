/**
 * UI 插件卡槽契约（计划书 §4.2.4）—— 纯逻辑，主进程/渲染层/测试共用。
 *
 * 约束：
 *  - U 插件只能注册到**已声明卡槽**，不得直接操作宿主 DOM；
 *  - 第三方一律走 iframe sandbox（allow-scripts，不给 allow-same-origin），CSP 禁外联；
 *  - 卡槽名保持不变（M0 冻结承诺，§5）。
 */
import { STAGE_ACTION_IDS } from "./stage-bridge";

export const UI_SLOTS = [
  "theme.tokens",
  "stage.view",
  "card.renderer",
  "avatar.driver",
  "sidebar.item",
  "settings.section",
  "status.bar",
  "composer.action",
  /** 全景台主视图：官方插件经内置注册表占用，组件在宿主里跑，不走 iframe */
  "stage.console",
] as const;

export type UiSlot = (typeof UI_SLOTS)[number];

/** 只许官方占用的卡槽（内置视图注册表入口） */
export const INTERNAL_ONLY_SLOTS: readonly UiSlot[] = ["stage.console"];

export type UiPluginSource = "official" | "third-party";

export interface UiPluginManifest {
  /** 反向域名，与 plugin.json 的 id 同源 */
  id: string;
  name: string;
  version: string;
  slots: UiSlot[];
  /** 独立工作台入口；由主进程验证后下发。 */
  workbench?: {
    title: string;
    icon: string;
    entry: string;
    sidebar: true;
    /** 文档内容（兜底通道；渲染层优先用 url） */
    html: string;
    /** `lynn-plugin://<id>/<entry>`：避免 srcdoc 继承宿主 CSP（见 shared/plugin-url.ts） */
    url?: string;
  };
  source: UiPluginSource;
  /** 第三方必须为 true；官方受限组件可为 false */
  sandbox: boolean;
  /** 一句话说明（设置面板里展示） */
  description?: string;
  /** 声明 stage.console 时的内置视图 id（registry.ts 里的键） */
  view?: string;
  /** 申报的动作（stage-action 白名单；安装时展示给用户，与 L1 permissions 同一哲学） */
  actions?: string[];
  /** 插件档位（L0 / L1 / L2 / U），设置面板与卡槽判定都要看 */
  tier?: string;
  /** 启用状态：L0/U 以主进程的启用集为准（_state.json 单一真相） */
  enabled?: boolean;
}

export interface UiPluginCheck {
  ok: boolean;
  issues: string[];
}

const ID_RE = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){1,3}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+/;

export function checkUiPlugin(raw: unknown): UiPluginCheck {
  const issues: string[] = [];
  if (typeof raw !== "object" || raw === null) return { ok: false, issues: ["manifest 必须是对象"] };
  const m = raw as Record<string, unknown>;

  if (typeof m.id !== "string" || !ID_RE.test(m.id)) issues.push("id 必须是反向域名格式");
  if (typeof m.name !== "string" || !m.name.trim()) issues.push("name 必填");
  if (typeof m.version !== "string" || !SEMVER_RE.test(m.version)) issues.push("version 必须是语义化版本");

  if (!Array.isArray(m.slots) || (m.slots.length === 0 && m.workbench === undefined)) {
    issues.push("slots 必须是非空数组（或声明独立 workbench）");
  } else {
    for (const s of m.slots) {
      if (typeof s !== "string" || !(UI_SLOTS as readonly string[]).includes(s)) {
        issues.push(`"${String(s)}" 不是已声明的卡槽`);
      }
    }
  }

  if (m.source !== "official" && m.source !== "third-party") issues.push("source 必须是 official / third-party");
  if (typeof m.sandbox !== "boolean") issues.push("sandbox 必须是布尔");

  // 第三方必须沙箱：不允许在主 DOM 里跑任意组件
  if (m.source === "third-party" && m.sandbox !== true) {
    issues.push("第三方 UI 插件必须 sandbox=true（iframe，无 same-origin）");
  }

  // 内置视图卡槽：只许官方 + 必须是宿主组件（sandbox=false）+ 必须指名视图
  const slots = Array.isArray(m.slots) ? (m.slots as string[]) : [];
  const hitsInternal = slots.filter((s) => INTERNAL_ONLY_SLOTS.includes(s as UiSlot));
  if (hitsInternal.length) {
    if (m.source !== "official") {
      issues.push(`${hitsInternal.join("、")} 只许官方插件声明（内置视图注册表入口）`);
    }
    if (m.sandbox !== false) {
      issues.push(`${hitsInternal.join("、")} 是宿主内视图，必须 sandbox=false（不走 iframe）`);
    }
    if (typeof m.view !== "string" || !/^[a-z][a-z0-9-]*$/.test(m.view)) {
      issues.push("占用 stage.console 必须声明 view（内置视图 id）");
    }
  }

  // stage.view（2026-11-21 做实）：第三方 U 档的整屏舞台视图，插件自带 iframe 文档。
  // 它没有"宿主内组件"形态——要宿主组件请走 stage.console + 内置注册表——
  // 所以谁声明它都必须 sandbox=true，渲染层只走 iframe（StageFrame）。
  if (slots.includes("stage.view") && m.sandbox !== true) {
    issues.push("stage.view 以 iframe 呈现（插件自带文档），必须 sandbox=true");
  }

  // 动作申报（2026-11-21 功能通道）：U 档专属，逐项对注册表校验。
  // 申报制不是装饰——运行时宿主只放行「已申报 ∧ 在注册表里」的动作。
  if (m.actions !== undefined) {
    if (m.tier !== "U") {
      issues.push("contributes.actions 只有 U 档能申报（L0/L1/L2 有各自的能力通道）");
    } else if (!Array.isArray(m.actions) || m.actions.some((a) => typeof a !== "string")) {
      issues.push("contributes.actions 必须是字符串数组");
    } else {
      for (const a of m.actions as string[]) {
        if (!STAGE_ACTION_IDS.includes(a)) {
          issues.push(`contributes.actions："${a}" 不在已开放的动作注册表里（${STAGE_ACTION_IDS.join("、")}）`);
        }
      }
    }
  }

  if (m.workbench !== undefined) {
    if (m.tier !== "U" || m.sandbox !== true) issues.push("工作台只允许沙箱 U 插件");
    if (typeof m.workbench !== "object" || m.workbench === null ||
        typeof (m.workbench as Record<string, unknown>).html !== "string") issues.push("工作台必须携带经验证的 HTML");
  }

  // L0 是声明式产物（无组件代码）：只能占「宿主已有组件」的卡槽，
  // 声明需要自己渲染的卡槽（status.bar / stage.view……）等于要求跑代码，必须升 U 档
  if (m.tier === "L0") {
    const needsCode = slots.filter((s) => !INTERNAL_ONLY_SLOTS.includes(s as UiSlot));
    if (needsCode.length) {
      issues.push(`L0 无组件代码：只能占内置视图卡槽（${INTERNAL_ONLY_SLOTS.join("、")}），${needsCode.join("、")} 需要 U 档组件`);
    }
  }

  return { ok: issues.length === 0, issues };
}

/** 某个卡槽上有哪些插件（保持声明顺序）。泛型透传：磁盘插件带 html/url，别在这里擦掉 */
export function pluginsForSlot<T extends UiPluginManifest>(list: T[], slot: UiSlot): T[] {
  return list.filter((p) => p.slots.includes(slot));
}

/**
 * 内置 U 插件：**没有**。
 * 之前放过"用量读数 + 番茄钟"两个示例，但一个与顶栏 gauge 重复、一个点了只会往输入框塞字
 * （没有真实后端动作）——按"界面每一处都要有真值支撑"的规矩撤掉。卡槽契约与磁盘插件照常。
 */
export const BUILTIN_UI_PLUGINS: UiPluginManifest[] = [];

/** 本地启停状态（只存 id；插件本体由加载器管） */
export function enabledUiPlugins(all: UiPluginManifest[], disabledIds: string[]): UiPluginManifest[] {
  return all.filter((p) => !disabledIds.includes(p.id));
}

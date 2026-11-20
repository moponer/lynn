import type { RpcMethod } from "../shared/contract";

/**
 * 插件 manifest v1（§4.2.2）—— 类型 + 校验器。
 * 校验先行：任何插件进不了准入流水线，先过不了这一关。
 * 纯函数、无 Electron 依赖，可被单测直接覆盖。
 */

export const MANIFEST_API_VERSION = 1;

export const PLUGIN_TIERS = ["L0", "L1", "L2", "U"] as const;
export type PluginTier = (typeof PLUGIN_TIERS)[number];

/** U 档允许注册的卡槽白名单（§4.2.4） */
export const UI_SLOTS = [
  "theme.tokens",
  "stage.view",
  "card.renderer",
  "avatar.driver",
  "sidebar.item",
  "settings.section",
  "status.bar",
  "composer.action",
  /**
   * 控制台主视图（整屏舞台）。与 `stage.view` 的区别：这里是**内置视图注册表**的入口，
   * 插件只声明「我要占这个卡槽 + 用哪个内置视图」，组件来自 `renderer/console/registry.ts`，
   * 永不执行插件代码——第三方若声明本卡槽一律拒（见 INTERNAL_ONLY_SLOTS）。
   */
  "stage.console",
] as const;

/** 只许官方插件占用的卡槽：入口在内置注册表里，第三方声明即提权 */
export const INTERNAL_ONLY_SLOTS = ["stage.console"] as const;
export type UiSlot = (typeof UI_SLOTS)[number];

/** L1 插件权限声明（安装时必须逐项展示给用户，§4.2.2） */
export interface PluginPermissions {
  /** 允许读写的路径 glob；`$HOME` 前缀会展开到用户目录 */
  fs?: string[];
  /** 允许出站的域名 */
  net?: string[];
  /** 是否允许启动子进程（第三方默认必须 false） */
  proc?: boolean;
  /** 需要的凭据名（经内核凭据代理按需下发，插件永不直读） */
  secrets?: string[];
}

export interface PluginManifest {
  /** 反向域名，全局唯一：lynn.<作者>.<插件名> */
  id: string;
  name: string;
  version: string;
  apiVersion: number;
  tier: PluginTier;
  /** 版本闸门：不满足则禁用并提示（§4.2.5） */
  engines: { kernel: string };
  /** L1 必填（jiti 直跑）；L0/U 可为组件路径 */
  entry?: string;
  contributes?: {
    theme?: string;
    /**
     * L0 声明式图标覆盖：指向 icons.json。
     *
     * 为什么需要：图标是"视觉语言"的一部分。一个主题插件如果只能换颜色、
     * 换不了字形，那它做出的是"同一个界面的不同色"，不是另一套皮肤。
     *
     * 安全边界（与 theme.json / style.css 同级）：只接受 SVG **内联路径**
     * 字符串，禁止 script / 事件属性 / 外链 —— 见 plugin-host 的 checkIconsFile。
     */
    icons?: string;
    skills?: string[];
    /**
     * 斜杠命令（P11-1）。两种写法：
     *  - 内联对象：`{ name, description, prompt }`——prompt 是选中后填进输入台的文本
     *  - 文件路径：`"commands/weekly.md"`——长提示词更好维护，命令名取文件名
     *
     * 加载器在 `plugin-commands.ts`。命令**不执行代码**，只填一段文本，
     * 所以它没有权限问题（与 L1 工具不同）。
     */
    commands?: (string | { name: string; description?: string; prompt: string })[];
    tools?: string[];
    slots?: UiSlot[];
    /** U 独立 HTML 工作台；不是现有卡槽。 */
    workbench?: { title: string; icon: string; entry: string; sidebar: true };
    /** M3-08：语言包文件（相对路径，JSON 结构见 shared/i18n.ts）——L0 声明式，无代码 */
    langs?: string[];
    /** L0：主题形态层（相对路径 .css）。只许属性选择器 + Token，禁 @import */
    style?: string;
    /**
     * 声明 `stage.console` 时必填：要用内置注册表里的哪个视图（如 "console"）。
     * 插件不携带视图代码，只选一个已在宿主注册好的视图。
     */
    view?: string;
  };
  permissions?: PluginPermissions;
  mcp?: { recipe: string };
  /** 自研插件追溯（§4.11.6） */
  source?: "official" | "marketplace" | "local" | "self-authored";
  generatedBy?: string;
}

export interface ManifestIssue {
  field: string;
  message: string;
}

export interface ManifestCheck {
  ok: boolean;
  issues: ManifestIssue[];
}

const ID_RE = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){1,3}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const TOOLNAME_RE = /^[a-z][a-z0-9_]*$/;
/** 内置视图 id：只认小写字母数字与连字符（注册表里的键） */
const VIEW_ID_RE = /^[a-z][a-z0-9-]*$/;
const WORKBENCH_ICON_RE = /^[a-z][a-z0-9-]{0,47}$/;
/** 拒绝磁盘符、UNC、反斜线、穿越与 URL。 */
export function isPluginRelativeHtmlPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length <= 0 || value.length > 240) return false;
  if (!value.endsWith(".html")) return false;
  if (value.includes("\\") || value.startsWith("/") || value.includes(":")) return false;
  // 允许一个 "./" 前缀（manifest 里最常见的写法），其余分段不许是 "." 或 ".."
  const norm = value.startsWith("./") ? value.slice(2) : value;
  if (!norm || norm.startsWith("./")) return false;
  return norm.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * 校验 manifest。返回全部问题（不抛异常），调用方决定如何处置。
 * 硬规则全部来自计划书：
 *  - id 反向域名格式、version 语义化、apiVersion === MANIFEST_API_VERSION
 *  - engines.kernel 必填（版本闸门）
 *  - L1 必须有 entry 与 permissions（进程内 = 高信任，必须显式声明权限）
 *  - U 的 slots 必须在卡槽白名单内
 *  - 命名空间：tools 只声明短名，运行时统一为 lynn.<plugin>.<tool>（§4.2.2 约定）
 *  - L2 必须有 mcp.recipe
 *  - 自研插件（source=self-authored）必须带 generatedBy（§4.11.6 可追溯）
 */
export function checkManifest(raw: unknown): ManifestCheck {
  const issues: ManifestIssue[] = [];
  const fail = (field: string, message: string) => issues.push({ field, message });

  if (!isPlainObject(raw)) {
    return { ok: false, issues: [{ field: "(root)", message: "manifest 必须是 JSON 对象" }] };
  }
  const m = raw as Record<string, unknown>;

  if (typeof m.id !== "string" || !ID_RE.test(m.id)) {
    fail("id", "必须是反向域名格式（如 lynn.theme.lingqing，2–4 段小写）");
  }
  if (typeof m.name !== "string" || m.name.trim() === "") {
    fail("name", "name 必填");
  }
  if (typeof m.version !== "string" || !SEMVER_RE.test(m.version)) {
    fail("version", "必须是语义化版本（如 1.0.0）");
  }
  if (m.apiVersion !== MANIFEST_API_VERSION) {
    fail("apiVersion", `必须为 ${MANIFEST_API_VERSION}（本内核仅认 apiVersion=1）`);
  }
  if (typeof m.tier !== "string" || !(PLUGIN_TIERS as readonly string[]).includes(m.tier)) {
    fail("tier", `必须是 ${PLUGIN_TIERS.join(" | ")} 之一`);
  }
  const engines = m.engines;
  if (!isPlainObject(engines) || typeof engines.kernel !== "string" || !engines.kernel.trim()) {
    fail("engines.kernel", "必填（版本闸门：不满足则禁用并提示）");
  }

  const tier = m.tier as PluginTier | undefined;

  if (tier === "L1") {
    if (typeof m.entry !== "string" || !m.entry.endsWith(".ts")) {
      fail("entry", "L1 必须指向 .ts 入口（jiti 直跑，无需编译）");
    }
    const perms = m.permissions;
    if (!isPlainObject(perms)) {
      fail("permissions", "L1 必须显式声明权限（fs/net/proc/secrets 至少出现一层）");
    } else {
      const declared =
        Array.isArray(perms.fs) ||
        Array.isArray(perms.net) ||
        typeof perms.proc === "boolean" ||
        Array.isArray(perms.secrets);
      if (!declared) fail("permissions", "至少声明 fs/net/proc/secrets 之一");
      if (perms.proc === true) {
        // 进程内扩展 + 子进程 = 任意执行；必须走 L2
        fail("permissions.proc", "L1 不得启动子进程（需要子进程请改用 L2 MCP）");
      }
    }
  }

  if (tier === "L2" && !(isPlainObject(m.mcp) && typeof m.mcp.recipe === "string")) {
    fail("mcp.recipe", "L2 必须指向 recipe.json（能力装配配方）");
  }

  if (isPlainObject(m.permissions) && Array.isArray(m.permissions.fs)) {
    for (const g of m.permissions.fs) {
      if (typeof g !== "string" || !g.trim()) fail("permissions.fs", "fs 白名单项必须是非空字符串 glob");
    }
  }

  const contributes = m.contributes;
  if (contributes !== undefined && !isPlainObject(contributes)) {
    fail("contributes", "必须是对象");
  } else if (isPlainObject(contributes)) {
    if (Array.isArray(contributes.tools)) {
      for (const t of contributes.tools) {
        if (typeof t !== "string" || !TOOLNAME_RE.test(t)) {
          fail("contributes.tools", `工具短名 "${String(t)}" 不合法（运行时统一加前缀 lynn.<插件>.）`);
        }
      }
    }
    if (contributes.workbench !== undefined) {
      const w = contributes.workbench;
      if (tier !== "U") fail("contributes.workbench", "HTML 工作台只能由 U 档声明");
      if (!isPlainObject(w)) {
        fail("contributes.workbench", "工作台必须是 title/icon/entry/sidebar 对象");
      } else {
        if (typeof w.title !== "string" || !w.title.trim() || w.title.length > 80 || /[\u0000-\u001f]/.test(w.title))
          fail("contributes.workbench.title", "标题必须是 1–80 字符的可见文本");
        if (typeof w.icon !== "string" || !WORKBENCH_ICON_RE.test(w.icon))
          fail("contributes.workbench.icon", "icon 必须是短标识（小写字母、数字、连字符）");
        if (!isPluginRelativeHtmlPath(w.entry))
          fail("contributes.workbench.entry", "entry 必须是插件内 .html 相对路径（不含穿越/URL）");
        if (w.sidebar !== true) fail("contributes.workbench.sidebar", "必须显式声明 sidebar=true");
      }
    }
    if (Array.isArray(contributes.slots)) {
      for (const s of contributes.slots) {
        if (!(UI_SLOTS as readonly string[]).includes(s)) {
          fail("contributes.slots", `"${String(s)}" 不是已声明的卡槽（U 插件只能注册到白名单卡槽）`);
          continue;
        }
        // 内置视图卡槽：入口在宿主注册表，第三方声明等于借道进主视图
        if ((INTERNAL_ONLY_SLOTS as readonly string[]).includes(s) && m.source !== "official") {
          fail("contributes.slots", `"${s}" 只许官方插件声明（内置视图注册表入口，第三方禁入）`);
        }
      }
      if ((contributes.slots as unknown[]).includes("stage.console")) {
        const view = contributes.view;
        if (typeof view !== "string" || !VIEW_ID_RE.test(view)) {
          fail("contributes.view", "占用 stage.console 必须声明 view（内置视图 id，小写字母数字与连字符）");
        }
      }
    }
    if (contributes.theme !== undefined && tier === "L0" && typeof contributes.theme !== "string") {
      fail("contributes.theme", "L0 主题必须指向 theme.json");
    }
    if (contributes.icons !== undefined) {
      if (tier !== "L0") {
        fail("contributes.icons", "图标覆盖是 L0 声明式能力（只有主题/皮肤档可以声明）");
      } else if (typeof contributes.icons !== "string" || !contributes.icons.trim()) {
        fail("contributes.icons", "图标覆盖必须是非空相对路径");
      } else if (!contributes.icons.endsWith(".json")) {
        fail("contributes.icons", "图标覆盖必须是 .json 文件");
      }
    }
    if (contributes.style !== undefined) {
      if (typeof contributes.style !== "string" || !contributes.style.trim()) {
        fail("contributes.style", "形态层必须是非空相对路径");
      } else if (!contributes.style.endsWith(".css")) {
        fail("contributes.style", "形态层必须是 .css 文件");
      }
    }
    if (contributes.langs !== undefined) {
      if (!Array.isArray(contributes.langs)) {
        fail("contributes.langs", "必须是相对路径数组");
      } else {
        for (const p of contributes.langs) {
          if (typeof p !== "string" || !p.trim()) fail("contributes.langs", "语言包路径必须是非空字符串");
          else if (!p.endsWith(".json")) fail("contributes.langs", `语言包必须是 .json 文件：${String(p)}`);
        }
      }
    }
  }

  if (m.source === "self-authored" && typeof m.generatedBy !== "string") {
    fail("generatedBy", "自研插件必须标注 generatedBy=<task-id>（可追溯到哪次任务生成）");
  }

  return { ok: issues.length === 0, issues };
}

/** 便捷：解析 + 校验，失败抛错（主进程加载器用） */
export function loadManifestOrThrow(raw: unknown): PluginManifest {
  const check = checkManifest(raw);
  if (!check.ok) {
    const detail = check.issues.map((i) => `${i.field}: ${i.message}`).join("; ");
    throw new Error(`插件 manifest 校验失败 — ${detail}`);
  }
  return raw as unknown as PluginManifest;
}

/** 版本闸门：engines.kernel 语义化区间匹配（^1.2.0 / 1.4.x / 精确版本）。 */
export function satisfiesKernelRange(kernelVersion: string, range: string): boolean {
  const parse = (v: string) => v.split(".").map((x) => parseInt(x, 10) || 0);
  const [kMajor, kMinor] = parse(kernelVersion);
  const caret = range.startsWith("^");
  const tilde = range.startsWith("~");
  const spec = range.replace(/^[~^]/, "");
  const [rMajor, rMinor] = parse(spec);
  if (caret) {
    return kMajor === rMajor && (kMinor > rMinor || (kMinor === rMinor && true));
  }
  if (tilde) {
    return kMajor === rMajor && kMinor === rMinor;
  }
  if (spec.endsWith(".x")) {
    const [a, b] = parse(spec.replace(".x", ".0"));
    return kMajor === a && kMinor === b;
  }
  const [vMajor, vMinor, vPatch] = parse(kernelVersion);
  const [, , rP = 0] = parse(spec);
  return vMajor === rMajor && vMinor === rMinor && vPatch >= rP;
}

/** 防呆：避免未使用的导入告警（RpcMethod 保留给后续工具面扩展） */
export type KernelRpcMethod = RpcMethod;

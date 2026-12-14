
/**
 * 插件 manifest v1（§4.2.2）—— 类型 + 校验器。
 * 校验先行：任何插件进不了准入流水线，先过不了这一关。
 * 纯函数、无 Electron 依赖，可被单测直接覆盖。
 *
 * 唯一例外是 normalizePluginSource（P0-#3，2026-11-22）：它要读写磁盘上的 plugin.json。
 * 放在这里而不是各加载器里，是因为信任根必须只有一份实现——导入（plugin-package）、
 * 扫描（plugin-host）、UI 扫描（ui-plugins）三条路都调同一个函数，避免各写一遍归一逻辑漂移。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { STAGE_ACTION_IDS } from "../shared/stage-bridge";

export const MANIFEST_API_VERSION = 1;

/**
 * 当前内核版本 —— engines.kernel 版本闸门的比较基准（#25/F11，2026-11-23 接闸）。
 * **与根 package.json 的 "version" 字段同步**（当前 0.0.3）：发版 bump 时两处一起改。
 * 用常量而不是运行时读 package.json：闸门判定要纯函数可单测，且打包后读盘路径不可靠。
 * tests/plugin-manifest.test.mjs 有同步守卫测试，漂移会红。
 */
export const KERNEL_VERSION = "0.1.3";

export const PLUGIN_TIERS = ["L0", "L1", "L2", "U"] as const;
export type PluginTier = (typeof PLUGIN_TIERS)[number];

/** U 档允许注册的卡槽白名单（§4.2.4） */
export const UI_SLOTS = [
  "theme.tokens",
  /** 整屏主舞台视图（2026-11-21 做实）：U 档插件自带 iframe 文档，宿主经数据桥喂快照与事件 */
  "stage.view",
  "card.renderer",
  "avatar.driver",
  "sidebar.item",
  "settings.section",
  "status.bar",
  "composer.action",
  /**
   * 全景台主视图（整屏舞台）。与 `stage.view` 的区别：这里是**内置视图注册表**的入口，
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
  /** 允许读的路径 glob；`$HOME` 前缀会展开到用户目录 */
  fs?: string[];
  /**
   * 允许写的路径 glob（显式声明；不写 = 只读）。
   *
   * 与 `fs` 分开：读权限不能顺手变成删除权限。清理类插件要删 `~/.lynn` 下的
   * 产物，必须在这里单独申报（2026-11-20：只有 `fs` 时 clean 每个文件都删不掉）。
   */
  fsWrite?: string[];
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
        Array.isArray(perms.fsWrite) ||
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
  if (isPlainObject(m.permissions) && Array.isArray(m.permissions.fsWrite)) {
    for (const g of m.permissions.fsWrite) {
      if (typeof g !== "string" || !g.trim()) fail("permissions.fsWrite", "fsWrite 白名单项必须是非空字符串 glob");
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
    // 动作申报（2026-11-21 功能通道）：装的时候就把白名单卡死，与 L1 permissions 同一哲学——
    // 逐项申报、安装时展示。运行时宿主只放行「已申报 ∧ 在注册表里」的动作，绝不通传。
    if (contributes.actions !== undefined) {
      if (tier !== "U") {
        fail("contributes.actions", "只有 U 档能申报动作（L0/L1/L2 有各自的能力通道）");
      } else if (!Array.isArray(contributes.actions)) {
        fail("contributes.actions", "必须是字符串数组");
      } else {
        for (const a of contributes.actions) {
          if (typeof a !== "string" || !STAGE_ACTION_IDS.includes(a)) {
            fail("contributes.actions", `"${String(a)}" 不在已开放的动作注册表里（${STAGE_ACTION_IDS.join("、")}）`);
          }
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

/**
 * 信任根归一（P0-#3，2026-11-22）：把 plugin.json 里自报的 official/marketplace 改写为 local。
 *
 * ## 为什么这是安全修复
 *
 * `source` 本来只是追溯标记（§4.11.6），但多处代码把 `source==="official"` 当**信任判定**：
 * L1 默认启用、安全模式豁免、U 档可 sandbox:false、独占 stage.console 卡槽。
 * 而导入路径此前只过 checkManifest、不剥离 source——任何第三方 zip 写一个 JSON 字段即提权。
 * 事实核查：electron-builder.yml 不打包任何 plugins，**当前没有随应用分发的 official 插件**，
 * 所以磁盘上任何自报 official 都不可信。
 *
 * ## 契约
 *
 *  - 只在 source 为 "official" / "marketplace" 时改写（marketplace 同样暗示尚不存在的分发渠道）；
 *    local / self-authored / 缺省一律不动（self-authored 是风铃自研的追溯标记，必须保留）。
 *  - **L0 档豁免（lead 设计裁定，2026-11-22）**：tier==="L0" 一律不归一。L0 是纯声明式数据
 *    （主题/语言包/内置视图名），不执行代码；内置全景台视图 lynn.view.console 正是
 *    L0+official+stage.console，INTERNAL_ONLY_SLOTS 守卫依赖 source=official——把 L0 也归一
 *    会让真实用户的全景台消失（功能回归）。真正的提权路径是 L1 自启 / L2 外挂进程 /
 *    U 的 sandbox:false，只归一这三档。残余边界（如实记录）：L0 自报 official 仍享有
 *    安全模式豁免与内置卡槽占用，lead 判定无代码执行、风险可接受；将来要收紧须引入签名/白名单分发。
 *  - 返回 true 仅当真的发生了改写；读不到 / 坏 JSON / 写失败 / L0 豁免都返回 false，绝不抛——
 *    调用方（scan 等）对 L1/L2/U 在归一失败时仍按第三方处理，不信自报 official（fail-closed）。
 *  - 调用方必须传**落点副本**（staging 或已装目录），不许传用户给的源目录。
 *
 * 将来引入签名/白名单分发时，信任判定应接在调用方（scan/import 的信任钩子），不是放宽本函数。
 */
export function normalizePluginSource(dir: string): boolean {
  const file = path.join(dir, "plugin.json");
  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf-8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
    raw = parsed as Record<string, unknown>;
  } catch {
    return false; // 读不到 / 坏 JSON：不动它（scan 会另行报错）
  }
  // L0 豁免（lead 裁定）：纯声明式无代码，内置全景台视图依赖 L0+official+stage.console。
  // 边界与原因详见头注；提权路径只在 L1/L2/U，那三档才归一。
  if (raw.tier === "L0") return false;
  if (raw.source !== "official" && raw.source !== "marketplace") return false;
  raw.source = "local";
  try {
    fs.writeFileSync(file, JSON.stringify(raw, null, 2) + "\n", "utf-8");
    return true;
  } catch {
    return false; // 写失败（只读目录等）：调用方仍按第三方处理，不信自报 official
  }
}

/** major.minor.patch 三元组（缺省段补 0） */
type KernelTriple = [number, number, number];

/** 三元组逐段数值比较：a<b → -1，a=b → 0，a>b → 1 */
function compareKernelTriples(a: KernelTriple, b: KernelTriple): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/**
 * 解析单个版本规格（如 "1.2.3" / "1.4.x" / "0.0.1-beta"）。
 * 返回三元组 v、首个通配段下标 wild（-1 = 无通配）、显式段数 depth。
 * 预发布/构建后缀（-xxx / +xxx）忽略——闸门只比 major.minor.patch 数值。
 * 非法规格（空串、非数字非通配段、超过 3 段、通配后再现数字如 1.x.2）返回 null。
 */
function parseKernelSpec(spec: string): { v: KernelTriple; wild: number; depth: number } | null {
  const core = spec.replace(/[-+].*$/, "");
  if (!core) return null;
  const parts = core.split(".");
  if (parts.length > 3) return null;
  const v: KernelTriple = [0, 0, 0];
  let wild = -1;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (/^\d+$/.test(p)) {
      if (wild >= 0) return null; // 通配段之后不许再出现数字段
      v[i] = parseInt(p, 10);
    } else if (p === "x" || p === "X" || p === "*") {
      if (wild < 0) wild = i;
    } else {
      return null;
    }
  }
  return { v, wild, depth: parts.length };
}

/** 单个「比较符 + 版本规格」条件对内核三元组的判定 */
function satisfiesKernelComparator(k: KernelTriple, op: string, spec: string): boolean {
  const parsed = parseKernelSpec(spec);
  if (!parsed) return false;
  const { v, wild, depth } = parsed;
  if (wild === 0) return true; // "*" / "x" / "x.x.x"：任意版本
  const cmp = compareKernelTriples(k, v);
  switch (op) {
    case ">=":
      return cmp >= 0;
    case ">":
      return cmp > 0;
    case "<=":
      return cmp <= 0;
    case "<":
      return cmp < 0;
    case "^":
      // major 锁定 + 不低于下界。0.x 阶段的有意约定见 satisfiesKernelRange 头注。
      return k[0] === v[0] && cmp >= 0;
    case "~": {
      if (k[0] !== v[0]) return false;
      // minor 显式给出时锁 minor（~1.4 / ~1.4.x）；~1 / ~1.x 只锁 major
      const minorLocked = depth >= 2 && wild !== 1;
      if (minorLocked && k[1] !== v[1]) return false;
      return cmp >= 0;
    }
    case "=":
    case "": {
      if (wild >= 0) {
        // 通配区间：1.4.x → [1.4.0, 1.5.0)；1.x → [1.0.0, 2.0.0)
        const upper: KernelTriple = wild === 1 ? [v[0] + 1, 0, 0] : [v[0], v[1] + 1, 0];
        return cmp >= 0 && compareKernelTriples(k, upper) < 0;
      }
      return cmp === 0; // 裸版本 / "="：精确匹配
    }
    default:
      return false;
  }
}

/**
 * 版本闸门（#25/F11，2026-11-23 接闸）：engines.kernel 语义化区间匹配。纯函数，无 IO。
 *
 * ## 支持的语法
 *
 *  - 比较符：`>=1.2.3` `>1.2.3` `<=1.2.3` `<1.2.3` `=1.2.3`（比较符与版本间可有空格）
 *  - 裸版本 = **精确匹配**：`1.2.3` 只匹配 1.2.3（旧实现曾按「同 major.minor 且 patch≥」
 *    放行，#25/F11 改为精确；要范围请显式写 >=）
 *  - `^a.b.c`：major 相同且版本 ≥ a.b.c。**0.x 阶段的有意约定**：不锁 minor/patch
 *    （^0.0.1 兼容整个 0.x 内核），与 npm 严格 caret（^0.0.1 = >=0.0.1 <0.0.2）不同——
 *    模板与能力目录预置（capability-catalog PLUGIN_PRESETS）都以 ^0.0.1 表示「兼容当前
 *    0.0.x 内核」，按 npm 口径收紧会误禁存量插件。将来内核到 1.x 再议是否收紧。
 *  - `~a.b.c`：major.minor 相同且版本 ≥ a.b.c；`~a.b` 等价 ~a.b.0；`~a` / `~a.x` 只锁 major
 *  - 通配段 x / X / *：`1.4.x` 匹配 1.4 任意 patch；`1.x` / `1.x.x` 匹配 1 任意 minor；
 *    `*` / `x` 匹配任意版本
 *  - 复合区间：空格分隔的多个条件取**交集（AND）**，如 `">=0.0.1 <2.0.0"`
 *
 * ## 比较规则
 *
 *  - 按 major.minor.patch 三元组**数值**逐段比较（parseInt；缺省段补 0：`>=1.2` 即 >=1.2.0）
 *  - 预发布/构建后缀（-beta / +build）不参与比较
 *  - 比较符作用于规格的下界（通配段补 0）
 *  - **fail-closed**：空区间、非法字符、不支持的写法（`||`、连字符区间 `1.0.0 - 2.0.0`）
 *    一律返回 false——写错区间不等于放行
 */
export function satisfiesKernelRange(kernelVersion: string, range: string): boolean {
  const kParsed = parseKernelSpec(kernelVersion);
  if (!kParsed || kParsed.wild >= 0) return false; // 内核版本必须是具体版本
  const k = kParsed.v;
  const trimmed = range.trim();
  if (!trimmed) return false;
  // 逐段切出「比较符 + 版本规格」；匹配之间只许空白，否则是非法输入（fail-closed）
  const re = /(>=|<=|>|<|=|\^|~)?\s*([0-9xX*]+(?:\.[0-9xX*]+){0,2}(?:[-+][0-9A-Za-z.-]+)?)/g;
  let consumed = 0;
  let count = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(trimmed)) !== null) {
    if (trimmed.slice(consumed, match.index).trim() !== "") return false;
    if (!satisfiesKernelComparator(k, match[1] ?? "", match[2])) return false;
    consumed = match.index + match[0].length;
    count++;
  }
  return count > 0 && trimmed.slice(consumed).trim() === "";
}





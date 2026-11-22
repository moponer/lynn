import * as fs from "node:fs";
import * as path from "node:path";
import { checkManifest, isPluginRelativeHtmlPath, normalizePluginSource } from "./plugin-manifest";
import { PluginSetStore } from "./plugin-set";
import { checkUiPlugin, type UiPluginManifest, type UiSlot } from "../shared/ui-plugin";
import { uiPluginUrl } from "../shared/plugin-url";

/**
 * 从磁盘加载占卡槽的插件（计划书 §4.2.2 / §4.2.4）。
 *
 * 发现规则：`~/.lynn/plugins/<id>/plugin.json`（用户级）。
 *  - **U 档**：第三方一律 sandbox（iframe），宿主只把 `entry` 指向的 HTML 作为 iframe 文档，
 *    不执行插件 JS、不把插件塞进主 DOM；
 *  - **L0 档**：声明式插件也可能占卡槽（如 `stage.console`），本身不带代码，组件来自宿主
 *    的内置视图注册表，只把 `view` 这个名字传上去。纯主题/技能插件没声明卡槽，不进这份列表。
 *
 * 启用状态来自 `_state.json`（主进程单一真相），不由渲染层 localStorage 决定。
 *
 * P0-#3（2026-11-22）信任根迁移：本文件独立读 manifest，与 plugin-host.scan 同一纪律——
 * 读之前先 normalizePluginSource 把自报 official/marketplace 落盘归一为 local，
 * U 档 official 信任恒 false（当前没有随应用分发的 official 插件）。否则第三方 U 插件
 * 写一个 source:"official" 就能拿到 sandbox:false（在主 DOM 里跑）与内置视图卡槽。
 * **L0 档豁免（lead 裁定）**：纯声明式无代码，内置全景台视图依赖 L0+official+stage.console，
 * 归一 helper 对 tier==="L0" 跳过（边界与原因见 plugin-manifest.normalizePluginSource 头注）。
 * 将来引入签名/白名单分发时，在 official 信任钩子处接真正的信任判定。
 */

export interface LoadedUiPlugin {
  manifest: UiPluginManifest;
  dir: string;
  /** iframe 文档内容（老通道，保留：校验/兼容/没有协议宿主时兜底） */
  html?: string;
  /**
   * iframe 文档的协议 URL（2026-11-20 起渲染层优先用它）。
   * 为什么不用 html 走 srcDoc：srcdoc 继承宿主 CSP，插件内联脚本会被整段拦掉。
   * 见 src/shared/plugin-url.ts 的头注。
   */
  url?: string;
}

const MAX_HTML_BYTES = 512 * 1024;

export function scanUiPlugins(dataRoot: string): { plugins: LoadedUiPlugin[]; errors: string[] } {
  const root = path.join(dataRoot, "plugins");
  const plugins: LoadedUiPlugin[] = [];
  const errors: string[] = [];
  if (!fs.existsSync(root)) return { plugins, errors };

  const setStore = new PluginSetStore(dataRoot);
  const readHtml = (dir: string, relative: string): string => {
    if (!isPluginRelativeHtmlPath(relative)) throw new Error("HTML 路径必须是插件内相对 .html 文件（不能跳出插件目录）");
    const base = fs.realpathSync(dir);
    const target = path.resolve(dir, relative);
    if (!target.startsWith(base + path.sep)) throw new Error("HTML 路径不能跳出插件目录");
    if (!fs.existsSync(target)) throw new Error("HTML 文件不存在：" + relative);
    // 再过一遍 realpath：挡住指向目录外的符号链接
    const abs = fs.realpathSync(target);
    if (!abs.startsWith(base + path.sep)) throw new Error("HTML 路径不能跳出插件目录（符号链接）");
    const stat = fs.statSync(abs);
    if (!stat.isFile() || stat.size > MAX_HTML_BYTES) throw new Error("HTML 文件不是普通文件或超过 512KB 上限");
    return fs.readFileSync(abs, "utf-8");
  };

  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith("_") || entry.name.startsWith(".")) continue;
    const dir = path.join(root, entry.name);
    const file = path.join(dir, "plugin.json");
    if (!fs.existsSync(file)) continue;

    // 一次性信任根迁移（P0-#3）：与 plugin-host.scan 复用同一 helper，不各写一遍
    normalizePluginSource(dir);

    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(file, "utf-8"));
    } catch {
      errors.push(`${entry.name}: plugin.json 不是合法 JSON`);
      continue;
    }

    const check = checkManifest(raw);
    if (!check.ok) {
      errors.push(`${entry.name}: ${check.issues.map((i) => `${i.field} ${i.message}`).join("；")}`);
      continue;
    }

    const m = raw as Record<string, unknown>;
    const tier = String(m.tier);
    // U 走 iframe；L0 声明式也可能占卡槽（内置视图）。L1/L2 归各自加载器。
    if (tier !== "U" && tier !== "L0") continue;

    const contributes = m.contributes as { slots?: UiSlot[]; view?: string; actions?: string[]; workbench?: { title: string; icon: string; entry: string; sidebar: true } } | undefined;
    const slots = (contributes?.slots ?? []) as UiSlot[];
    // 纯主题 / 技能 / 语言包的 L0 不占卡槽，不进 UI 列表（免得设置面板里冒出空白条目）
    if (tier === "L0" && !slots.length) continue;
    const pluginId = String(m.id);
    let workbench: UiPluginManifest["workbench"];
    if (contributes?.workbench) {
      try {
        workbench = {
          ...contributes.workbench,
          html: readHtml(dir, contributes.workbench.entry),
          url: uiPluginUrl(pluginId, contributes.workbench.entry),
        };
      } catch (error) {
        errors.push(`${entry.name}: workbench.entry ${String(error)}`);
        continue;
      }
    }

    /**
     * P0-#3 信任钩子：U 档的 official 信任不再来自 manifest 自报——归一已把落盘 source
     * 改为 local；写盘失败也按第三方处理（fail-closed），第三方 U 一律 sandbox:true。
     * L0 豁免（lead 裁定）：纯声明式无代码，内置全景台视图 lynn.view.console 依赖
     * L0+official+stage.console（sandbox:false、组件在宿主注册表），保留读落盘值——
     * 归一 helper 对 tier==="L0" 跳过，两边口径一致。
     * 将来引入签名/白名单分发时，在这里接真正的信任判定。
     */
    const official: boolean = tier === "L0" ? m.source === "official" : false;
    const manifest: UiPluginManifest = {
      id: pluginId,
      name: String(m.name),
      version: String(m.version),
      slots,
      workbench,
      source: official ? "official" : "third-party",
      // U 第三方强制沙箱；L0 是声明式，组件在宿主内，恒 false
      sandbox: tier === "L0" ? false : official ? m.sandbox === true : true,
      description: typeof m.description === "string" ? m.description : undefined,
      view: typeof contributes?.view === "string" ? contributes.view : undefined,
      actions: Array.isArray(contributes?.actions) ? (contributes.actions as string[]) : undefined,
      tier,
      enabled: setStore.enabledOf(String(m.id), tier, official),
    };

    const uiCheck = checkUiPlugin(manifest);
    if (!uiCheck.ok) {
      errors.push(`${entry.name}: ${uiCheck.issues.join("；")}`);
      continue;
    }

    // L0 无代码：不读 entry，组件在宿主注册表里
    if (tier === "L0") {
      plugins.push({ manifest, dir });
      continue;
    }

    const entryFile = typeof m.entry === "string" ? m.entry : "";
    if (!entryFile && workbench && slots.length === 0) {
      plugins.push({ manifest, dir });
      continue;
    }
    if (!isPluginRelativeHtmlPath(entryFile)) {
      errors.push(
        `${entry.name}: U 插件 entry 必须指向插件目录内的 .html（iframe 文档，不能跳出插件目录）`,
      );
      continue;
    }
    try {
      plugins.push({ manifest, dir, html: readHtml(dir, entryFile), url: uiPluginUrl(pluginId, entryFile) });
    } catch (error) {
      errors.push(`${entry.name}: entry ${String(error)}`);
    }
  }

  return { plugins, errors };
}

/**
 * 协议层用：按插件 id 找目录（只读 plugin.json，不加载 HTML——一个页面要发好几个请求）。
 * 规则与 scanUiPlugins 一致：跳过 `_` / `.` 前缀（内部状态、版本归档）。
 */
export function uiPluginDirOf(dataRoot: string, id: string): string | null {
  const root = path.join(dataRoot, "plugins");
  if (!fs.existsSync(root)) return null;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith("_") || entry.name.startsWith(".")) continue;
    const file = path.join(root, entry.name, "plugin.json");
    if (!fs.existsSync(file)) continue;
    try {
      const m = JSON.parse(fs.readFileSync(file, "utf-8")) as { id?: unknown };
      if (m.id === id) return path.join(root, entry.name);
    } catch {
      // 坏 manifest 跳过
    }
  }
  return null;
}

/**
 * 私有目录黑名单（P1-#25，2026-11-22）：state/ 是插件运行态，可能躺着凭据碎片
 * （L2 recipe 的明文 env 会经 plugins.file 被渲染层读到——此前只挡了目录外，没挡目录内的私有区）。
 * 与 plugin-files.ts 的 SKIP_DIRS 同口径；隐藏目录一律不 served。
 */
const PRIVATE_DIRS = new Set(["state", "node_modules", ".git", ".versions", "__pycache__"]);

function hasPrivateSegment(rel: string): boolean {
  return rel.split(/[\\/]/).some((s) => s !== "" && (s.startsWith(".") || PRIVATE_DIRS.has(s)));
}

/**
 * 协议层用：把 URL 里的相对路径解析成插件目录内的真实文件。
 *
 * 跳出插件目录的一律 null——`../`、绝对路径、指向目录外的符号链接都算。
 * 目录内的私有区（state/ 等）也一律 null：请求路径与 realpath 后的路径**都查**，
 * 符号链接拐进 state/ 同样拒。自定义协议绝不能变成"读任意本地文件"的通道。
 */
export function resolvePluginFile(rootDir: string, relative: string): string | null {
  let root: string;
  try {
    root = fs.realpathSync(rootDir);
  } catch {
    return null;
  }
  if (hasPrivateSegment(relative)) return null;
  const target = path.resolve(root, relative);
  if (target !== root && !target.startsWith(root + path.sep)) return null;
  let abs: string;
  try {
    abs = fs.realpathSync(target);
  } catch {
    return null;
  }
  if (!abs.startsWith(root + path.sep)) return null;
  if (hasPrivateSegment(path.relative(root, abs))) return null;
  try {
    return fs.statSync(abs).isFile() ? abs : null;
  } catch {
    return null;
  }
}

// M2-12：多 provider 预设 + models.yaml + 模型发现（§4.4 L601–603）。
// 配置驱动：内置五家预设只是"推荐值"，增删厂商只动 ~/.lynn/models.yaml，不改主程序。
// 模型发现：OpenAI-compatible GET {baseUrl}/models（5s 超时，失败如实报错）。
import * as fs from "node:fs";
import * as path from "node:path";

export interface ProviderPreset {
  id: string;
  name: string;
  baseUrl: string;
  /** 常用模型（推荐顺序） */
  models: string[];
  contextWindow: number;
  /** 计价提示（$/1M tokens，input/output），未知价如实写 null */
  pricing?: { input: number | null; output: number | null; note?: string };
}

/**
 * 内置预设（2026-11-22 按 pi-ai@1.6.0 + 各厂商官方文档核对更新）。
 *
 * 数据源：
 *  · DeepSeek  — api-docs.deepseek.com/zh-cn/quick_start/pricing（base_url 无 /v1 后缀）
 *  · GLM       — pi-ai zai-coding-cn.json + docs.bigmodel.cn/cn/guide/start/model-overview
 *                base_url 用 coding 端点（与 pi-ai 一致），模型已迭代到 GLM-5.x
 *  · Kimi      — pi-ai moonshotai-cn.json + platform.kimi.com/docs/models
 *                旧 moonshot-v1-* / kimi-latest 已下线，现为 kimi-k3.1-pro / kimi-k3
 *  · Qwen      — help.aliyun.com/zh/model-studio/getting-started/models
 *                DashScope 兼容端点不变，模型已迭代到 qwen4-max / qwen3.8-flash
 *  · MiniMax   — pi-ai minimax-cn.json + platform.minimax.cn/docs/guides/models-intro
 *                base_url 改为 api.minimaxi.com/v1（OpenAI 兼容），旧 api.minimax.chat 已弃用；
 *                旧 abab6.5s-chat / MiniMax-Text-01 已下线，现为 MiniMax-M3.1-Flash / M3
 */
export const PRESETS: ProviderPreset[] = [
  {
    id: "deepseek",
    name: "DeepSeek（深度求索）",
    baseUrl: "https://api.deepseek.com",
    models: ["deepseek-flash", "deepseek-v4-pro"],
    contextWindow: 1000000,
    pricing: { input: null, output: null, note: "价格随峰谷浮动，以官网为准" },
  },
  {
    id: "glm",
    name: "GLM（智谱）",
    baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
    models: ["glm-5.3", "glm-5.3-flash", "glm-5.2"],
    contextWindow: 1000000,
    pricing: { input: null, output: null, note: "以 open.bigmodel.cn 为准" },
  },
  {
    id: "kimi",
    name: "Kimi（月之暗面）",
    baseUrl: "https://api.moonshot.cn/v1",
    models: ["kimi-k3.1-pro", "kimi-k3", "kimi-k2.6"],
    contextWindow: 1048576,
    pricing: { input: null, output: null, note: "以 platform.kimi.com 为准" },
  },
  {
    id: "qwen",
    name: "Qwen（通义千问）",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    models: ["qwen4-max", "qwen3.8-flash", "qwen3.7-plus"],
    contextWindow: 1000000,
    pricing: { input: null, output: null, note: "以阿里云百炼为准" },
  },
  {
    id: "minimax",
    name: "MiniMax",
    baseUrl: "https://api.minimaxi.com/v1",
    models: ["MiniMax-M3.1-Flash", "MiniMax-M3"],
    contextWindow: 1000000,
    pricing: { input: null, output: null, note: "以 platform.minimax.cn 为准" },
  },
];

/**
 * 按厂商名/ID 查预设上下文窗口（2026-11-13 缓存审计）：
 * Pi 的压缩触发时机完全取决于注册给它的 contextWindow——此前硬编码 128000，
 * 对 MiniMax 这类百万窗口的模型意味着**提前压缩**（每次压缩 = 整段前缀缓存作废 +
 * 全价重读，实测一次 41 万 token）。未知厂商如实返回 null（调用方用安全默认值）。
 */
export function presetContextWindow(provider: string | undefined): number | null {
  const key = (provider ?? "").trim().toLowerCase();
  if (!key) return null;
  for (const p of PRESETS) {
    if (p.id.toLowerCase() === key || p.name.toLowerCase().includes(key)) return p.contextWindow;
  }
  return null;
}

// ---------- models.yaml（手写 YAML 子集：providers 列表的扁平键值） ----------

export interface ProviderEntry {
  id: string;
  name: string;
  baseUrl: string;
  /** API Key 的凭据名（经内核凭据代理下发，文件里绝不落明文 Key） */
  apiKeyRef?: string;
  models: string[];
  contextWindow?: number;
}

/**
 * 解析 models.yaml 的子集形状：
 *   providers:
 *     - id: deepseek
 *       name: DeepSeek
 *       base_url: https://...
 *       models: [deepseek-chat, deepseek-reasoner]
 * 列表项用 "name: value" 行 + 可选 "name: [a, b]" 行内数组；足够本 schema 往返。
 */
export function parseModelsYaml(text: string): { providers: ProviderEntry[]; error?: string } {
  const lines = text.split(/\r?\n/);
  const providers: ProviderEntry[] = [];
  let cur: Partial<ProviderEntry> | null = null;
  let inProviders = false;
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (/^providers:\s*$/.test(line.trim())) {
      inProviders = true;
      continue;
    }
    if (/^\S/.test(line)) {
      inProviders = inProviders && false; // 顶层其他键：退出 providers 段
      continue;
    }
    if (!inProviders) continue;
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item) {
      if (cur) providers.push(cur as ProviderEntry);
      cur = {};
      const kv = /^(\w[\w-]*):\s*(.*)$/.exec(item[1]);
      if (kv) assignField(cur, kv[1], kv[2]);
      continue;
    }
    const kv = /^\s+(\w[\w-]*):\s*(.*)$/.exec(line);
    if (kv && cur) assignField(cur, kv[1], kv[2]);
  }
  if (cur) providers.push(cur as ProviderEntry);
  // 校验：缺 id/base_url 的条目如实报，不静默丢
  const bad = providers.filter((p) => !p.id || !p.baseUrl);
  if (bad.length) {
    return { providers: [], error: `models.yaml 有 ${bad.length} 个 provider 缺 id 或 base_url，整份不生效` };
  }
  return { providers };
}

function assignField(target: Partial<ProviderEntry>, key: string, rawVal: string): void {
  const val = rawVal.trim();
  const str = /^"(.*)"$/.exec(val)?.[1] ?? /^'(.*)'$/.exec(val)?.[1] ?? val;
  switch (key) {
    case "id":
      target.id = str;
      break;
    case "name":
      target.name = str;
      break;
    case "base_url":
      target.baseUrl = str;
      break;
    case "api_key_ref":
      target.apiKeyRef = str;
      break;
    case "context_window":
      target.contextWindow = Number(str) || undefined;
      break;
    case "models": {
      const m = /^\[(.*)\]$/.exec(str);
      target.models = m
        ? m[1].split(",").map((x) => x.trim()).filter(Boolean)
        : str
          ? [str]
          : [];
      break;
    }
    default:
      break; // 未知字段忽略（向前兼容）
  }
}

export function serializeModelsYaml(providers: ProviderEntry[]): string {
  const lines: string[] = ["providers:"];
  for (const p of providers) {
    lines.push(`  - id: ${p.id}`);
    if (p.name) lines.push(`    name: ${p.name}`);
    lines.push(`    base_url: ${p.baseUrl}`);
    if (p.apiKeyRef) lines.push(`    api_key_ref: ${p.apiKeyRef}`);
    lines.push(`    models: [${(p.models ?? []).join(", ")}]`);
    if (p.contextWindow) lines.push(`    context_window: ${p.contextWindow}`);
  }
  return lines.join("\n") + "\n";
}

export function loadProviders(dataRoot: string): { providers: ProviderEntry[]; error?: string } {
  const file = path.join(dataRoot, "models.yaml");
  if (!fs.existsSync(file)) return { providers: [] };
  try {
    return parseModelsYaml(fs.readFileSync(file, "utf-8"));
  } catch (err) {
    return { providers: [], error: `models.yaml 读取失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

export function saveProviders(dataRoot: string, providers: ProviderEntry[]): void {
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.writeFileSync(path.join(dataRoot, "models.yaml"), serializeModelsYaml(providers), "utf-8");
}

// ---------- 模型发现（OpenAI-compatible /models） ----------

export async function discoverModels(baseUrl: string, apiKey?: string, timeoutMs = 5000): Promise<{ models: string[]; error?: string }> {
  const url = `${baseUrl.replace(/\/+$/, "")}/models`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    });
    if (!res.ok) return { models: [], error: `模型发现失败：HTTP ${res.status}` };
    const j = (await res.json()) as { data?: { id?: string }[] };
    const ids = (j?.data ?? []).map((m) => m?.id).filter((x): x is string => typeof x === "string");
    return { models: ids };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { models: [], error: msg.includes("abort") ? `模型发现超时（${timeoutMs}ms）` : `模型发现失败：${msg}` };
  } finally {
    clearTimeout(timer);
  }
}

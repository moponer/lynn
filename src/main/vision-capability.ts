/**
 * 视觉能力探测（2026-11-28）。
 *
 * 用户提醒：「图片不是给多模态带识图的模型才有用吗？没有识图能力的发了也没用」，
 * 并明确口径：**不支持识图的模型直接报出拒绝**——不要偷偷降级成 OCR 假装看过。
 *
 * 做法：每个模型探一次（发一张 1×1 图问一句，能正常回 → 有视觉），结果缓存；
 * 没视觉就把图**拦下来不发**，并如实告诉用户/成员"当前模型不支持看图"。
 */
const cache = new Map<string, boolean>();

/** 1×1 红色 PNG（探测用，几字节） */
const PROBE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function keyOf(baseUrl: string, model: string): string {
  return `${String(baseUrl ?? "").replace(/\/+$/, "")}|${model}`;
}

/** 这个模型能不能看图（只探一次；探测失败按"不能"处理） */
export async function modelSeesImages(input: {
  baseUrl: string;
  apiKey: string;
  model: string;
}): Promise<boolean> {
  const key = keyOf(input.baseUrl, input.model);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;

  let ok = false;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12_000);
    const res = await fetch(`${String(input.baseUrl).replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${input.apiKey}` },
      body: JSON.stringify({
        model: input.model,
        max_tokens: 8,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "这是什么颜色？只回答颜色。" },
              { type: "image_url", image_url: { url: `data:image/png;base64,${PROBE_PNG}` } },
            ],
          },
        ],
      }),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      const text = await res.text();
      ok = /"choices"\s*:/.test(text) && !/"error"\s*:/.test(text.slice(0, 400));
    }
  } catch {
    ok = false;
  }
  cache.set(key, ok);
  return ok;
}

/** 已知结论（用于配置里显式声明，跳过探测） */
export function rememberVision(baseUrl: string, model: string, value: boolean): void {
  cache.set(keyOf(baseUrl, model), value);
}

/** 测试用 */
export function _clearVisionCache(): void {
  cache.clear();
}

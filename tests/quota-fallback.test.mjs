// 额度故障自动转移（2026-11-25）：主力模型额度死 → 自动切另一端点可用模型，重置熔断。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-qfb-"));
const modelEntry = (id, provider, baseUrl, model) => ({
  id, provider, baseUrl, model, label: model,
  apiKey: { encrypted: false, data: "key-" + id }, updatedAt: new Date().toISOString(),
});
function seed(root, models, defaultId) {
  const def = models.find((m) => m.id === defaultId);
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({
    model: { provider: def.provider, baseUrl: def.baseUrl, model: def.model, apiKey: def.apiKey, updatedAt: def.updatedAt },
    models, defaultModelId: defaultId,
    prefs: { autoStart: false, heartbeat: false, supervisor: false },
  }), "utf-8");
}

test("主力模型额度用尽 → 自动切到另一端点备用模型 + 重置熔断", () => {
  const root = tmp();
  seed(root, [modelEntry("mA", "dead", "http://dead-endpoint/v1", "model-a"), modelEntry("mB", "alive", "http://alive-endpoint/v1", "model-b")], "mA");
  const kernel = new Kernel(root);
  assert.equal(kernel.settings.getDefaultModelId(), "mA", "初始默认 A");
  kernel["noteQuotaExhausted"]("模型请求失败 HTTP 429：已达到 Token Plan 用量上限");
  assert.equal(kernel.settings.getDefaultModelId(), "mB", "应自动切到备用 B");
  assert.equal(kernel["quotaBlockedUntil"], 0, "切换后熔断应重置");
  assert.equal(kernel["quotaStrikes"], 0, "strikes 应重置");
});

test("只有一个模型（无备用）→ 不切换，保留熔断", () => {
  const root = tmp();
  seed(root, [modelEntry("mA", "dead", "http://dead/v1", "model-a")], "mA");
  const kernel = new Kernel(root);
  kernel["noteQuotaExhausted"]("429 额度用尽");
  assert.equal(kernel.settings.getDefaultModelId(), "mA", "无备用不切换");
  assert.ok(kernel["quotaBlockedUntil"] > Date.now(), "应保留熔断冷却");
});

test("防抖：刚切过 2 分钟内不再切（避免来回切）", () => {
  const root = tmp();
  seed(root, [modelEntry("mA", "dead", "http://dead-endpoint/v1", "model-a"), modelEntry("mB", "alive", "http://alive-endpoint/v1", "model-b")], "mA");
  const kernel = new Kernel(root);
  kernel["noteQuotaExhausted"]("429 额度用尽");
  assert.equal(kernel.settings.getDefaultModelId(), "mB", "第一次切到 B");
  kernel["noteQuotaExhausted"]("429 额度用尽");
  assert.equal(kernel.settings.getDefaultModelId(), "mB", "防抖期内不重复切");
});

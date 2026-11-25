// 全局自主轮预算闸（2026-11-25）：非用户轮每小时硬上限，防巡检/心跳空转烧光额度。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-atb-"));
function setup() {
  const root = tmp();
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({
    model: { provider: "t", baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
    prefs: { autoStart: false, heartbeat: false, supervisor: false },
  }), "utf-8");
  return new Kernel(root);
}

test("内部轮达每小时上限 → 跳过（不再起轮烧额度）", () => {
  const kernel = setup();
  // 预填满 30 个近 1 小时内的自主轮时间戳（默认上限 30）
  kernel["autoTurnTimestamps"] = Array.from({ length: 30 }, () => Date.now());
  kernel["submitTurnIfIdle"]("[自动巡检] 测试", { internal: true, ephemeral: true });
  assert.equal(kernel["autoTurnTimestamps"].length, 30, "超限内部轮不应增加时间戳");
});

test("内部轮未达上限 → 正常计入", () => {
  const kernel = setup();
  kernel["autoTurnTimestamps"] = [Date.now()];
  // 未达上限：会推进到 submitTurn（无模型会失败，但时间戳已计入）
  try { kernel["submitTurnIfIdle"]("[自动巡检] 测试", { internal: true, ephemeral: true }); } catch {}
  assert.equal(kernel["autoTurnTimestamps"].length, 2, "未超限应计入");
});

test("超过 1 小时的旧时间戳被清理（不占用预算）", () => {
  const kernel = setup();
  // 30 个都是 2 小时前的 → 应被清理，新轮可计入
  kernel["autoTurnTimestamps"] = Array.from({ length: 30 }, () => Date.now() - 2 * 3600_000);
  try { kernel["submitTurnIfIdle"]("[自动巡检] 测试", { internal: true, ephemeral: true }); } catch {}
  assert.equal(kernel["autoTurnTimestamps"].length, 1, "旧时间戳清理后只剩新轮");
});

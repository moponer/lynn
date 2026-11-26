// 卡片人话/详情强制分流（原型 B，2026-11-26）：card() 是所有卡的统一出口。
// 验证：技术原文进 detail，主文本是人话。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-card-human-"));
function setup() {
  const root = tmp();
  fs.writeFileSync(
    path.join(root, "settings.json"),
    JSON.stringify({
      model: { provider: "t", baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
      prefs: { autoStart: false, heartbeat: false, supervisor: false },
    }),
    "utf-8",
  );
  return { root, kernel: new Kernel(root) };
}

test("card()：有 speak 用它当主文本，原文进 detail", async () => {
  const { root, kernel } = setup();
  await kernel.init();
  try {
    const raw = "【完成】详见 F:\\proxy\\facts\\a.md，第 8 轮，20K tokens。";
    const card = kernel["card"]({
      kind: "tool",
      badge: "汇报",
      title: "测试",
      body: raw,
      speak: "看完了，是空壳。",
    });
    assert.equal(card.text, "看完了，是空壳。", "主文本必须是人话 speak");
    assert.equal(card.detail, raw, "原文进 detail 供展开");
  } finally {
    await kernel.dispose();
  }
});

test("card()：没有 speak → 从 body 清洗出人话，原文进 detail", async () => {
  const { root, kernel } = setup();
  await kernel.init();
  try {
    const raw = "【完成有保留】desktop-client 是 Electron 空壳：只接了 4 个 IPC 通道。详见 F:\\proxy\\facts\\a.md。";
    const card = kernel["card"]({ kind: "tool", badge: "回报", title: "测试", body: raw });
    assert.match(card.text ?? "", /Electron 空壳/);
    assert.ok(!(card.text ?? "").includes("F:\\proxy"), "主文本不含路径");
    assert.equal(card.detail, raw, "原文完整保留在 detail");
  } finally {
    await kernel.dispose();
  }
});

test("card()：短人话不重复拆 detail", async () => {
  const { root, kernel } = setup();
  await kernel.init();
  try {
    const card = kernel["card"]({ kind: "lynn", text: "看完了。" });
    assert.equal(card.text, "看完了。");
    assert.equal(card.detail, undefined, "本身就是人话就不加 detail");
  } finally {
    await kernel.dispose();
  }
});

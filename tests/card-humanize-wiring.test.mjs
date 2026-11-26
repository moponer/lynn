// 源头对话式输出（2026-11-26 重构）：干净内容在生成侧保证，前端不清洗。
// 验证三个源头点：派单卡 speak 即正文、契约进 detail；回报卡 say 即正文；无兜底改写。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-src-"));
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

test("card()：透传调用方给的 text/body/detail，不做任何清洗", async () => {
  const { root, kernel } = setup();
  await kernel.init();
  try {
    const raw = "【完成有保留】详见 F:\\proxy\\facts\\a.md，第 8 轮，20K tokens。";
    const card = kernel["card"]({
      kind: "tool",
      badge: "汇报",
      title: "测试",
      body: "看完了，是空壳。",
      detail: raw,
    });
    // 源头给了什么，卡片就是什么——没有过滤器
    assert.equal(card.body, "看完了，是空壳。");
    assert.equal(card.detail, raw);
    assert.equal(card.text, undefined, "不再自动生成 text");
  } finally {
    await kernel.dispose();
  }
});

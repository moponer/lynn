// 对话流统一为"人说话"（2026-11-26 用户第三次否定契约卡样式）：
// 派单卡正文必须是一句人话，不允许出现契约/授权清单，也不允许挂 detail 折叠。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-unified-"));
function setup() {
  const root = tmp();
  fs.writeFileSync(
    path.join(root, "settings.json"),
    JSON.stringify({
      model: { provider: "t", baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
      prefs: { autoStart: true, heartbeat: false, supervisor: false, orchestratorGate: "shadow" },
    }),
    "utf-8",
  );
  const teams = new TeamStore(root);
  teams.createTeam("team-x", "测试队");
  teams.writeMember("team-x", {
    name: "林工", role: "开发", goal: "完成任务", boundaries: ["只动工作区"],
    tools: ["read_file", "write_file"], model: "m",
    limits: { maxTurns: 8, budgetTokens: 120000, wallClockMin: 10 },
    outputContract: { deliverable: "out.md", evidence: [], acceptance: ["a"] },
    escalateWhen: "卡住", body: "",
  });
  const kernel = new Kernel(root);
  return { root, kernel };
}

const BRIEF =
  "【目标】读材料写产物\n【完成标准】产出 out.md\n【材料与位置】工作区\n【限制】只动工作区";

test("派单卡：正文只有一句人话，没有契约/授权清单，也不挂 detail", async () => {
  const { kernel } = setup();
  await kernel.init();
  try {
    kernel.runTool("assign_task", { teamId: "team-x", member: "林工", brief: BRIEF, deadline: "10 分钟" });
    const feed = kernel.handle("session.snapshot").feed;
    const card = feed.find((c) => c.badge === "派单");
    assert.ok(card, "应该有派单卡");

    // 一句话人话（点名 @ 是群聊纪律，人话里带 @ 正常）
    assert.match(card.body ?? "", /开工了，交给 @?林工|接着做/);
    // 契约/授权清单一个字都不许出现
    const text = `${card.body ?? ""}${card.text ?? ""}${card.detail ?? ""}`;
    for (const banned of ["任务契约", "本次授权", "可写：", "可读：", "产物：", "[x]"]) {
      assert.ok(!text.includes(banned), `对话流里不该出现「${banned}」`);
    }
    assert.equal(card.detail, undefined, "授权明细不挂对话卡的折叠区");
  } finally {
    await kernel.dispose();
  }
});

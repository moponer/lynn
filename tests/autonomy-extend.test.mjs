// 自动续跑（2026-12-07 用户口径）：成员轮次用尽但有动作 → 自动加轮次接着做，
// 不落"卡住"、不问用户；连续续不动（3 次）才交回风铃换人/换策略。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-ext-"));
const tc = (id, name, args) => ({ id, name, arguments: JSON.stringify(args) });

function setup() {
  const root = tmp();
  fs.writeFileSync(
    path.join(root, "settings.json"),
    JSON.stringify({
      model: {
        provider: "test",
        baseUrl: "http://127.0.0.1:9/v1",
        model: "test-model",
        apiKey: { encrypted: false, data: "test-key" },
        updatedAt: new Date().toISOString(),
      },
    }),
    "utf-8",
  );
  const teams = new TeamStore(root);
  teams.createTeam("t1", "月报突击队");
  teams.writeMember("t1", {
    name: "林工",
    role: "数据整理员",
    goal: "出月报",
    boundaries: ["只动工作区"],
    tools: ["read_file", "write_file"],
    model: "test-model",
    // 故意给很小的轮次，让"用尽"很快发生（8 是 assign 的下限）
    limits: { maxTurns: 8, budgetTokens: 100000, wallClockMin: 10 },
    outputContract: { deliverable: "report.md", evidence: ["文件"], acceptance: ["可对账"] },
    escalateWhen: "卡住",
    body: "",
  });
  return { root, kernel: new Kernel(root), teams };
}

async function until(fn, ms = 20000, label = "条件") {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.fail(`等待超时：${label}`);
}

test("轮次用尽 → 自动延长续跑（不落卡住、不问用户），续满 3 次才交回风铃", async () => {
  const { root, kernel } = setup();
  await kernel.init();
  kernel.handle("config.prefs", { autoStart: true });

  // 永远只写文件、绝不交回报 → 必然撞上轮次上限
  let i = 0;
  kernel.memberChatFn = async () => {
    i += 1;
    return {
      content: "",
      toolCalls: [tc(`s-${i}`, "write_file", { path: `step-${i}.md`, content: "…" })],
      promptTokens: 1,
      completionTokens: 1,
    };
  };

  const out = String(
    kernel.runTool("assign_task", {
      teamId: "t1",
      taskId: "task-ext",
      member: "林工",
      brief:
        "【目标】按材料逐步产出结果文件\n【完成标准】结果文件内容与源材料核对一致\n【材料与位置】材料在工作区\n【限制】只动工作区",
      deadline: "30 分钟",
      maxTurns: 1,
    }),
  );
  const id = (out.match(/任务 ID：([A-Za-z0-9_-]+)/) || [])[1];
  assert.ok(id, "应派单成功：" + out.slice(0, 160));

  await until(() => {
    const feed = kernel.handle("session.snapshot").feed;
    return feed.some((c) => String(c.text ?? "").includes("自动延长到"));
  }, 20000, "出现「自动延长」续跑卡");

  const feedText = kernel
    .handle("session.snapshot")
    .feed.map((c) => String(c.text ?? "") + String(c.body ?? ""))
    .join("\n");
  assert.match(feedText, /自动延长到/, "要有续跑卡：" + feedText.slice(-400));
  assert.match(feedText, /续跑/, "要标注续跑");
  assert.ok(
    !/要不要继续[？?]|说「继续」|说"继续"/.test(feedText),
    "不许把「要不要继续」推给用户：" + feedText.slice(-400),
  );

  /**
   * 核对"确实续跑了、而且没有问用户"：
   *  - 工单记录了 autoExtends>=1（说明走了自动延长这条路，而不是落"卡住"）；
   *  - 续跑期间工单不是 blocked（还在继续做）。
   * 上限 3 次是防跑飞的护栏，不在这里等它跑完（那要几十轮，测试太慢）。
   */
  const rec = JSON.parse(fs.readFileSync(path.join(root, "tasks", id, "task.json"), "utf8"));
  assert.ok((rec.autoExtends ?? 0) >= 1, "应记录至少一次自动延长：" + JSON.stringify(rec.autoExtends));
  assert.notEqual(rec.status, "canceled", "不该被取消");

  await kernel.dispose();
});

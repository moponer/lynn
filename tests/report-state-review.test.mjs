/**
 * B5（2026-11-20 打磨）：成员回报四态真正落到「唤醒风铃」这一步。
 *
 * 原来不管成员报【完成】还是【受阻】/【缺上下文】，唤醒风铃时都只说「现在验收」——
 * 一份「我做不下去 / 材料不够」的回报被当成正常交付让她去 accept/reject，是典型误解源。
 * 现在用唯一解析器 parseMemberReportState 分流：受阻/缺信息 → 提示「不是做完了，别直接 accept」；
 * 其余 → 照旧走验收流程。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-state-"));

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
  teams.createTeam("t1", "月报队");
  teams.writeMember("t1", {
    name: "林工",
    role: "数据整理员",
    goal: "出月报",
    boundaries: ["只动工作区"],
    tools: ["read_file", "write_file"],
    model: "test-model",
    limits: { maxTurns: 6, budgetTokens: 100000, wallClockMin: 10 },
    outputContract: { deliverable: "r.md", evidence: ["报告"], acceptance: ["可对账"] },
    escalateWhen: "卡住",
    body: "",
  });
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false });
  return { kernel };
}

/** 抓取下一次 drainReviewPending 注入的文本（不真调模型） */
function captureNextTurn(kernel) {
  let captured = "";
  kernel.submitTurn = (text) => {
    captured = text;
  };
  return () => captured;
}

test("受阻回报：唤醒风铃时说清「不是做完了」，不让她直接验收", () => {
  const { kernel } = setup();
  const get = captureNextTurn(kernel);
  kernel.busy = false;
  kernel.wakeLynnForReview("task-1", "林工", "【受阻】缺 D:/data 的写权限，做不下去");
  const text = get();
  assert.match(text, /受阻/, "要点出受阻口径");
  assert.match(text, /没做完|不是.*做完了/, "说清这是没做完，不是交付");
  assert.match(text, /不要.*accept/, "明确别直接 accept");
  assert.doesNotMatch(text, /现在验收：/, "不该套用正常验收流程");
});

test("缺上下文回报：同样按「没做完」处置", () => {
  const { kernel } = setup();
  const get = captureNextTurn(kernel);
  kernel.busy = false;
  kernel.wakeLynnForReview("task-1", "林工", "【缺上下文】简报没给口径，没法对账");
  const text = get();
  assert.match(text, /缺上下文/);
  assert.match(text, /不要.*accept/);
});

test("正常完成回报：照旧走验收流程（不误伤）", () => {
  const { kernel } = setup();
  const get = captureNextTurn(kernel);
  kernel.busy = false;
  kernel.wakeLynnForReview("task-1", "林工", "【完成】月报已写好，数字对得上");
  const text = get();
  assert.match(text, /现在验收：/, "完成回报仍走验收");
  assert.doesNotMatch(text, /不要.*accept/, "完成回报不该出现受阻处置");
});

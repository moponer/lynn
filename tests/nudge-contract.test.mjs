// 补话也要过契约闸（2026-11-27 真机）：风铃给只读评审员下"把内容写进文件"的指令，
// 成员只能回"我无写权限、属越界"，白跑一轮。派单有闸、补话没闸等于留了个后门。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-nudge-"));

function setup(memberTools) {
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
  teams.createTeam("t1", "队");
  teams.writeMember("t1", {
    name: "评审员", role: "只读评审", goal: "核对", boundaries: ["只读"],
    tools: memberTools, model: "m",
    limits: { maxTurns: 8, budgetTokens: 100000, wallClockMin: 10 },
    outputContract: { deliverable: "结论", evidence: [], acceptance: ["a"] },
    escalateWhen: "卡住", body: "",
  });
  const kernel = new Kernel(root);
  return { root, kernel };
}

const BRIEF = "【目标】看看现状\n【完成标准】结论清楚\n【材料与位置】工作区\n【限制】只读";

/** 造一张"成员正在跑"的单：直接登记 memberRuns，绕开真跑模型 */
function seedRunning(kernel) {
  const out = String(kernel.runTool("assign_task", { teamId: "t1", member: "评审员", brief: BRIEF, deadline: "10 分钟" }));
  const id = /任务 ID：([A-Za-z0-9_-]+)/.exec(out)?.[1];
  assert.ok(id, "要先派出一张单：" + out.slice(0, 160));
  kernel.memberRuns.set(id, { stop: () => {} });
  return id;
}

test("只读成员 + 要求写文件 → 补话被退回，并指给能写的人", () => {
  const { kernel } = setup(["read_file", "list_dir", "grep"]);
  try {
    const id = seedRunning(kernel);
    const out = String(kernel.nudgeMember(id, "把 §2/§3 的待补全填上，写进 F:\\proxy\\facts\\现状盘点.md"));
    assert.match(out, /只读岗|没有 write_file/);
    assert.match(out, /reworkTaskId|有写工具/, "要给出路");
    assert.ok(!/已送达/.test(out), "不能假称已送达");
  } finally {
    kernel.dispose();
  }
});

test("只读成员 + 只读要求（核对/挑错）→ 正常送达", () => {
  const { kernel } = setup(["read_file", "list_dir", "grep"]);
  try {
    const id = seedRunning(kernel);
    const out = String(kernel.nudgeMember(id, "逐条回源核对 §2/§3 每条结论有没有文件与行号证据"));
    assert.match(out, /已送达/);
  } finally {
    kernel.dispose();
  }
});

test("有写工具的成员 + 写文件要求 → 不拦", () => {
  const { kernel } = setup(["read_file", "write_file", "edit_file"]);
  try {
    const id = seedRunning(kernel);
    const out = String(kernel.nudgeMember(id, "把待补的内容写进文件"));
    assert.match(out, /已送达/);
  } finally {
    kernel.dispose();
  }
});

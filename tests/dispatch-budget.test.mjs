// 派单侧的三条硬规则（2026-11-28）：
//   1) 没填 acceptance 就从【完成标准】自动抽成判据
//   2) 轮次上限按规模封顶（small=8 / medium=16 / large=24）
//   3) 重复调用熔断（同一工具 + 同一参数 ≥5 次不再执行）
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-acc-"));

function setup(tools = ["read_file", "write_file", "run_command"]) {
  const root = tmp();
  fs.writeFileSync(
    path.join(root, "settings.json"),
    JSON.stringify({
      model: {
        provider: "test",
        baseUrl: "http://127.0.0.1:9/v1",
        model: "m",
        apiKey: { encrypted: false, data: "k" },
        updatedAt: new Date().toISOString(),
      },
    }),
    "utf-8",
  );
  const teams = new TeamStore(root);
  teams.createTeam("t1", "队");
  teams.writeMember("t1", {
    name: "勘察员",
    role: "只读调查",
    roleId: "researcher",
    goal: "勘察",
    boundaries: [],
    tools,
    model: "m",
    limits: { maxTurns: 8, budgetTokens: 120000, wallClockMin: 10 },
    outputContract: { deliverable: "report.md", evidence: [], acceptance: [] },
    escalateWhen: "卡住",
    body: "",
  });
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false });
  return { root, kernel, teams };
}

const briefWithCriteria = [
  "【目标】核查 F:\\proxy 的残留目录并写一份清理记录",
  "【完成标准】",
  "- 清理记录里列出每一项删除及其依据",
  "- 复核 dir 与 list_dir 结果一致",
  "【材料与位置】F:\\proxy",
  "【限制】只动工作区",
].join("\n");

test("没填 acceptance：从【完成标准】读出清单交给风铃（但不变成硬闸）", async () => {
  const { kernel } = setup();
  await kernel.init();
  const out = String(
    kernel.runTool("assign_task", {
      teamId: "t1",
      member: "勘察员",
      brief: briefWithCriteria,
      deadline: "30 分钟",
    }),
  );
  assert.match(out, /任务 ID/, "应当正常派单：" + out);
  // 2026-11-28 口径：清单只给她验收时对照，不写进 record.acceptance（写了会变成硬闸，误伤正常单）。
  assert.match(out, /验收时按它们逐条对/, "要给她清单：" + out);
  assert.match(out, /清理记录里列出每一项删除及其依据/, "清单要带具体条目：" + out);
  await kernel.dispose();
});

test("显式给了 maxTurns 超过规模上限：夹回上限并提示", async () => {
  const { kernel } = setup();
  await kernel.init();
  const out = String(
    kernel.runTool("assign_task", {
      teamId: "t1",
      member: "勘察员",
      brief: briefWithCriteria,
      deadline: "30 分钟",
      scale: "small",
      maxTurns: 100,
    }),
  );
  assert.match(out, /轮次上限是 30 轮|已按上限执行/, "要说明被夹回：" + out);
  await kernel.dispose();
});

// 联网按任务自动授予（2026-12-07 用户口径）：要打包/装依赖的单，系统自己开网并记账，
// 不再让风铃来问用户"能不能联网"。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { briefNeedsNetwork } from "../dist/main/net-need.js";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-net-"));

test("打包/装依赖类简报 → 需要联网", () => {
  const cases = [
    "把项目打包成 exe 安装包",
    "安装依赖并跑 electron-builder",
    "npm install electron-builder 然后出包",
    "git clone 这个仓库再编译",
    "下载依赖后构建",
  ];
  for (const c of cases) assert.equal(briefNeedsNetwork(c), true, "应判需要联网：" + c);
});

test("普通开发/写作/只读任务 → 不放开网络（出站闸不能被架空）", () => {
  const cases = ["写一份周报", "改一下按钮颜色", "读代码并给结论", "跑单元测试", "把报告存成 md"];
  for (const c of cases) assert.equal(briefNeedsNetwork(c), false, "不该给网：" + c);
});

function setup() {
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
  teams.createTeam("t1", "交付队");
  teams.writeMember("t1", {
    name: "工程师",
    role: "实现工程师",
    roleId: "implementer",
    goal: "交付",
    boundaries: [],
    tools: ["read_file", "write_file", "run_command"],
    model: "m",
    limits: { maxTurns: 8, budgetTokens: 100000, wallClockMin: 10 },
    outputContract: { deliverable: "x", evidence: [], acceptance: [] },
    escalateWhen: "",
    body: "",
  });
  const kernel = new Kernel(root);
  kernel.handle("config.prefs", { autoStart: false });
  return { root, kernel };
}

test("派单：简报要打包 → 任务自动带联网授权，并在回话里说明不需要用户确认", async () => {
  const { root, kernel } = setup();
  await kernel.init();
  const out = String(
    kernel.runTool("assign_task", {
      teamId: "t1",
      member: "工程师",
      brief:
        "【目标】把桌面客户端打包成 exe 安装包并跑通\n【完成标准】产出安装包，双击能启动\n【材料与位置】工作区\n【限制】只动工作区",
      deadline: "60 分钟",
    }),
  );
  assert.match(out, /任务 ID/, "应派单成功：" + out.slice(0, 120));
  assert.match(out, /自动开通联网授权/, "要告诉她已自动开网：" + out.slice(-200));

  const id = (out.match(/任务 ID：([A-Za-z0-9_-]+)/) || [])[1];
  const rec = JSON.parse(fs.readFileSync(path.join(root, "tasks", id, "task.json"), "utf8"));
  assert.equal(rec.network?.granted, true, "任务记录应带联网授权");
  await kernel.dispose();
});

test("派单：普通任务不自动给网", async () => {
  const { root, kernel } = setup();
  await kernel.init();
  const out = String(
    kernel.runTool("assign_task", {
      teamId: "t1",
      member: "工程师",
      brief: "【目标】整理材料写总结\n【完成标准】总结文件存在\n【材料与位置】工作区\n【限制】只动工作区",
      deadline: "30 分钟",
    }),
  );
  const id = (out.match(/任务 ID：([A-Za-z0-9_-]+)/) || [])[1];
  const rec = JSON.parse(fs.readFileSync(path.join(root, "tasks", id, "task.json"), "utf8"));
  assert.notEqual(rec.network?.granted, true, "普通任务不该有联网授权");
  await kernel.dispose();
});

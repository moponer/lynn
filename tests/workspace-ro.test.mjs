// 只读审计（2026-11-22 workspaceMode="ro"）：
// 纯审计/评估类任务不该拿到被审计目录的写权限——写区挪进任务卷宗，被审计目录只挂只读根。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";
import { TaskStore } from "../dist/main/task-store.js";

const AUDIT_BRIEF =
  "【目标】评估这个仓库的自动化链路能否端到端跑通\n【完成标准】逐条给出能跑通/半通/不通 + 文件:行号\n" +
  "【材料与位置】材料在仓库根目录\n【限制】只读分析，不许改任何源码";

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-ro-"));
  const teams = new TeamStore(root);
  teams.createTeam("t1", "只读审计组");
  teams.writeMember("t1", {
    name: "审计员",
    role: "代码审查",
    goal: "只读审计",
    boundaries: ["不改代码"],
    tools: ["read_file", "list_dir", "grep"],
    model: "deepseek-chat",
    limits: { maxTurns: 15, budgetTokens: 300000, wallClockMin: 30 },
    outputContract: { deliverable: "审计结论", evidence: ["文件:行号"], acceptance: ["逐条可核对"] },
    escalateWhen: "卡住",
    body: "",
  });
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, "package.json"), "{}");
  return { root, repo, kernel: new Kernel(root), tasks: new TaskStore(root) };
}

test("workspaceMode=ro：被审计目录降级为只读根，写区落进任务卷宗", () => {
  const { root, repo, kernel, tasks } = setup();
  kernel.handle("config.prefs", { autoStart: true });
  const reply = kernel.runTool("assign_task", {
    teamId: "t1",
    title: "只读审计",
    member: "审计员",
    brief: AUDIT_BRIEF,
    deadline: "今天",
    workspace: repo,
    workspaceMode: "ro",
    scale: "large",
  });
  assert.match(reply, /本单按大任务配置/, `scale 显式覆盖要生效：${reply.slice(0, 300)}`);
  const rec = tasks.list()[0];
  assert.ok(rec, "工单要建出来");
  assert.ok(
    rec.workspaceRoot.startsWith(path.join(root, "tasks", rec.id)),
    `写区应在任务卷宗内：${rec.workspaceRoot}`,
  );
  assert.deepEqual(rec.readRoots, [repo], "被审计目录要挂成只读根");
});

test("workspaceMode 缺省：行为不变（工作区就是被传的目录，可读写）", () => {
  const { repo, kernel, tasks } = setup();
  kernel.handle("config.prefs", { autoStart: true });
  kernel.runTool("assign_task", {
    teamId: "t1",
    title: "普通任务",
    member: "审计员",
    brief: AUDIT_BRIEF,
    deadline: "今天",
    workspace: repo,
  });
  const rec = tasks.list()[0];
  assert.equal(rec.workspaceRoot, repo, "不传 ro 时工作区仍是显式目录");
  assert.equal(rec.readRoots, undefined, "不传 ro 时不额外挂只读根");
});

test("workspaceMode=ro + 系统目录：拒绝授权，不静默放行", () => {
  const { kernel } = setup();
  kernel.handle("config.prefs", { autoStart: true });
  const sys = process.env.SystemRoot || "C:\\Windows";
  const reply = kernel.runTool("assign_task", {
    teamId: "t1",
    title: "只读审计系统目录",
    member: "审计员",
    brief: AUDIT_BRIEF,
    deadline: "今天",
    workspace: sys,
    workspaceMode: "ro",
  });
  assert.match(reply, /不能授权只读|不允许/, `边界目录要当场拒：${reply.slice(0, 300)}`);
});

test("审计类简报：默认仍 optional，但派单回复要提醒 evidencePolicy", () => {
  const { repo, kernel, tasks } = setup();
  kernel.handle("config.prefs", { autoStart: true });
  const reply = kernel.runTool("assign_task", {
    teamId: "t1",
    title: "审计提醒",
    member: "审计员",
    brief: AUDIT_BRIEF,
    deadline: "今天",
    workspace: repo,
  });
  assert.equal(tasks.list()[0].evidencePolicy, "optional", "默认策略不变（拍过板）");
  assert.match(reply, /evidencePolicy=required/, `但要提醒她这单该强制证据：${reply.slice(-200)}`);
});

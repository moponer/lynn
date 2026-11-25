// 风铃任务发布能力实测（2026-11-25）：真模型（Magpie smart-split）驱动编排回合，
// 观察任务分解 / 目标对齐 / 验收标准 / 工具分配。评估性脚本，非 pass/fail 单测。
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";
import { TeamStore } from "../dist/main/team-store.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-dispatch-test-"));
fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({
  model: { provider: "Magpie", baseUrl: "http://127.0.0.1:3425/v1", model: "group/smart-split", apiKey: { encrypted: false, data: "local" }, updatedAt: new Date().toISOString() },
  prefs: { autoStart: false, heartbeat: false, supervisor: false },
}), "utf-8");

const teams = new TeamStore(root);
teams.createTeam("t1", "调研组");
const member = (name, role, roleId, tools) => ({
  name, role, roleId, goal: "完成派单", boundaries: ["只动工作区"], tools, model: "group/smart-split",
  limits: { maxTurns: 12, budgetTokens: 200000, wallClockMin: 20 },
  outputContract: { deliverable: "report.md", evidence: ["报告"], acceptance: ["完成"] }, escalateWhen: "卡住", body: "",
});
teams.writeMember("t1", member("调研员", "调研", "researcher", ["read_file","list_dir","glob","grep","browser_navigate","browser_extract","browser_close"]));
teams.writeMember("t1", member("开发", "开发", "implementer", ["read_file","write_file","edit_file","glob","grep","run_command"]));

const kernel = new Kernel(root);
const scenario = process.argv[2] || "complex";
const requests = {
  complex: "帮我调研 clash-party 这个开源项目，输出一份结构化报告：它是什么、整体架构、前端结构、以及如何基于它二次开发。要有依据。",
  simple: "查一下 src/main/kernel.ts 这个文件大概有多少行，给我个数字就行。",
  ambiguous: "帮我优化一下性能。",
};
const req = requests[scenario] || scenario;

async function main() {
  await kernel.init();
  // 给一个真实项目根，让简单任务有工作区上下文
  try { kernel.handle("project.setRoot", { root: "F:\\spiker\\lynn" }); } catch {}
  console.log("=== 场景:", scenario, "===");
  console.log("用户请求:", req);
  console.log("piReady:", kernel.piReady);
  kernel.handle("feed.send", { text: req });
  // 等编排回合结束（busy=false）
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    const snap = kernel.handle("session.snapshot");
    if (!snap.turn.busy && Date.now() - t0 > 3000) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  await new Promise((r) => setTimeout(r, 1000));
  console.log("\n=== 风铃的回复/动作（feed）===");
  const snap = kernel.handle("session.snapshot");
  for (const c of snap.feed) {
    const txt = (c.text ?? c.body ?? "").slice(0, 300);
    console.log(`[${c.kind}${c.badge ? "/" + c.badge : ""}] ${c.title ?? ""} ${txt}`);
  }
  console.log("\n=== 派出的任务（taskStore）===");
  const tasks = kernel.taskStore.list();
  console.log("任务数:", tasks.length);
  for (const t of tasks) {
    console.log(`- [${t.id}] ${t.title}`);
    console.log(`  scale=${t.scale} status=${t.status} member=${t.member} tools=${(t.tools||[]).join(",")}`);
    console.log(`  acceptance=${JSON.stringify(t.acceptance||[])}`);
    console.log(`  brief=${(t.brief||"").slice(0,400)}`);
  }
  console.log("\n=== 待用户拍板的契约/问题 ===");
  for (const d of snap.board.decisions) console.log(`[${d.kind}] ${d.title ?? ""} ${(d.detail??"").slice(0,200)}`);
  await kernel.dispose();
  await new Promise((r) => setTimeout(r, 800));
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 }); } catch { /* 留给 OS */ }
}
main().catch((e) => { console.error("HARNESS ERROR", e); process.exit(1); });

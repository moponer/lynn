// 工具箱一次给齐（2026-11-27 用户：「工具给齐啊，成员不知道使用工具？？」）
//
// 之前的失败模式是"这件活需要的能力没在清单里"：
//   · 交代码要 verify → 没发 verify → 提交连拒 8 次
//   · 产 docx/xlsx/pptx → 没发 office_* → 成员说无法生成
//   · 改完 pptx 要自验 → 没有 office_read_doc → 它临时写 python 解包
// 现在从简报反推能力，一次补齐；只读岗仍然只读。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  requiredCapabilities,
  toolsForCapabilities,
  deriveMemberTools,
  capabilityLabel,
  BASELINE_MEMBER_TOOLS,
  composeMemberTools,
} from "../dist/main/member-capabilities.js";

test("办公产出：docx/xlsx/pptx → 写入 + 读取自验都补齐", () => {
  const tools = deriveMemberTools({
    brief: "做一份 周报.docx 和 台账.xlsx，再出一版 复盘.pptx",
    assigned: ["write_file"],
  });
  for (const t of ["office_write_docx", "office_write_table", "office_write_pptx", "office_read_doc", "office_read_table"]) {
    assert.ok(tools.includes(t), `应补齐 ${t}：${tools.join(",")}`);
  }
});

test("代码活：写 + 执行 + 自验（verify 必须在）", () => {
  const tools = deriveMemberTools({
    brief: "实现一个 CSV 汇总函数，写单元测试并跑 npm test",
    assigned: ["write_file"],
  });
  for (const t of ["write_file", "edit_file", "run_command", "verify"]) {
    assert.ok(tools.includes(t), `应补齐 ${t}：${tools.join(",")}`);
  }
});

test("只读岗位被派了要落盘的单 → 按任务补写（2026-11-28 用户口径）", () => {
  const tools = deriveMemberTools({
    brief: "核查现状并产出 修复记录.md",
    assigned: ["read_file", "list_dir"],
  });
  assert.ok(tools.includes("write_file"), "要落盘就该补写工具：" + tools.join(","));
  assert.ok(tools.includes("read_file"), "读工具当然还在");
});

test("探索单（explore）：不补写工具", () => {
  const caps = requiredCapabilities({ brief: "落盘一份调查结论到 md", mode: "explore" });
  const tools = toolsForCapabilities(caps, { canWrite: true });
  assert.ok(!tools.includes("write_file"), "探索单只要结论，不该给写：" + tools.join(","));
});

test("网页 / 界面任务：对应能力补齐", () => {
  const web = deriveMemberTools({ brief: "抓取这个网页 https://a.b 的表格", assigned: ["read_file"] });
  assert.ok(web.includes("browser_navigate"), "网页任务要有 browser：" + web.join(","));
  const gui = deriveMemberTools({ brief: "做界面功能验收，点按钮并截图对比", assigned: ["read_file", "run_command"] });
  assert.ok(gui.includes("gui_screenshot"), "界面任务要有 gui：" + gui.join(","));
});

test("普通问答型简报：不会平白涨价（只读 + 不硬塞办公）", () => {
  const tools = deriveMemberTools({ brief: "看一下这个目录里都有什么", assigned: ["read_file"] });
  assert.ok(tools.includes("read_file"));
  assert.ok(!tools.includes("office_write_docx"), "没提办公格式就不该塞办公写入：" + tools.join(","));
});

test("capabilityLabel：一句话说清能不能落盘（派单时最容易错的那条）", () => {
  assert.match(capabilityLabel(["read_file", "write_file", "run_command"]), /^默认能落盘/);
  assert.match(capabilityLabel(["read_file", "list_dir", "run_command"]), /只读岗/);
  assert.match(capabilityLabel(["read_file", "list_dir", "run_command"]), /能跑命令/);
  assert.match(capabilityLabel(["read_file", "office_write_docx"]), /默认能落盘/);
  assert.match(capabilityLabel(["read_file", "office_write_docx"]), /能出办公件/);
  assert.match(capabilityLabel([]), /只读岗/);
});

test("班底清单每轮带上能力标签（她不用去查 check_roster 也知道谁能落盘）", async () => {
  const fsx = await import("node:fs");
  const osx = await import("node:os");
  const pathx = await import("node:path");
  const { TeamStore } = await import("../dist/main/team-store.js");
  const { Kernel } = await import("../dist/main/kernel.js");

  const root = fsx.mkdtempSync(pathx.join(osx.tmpdir(), "lynn-caplabel-"));
  fsx.writeFileSync(
    pathx.join(root, "settings.json"),
    JSON.stringify({
      model: { provider: "t", baseUrl: "http://127.0.0.1:9/v1", model: "m", apiKey: { encrypted: false, data: "k" }, updatedAt: new Date().toISOString() },
    }),
    "utf-8",
  );
  const teams = new TeamStore(root);
  teams.createTeam("t1", "复盘队");
  const base = {
    role: "工程师", goal: "g", boundaries: [], model: "m",
    limits: { maxTurns: 8, budgetTokens: 100000, wallClockMin: 10 },
    outputContract: { deliverable: "d", evidence: [], acceptance: [] },
    escalateWhen: "卡住", body: "",
  };
  teams.writeMember("t1", { ...base, name: "王工", tools: ["read_file", "write_file", "run_command"] });
  teams.writeMember("t1", { ...base, name: "老陈", role: "只读调查", tools: ["read_file", "list_dir", "grep", "run_command"] });

  const kernel = new Kernel(root);
  try {
    await kernel.init();
    kernel.handle("config.prefs", { autoStart: false });
    teams.bindThread("t1", kernel.handle("session.snapshot").thread.id);
    const facts = kernel.turnFacts();
    assert.match(facts, /本群成员/, "要列班底：" + facts.slice(0, 200));
    assert.match(facts, /王工（工程师）｜默认能落盘/, "能写的成员要标默认能落盘：" + facts);
    assert.match(facts, /老陈（只读调查）｜只读岗/, "只读成员标岗位定位（不再是禁令）：" + facts);
  } finally {
    await kernel.dispose();
  }
});

test("标配：招募即发全套基础能力（读/写/改/跑/自验/办公）", () => {
  // 2026-11-28 用户口径：「招募时就应该给足权限和工具…基础能力是标配」
  for (const need of ["read_file", "write_file", "edit_file", "run_command", "verify", "office_write_docx", "office_read_doc"]) {
    assert.ok(BASELINE_MEMBER_TOOLS.includes(need), `标配应含 ${need}`);
  }
  // 对外部世界有副作用的三类不进标配
  for (const forbidden of ["browser_navigate", "gui_screenshot", "ssh_run", "app_api"]) {
    assert.ok(!BASELINE_MEMBER_TOOLS.includes(forbidden), `${forbidden} 不该进标配（要显式授予）`);
  }
});

test("合成：标配 + 岗位特长 + 追加 − 拿掉", () => {
  const tools = composeMemberTools({
    roleDefaults: ["browser_navigate", "browser_extract"],
    extra: ["gui_screenshot"],
    drop: ["run_command", "office_write_pptx"],
  });
  assert.ok(tools.includes("write_file"), "标配仍在：" + tools.join(","));
  assert.ok(tools.includes("browser_navigate"), "岗位特长带上：" + tools.join(","));
  assert.ok(tools.includes("gui_screenshot"), "显式追加带上：" + tools.join(","));
  assert.ok(!tools.includes("run_command"), "显式拿掉的要去掉：" + tools.join(","));
  assert.ok(!tools.includes("office_write_pptx"), "显式拿掉的要去掉：" + tools.join(","));
});

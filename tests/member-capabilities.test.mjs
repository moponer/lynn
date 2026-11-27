// 工具箱一次给齐（2026-11-27 用户：「工具给齐啊，成员不知道使用工具？？」）
//
// 之前的失败模式是"这件活需要的能力没在清单里"：
//   · 交代码要 verify → 没发 verify → 提交连拒 8 次
//   · 产 docx/xlsx/pptx → 没发 office_* → 成员说无法生成
//   · 改完 pptx 要自验 → 没有 office_read_doc → 它临时写 python 解包
// 现在从简报反推能力，一次补齐；只读岗仍然只读。
import { test } from "node:test";
import assert from "node:assert/strict";
import { requiredCapabilities, toolsForCapabilities, deriveMemberTools } from "../dist/main/member-capabilities.js";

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

test("只读岗位（没有写工具）：只补读，不给写/执行/办公写入", () => {
  const tools = deriveMemberTools({
    brief: "审计这份代码并产出 报告.docx",
    assigned: ["read_file", "list_dir"],
  });
  assert.ok(tools.includes("read_file"));
  for (const banned of ["write_file", "edit_file", "run_command", "office_write_docx", "office_write_table"]) {
    assert.ok(!tools.includes(banned), `只读岗不该拿到 ${banned}：${tools.join(",")}`);
  }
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

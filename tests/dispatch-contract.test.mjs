import { test } from "node:test";
import assert from "node:assert/strict";
import { requiresFileArtifact, checkDispatchContract, officeToolsFor } from "../dist/main/dispatch-contract.js";

/**
 * 派单契约校验（2026-11-26）：验收要求产出文件但成员无写工具 → 拒派。
 * 判据用真实事故原话钉住，避免退化成"靠关键词猜"。
 */

const RO_READONLY = ["read_file", "list_dir", "grep", "glob", "repo_map"];
const WITH_WRITE = [...RO_READONLY, "write_file"];

// 实机事故原话（task-mwxj89mo-5 的简报）
const briefNeedsFile =
  "【目标】审计本项目可用的 mihomo 内核与节点数据，产出内核侧可行方案底稿。\n" +
  "【完成标准】1. 报告写入本单 sandbox 卷宗，文件名为 kernel-audit.md；2. API 端点与字段清单完整。";

test("requiresFileArtifact：实机原话「写入本单 sandbox 卷宗」被认出（旧闸漏这条）", () => {
  assert.equal(requiresFileArtifact("报告写入本单 sandbox 卷宗"), true);
  assert.equal(requiresFileArtifact("文件名为 kernel-audit.md"), true);
  assert.equal(requiresFileArtifact("报告必须落盘"), true);
  assert.equal(requiresFileArtifact("产出 deliverables/report.md"), true);
  assert.equal(requiresFileArtifact("导出到工作区目录"), true);
});

test("requiresFileArtifact：描述要读的代码不算要求写文件（不误判）", () => {
  // 这是真实验收标准里的原话：说的是读代码取证，不是交付文件
  assert.equal(requiresFileArtifact("renderer 与 main.js 结构清单完整"), false);
  assert.equal(requiresFileArtifact("五项需求各自状态明确并有文件路径+行号佐证"), false);
  assert.equal(requiresFileArtifact("审计 F:\\proxy 当前桌面端实现现状，产出结构化现状底稿"), false);
  assert.equal(requiresFileArtifact(""), false);
  assert.equal(requiresFileArtifact(undefined), false);
});

test("checkDispatchContract：只读成员 + 验收要落盘 → 拒派，并给两条出路", () => {
  const v = checkDispatchContract({ brief: briefNeedsFile, tools: RO_READONLY });
  assert.equal(v.ok, false);
  assert.equal(v.code, "contract_needs_write_tool");
  assert.match(v.message, /拒派/);
  assert.match(v.message, /没有写工具/);
  assert.match(v.message, /implementer/, "要给「换人」的出路");
  assert.match(v.message, /结论写在回报正文/, "要给「改验收口径」的出路");
  assert.match(v.message, /kernel-audit\.md|报告写入/, "要摘原话指路");
});

test("checkDispatchContract：有写工具 → 放行", () => {
  assert.equal(checkDispatchContract({ brief: briefNeedsFile, tools: WITH_WRITE }).ok, true);
});

test("checkDispatchContract：验收标准（不是简报）要求落盘也要拦", () => {
  const v = checkDispatchContract({
    brief: "【目标】审计现状\n【完成标准】结论清楚",
    acceptance: ["报告保存到 deliverables/现状.md", "清单完整"],
    tools: RO_READONLY,
  });
  assert.equal(v.ok, false);
  assert.match(v.message, /deliverables/);
});

test("checkDispatchContract：只读审计单（不要求文件）→ 放行", () => {
  const v = checkDispatchContract({
    brief: "【目标】审计 F:\\proxy 现状\n【完成标准】五项需求状态明确，有路径与行号佐证",
    acceptance: ["renderer 与 main.js 结构清单完整", "可复用资产清单含路径"],
    tools: RO_READONLY,
  });
  assert.equal(v.ok, true, "勘察单不需要写工具，不该被拦");
});

test("checkDispatchContract：explore 模式不吃这条闸", () => {
  const v = checkDispatchContract({ brief: briefNeedsFile, tools: RO_READONLY, mode: "explore" });
  assert.equal(v.ok, true);
});

// ---------- 办公工具按需补齐（2026-11-27 真机） ----------

test("officeToolsFor：按扩展名算出该补哪几件办公工具", () => {
  // 2026-11-27：给 docx/pptx 时连"读"工具一起补齐——成员改完能自己看一眼，是第 0 道自验
  assert.deepEqual(officeToolsFor({ brief: "产出 周报.docx 和 台账.xlsx" }), [
    "office_write_docx",
    "office_write_table",
    "office_read_doc",
  ]);
  assert.deepEqual(officeToolsFor({ brief: "做一份 汇报.pptx" }), ["office_write_pptx", "office_read_doc"]);
  assert.deepEqual(officeToolsFor({ brief: "写一份 report.md" }), [], "markdown 不需要办公工具");
  // 验收标准里点名也算
  assert.deepEqual(officeToolsFor({ brief: "出个报告", acceptance: ["交付 out.docx"] }), [
    "office_write_docx",
    "office_read_doc",
  ]);
});

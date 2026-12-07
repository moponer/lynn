// 任务规模与证据策略（纯函数）：规模看**难度信号**不看简报字数（P2-C，2026-11-22）。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  estimateTaskScale,
  requiresEvidence,
  resolveEvidencePolicy,
  scaleLimits,
} from "../dist/main/task-scale.js";

const SMALL = "【目标】整理 9 月订单周报\n【完成标准】产出周报，数字与源表一致\n【材料与位置】工作区 orders.csv\n【限制】只做 9 月";

test("小任务：简报短、验收项少 → small + 30 轮 / 600K / 建议 1 人（2026-12-07 首次给足）", () => {
  assert.equal(estimateTaskScale(SMALL, ["数字一致", "结论可核对"]), "small");
  const l = scaleLimits("small");
  assert.equal(l.maxTurns, 30);
  assert.equal(l.budgetTokens, 600_000);
  assert.equal(l.suggestMembers, 1);
});

test("真难信号 → large：多产物 / 跨阶段 / 写长文（不再靠字数）", () => {
  assert.equal(estimateTaskScale("【目标】分阶段并行推进整条流水线", []), "large");
  assert.equal(estimateTaskScale("【目标】完成端到端仓库审计", []), "large");
  assert.equal(estimateTaskScale("【目标】实现登录模块，包含多个文件：路由/校验/存储", []), "large");
  assert.equal(estimateTaskScale("【目标】写一篇 3000 字的产品介绍稿", []), "large");
  assert.equal(scaleLimits("large").maxTurns, 120, "首次配额要给足，不是天花板");
});

test("核心回归（复盘 task-mwqheotm-5）：长简报 + 多条验收，但活是单点诊断 → small", () => {
  const longSinglePoint =
    "【目标】把'一发消息就报错'的根因定到一个可执行的下一步，用最小请求复现，抄出报错原文\n" +
    "【限制】" + "不许改配置；不许动注册表；不许卸载重装；".repeat(60);
  assert.ok(longSinglePoint.length >= 1200, "前提：简报确实很长");
  // 即便验收分成 5 条细步（同一目标），也是 small——单点活压过验收项数量
  assert.equal(
    estimateTaskScale(longSinglePoint, ["抄出原文", "找配置", "发最小请求", "三选一判定", "3 条下一步"]),
    "small",
  );
});

test("常规任务 → medium：有难度信号但不足 large，或验收项很散", () => {
  // 单个依赖信号 → medium
  assert.equal(estimateTaskScale("【目标】先抓取数据，再整理成表", ["表可用"]), "medium");
  // 无难度信号但验收项 ≥4（面散）→ medium
  assert.equal(estimateTaskScale("把材料整理成表", ["a", "b", "c", "d"]), "medium");
  assert.equal(scaleLimits("medium").maxTurns, 60);
  assert.equal(scaleLimits("medium").budgetTokens, 1_500_000);
});

test("体量信号压过「抄出/逐字」：12624 行 / 695.9KB 的全量抄录至少 medium", () => {
  const brief =
    "【目标】逐条抄出 proxy-groups 全量组名，不许省略。\n" +
    "【材料与位置】订阅本体 12624 行 / 695.9KB，read_file 单次上限 2000 行。\n" +
    "【完成标准】组名清单条数 = 你声明的组数。";
  assert.equal(estimateTaskScale(brief, ["组名全量", "条数对账"]), "medium");
  assert.equal(scaleLimits("medium").maxTurns, 60);
  // 真难度信号仍然优先判 large
  assert.equal(estimateTaskScale(brief + "\n【目标】多个文件并行、端到端完整实现", []), "large");
});

test("关键任务信号强制证据：审计/对账/安全/可复跑", () => {
  assert.equal(requiresEvidence("【目标】做一次权限审计", []), true);
  assert.equal(requiresEvidence("【目标】把两份账对账", []), true);
  assert.equal(requiresEvidence("【目标】安全基线核查", []), true);
  assert.equal(requiresEvidence("【目标】整理周报", ["结论可复跑"]), true);
  assert.equal(requiresEvidence(SMALL, ["数字一致", "可核对"]), false);
});

test("显式 evidencePolicy 优先于自动判定", () => {
  assert.equal(resolveEvidencePolicy(SMALL, [], "required"), "required");
  assert.equal(resolveEvidencePolicy("审计与合规检查", [], "optional"), "optional");
  assert.equal(resolveEvidencePolicy(SMALL, []), "optional");
});

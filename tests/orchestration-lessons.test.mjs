import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  deriveOrchestrationLessons,
  appendOrchestrationLessons,
  readOrchestrationLessons,
  lessonsForBrief,
} from "../dist/main/orchestration-lessons.js";

/**
 * L2 编排复盘（P3，2026-11-26）：代码汇总事实 → 规则候选 → 项目 JSONL → 派单注入。
 * 守三件事：只从事实产教训（成功不硬凑）；落盘去重且有上限；注入最多 3 条 ≤300 字。
 */

const facts = (over = {}) => ({
  taskId: "t-1",
  kind: "rework",
  status: "in_progress",
  rejectRounds: 1,
  reworkItems: [],
  evidence: { verified: 0, total: 0 },
  ...over,
});

test("规则：端点故障 / 崩溃 / 硬截止 / 同一卡点各给一条", () => {
  const err = deriveOrchestrationLessons(facts({ kind: "blocked", status: "blocked", blockedReason: "model_error" }));
  assert.equal(err.length, 1);
  assert.match(err[0].lesson, /端点/);

  const crash = deriveOrchestrationLessons(facts({ kind: "blocked", status: "blocked", blockedReason: "crash" }));
  assert.match(crash[0].lesson, /journal/);

  const timeout = deriveOrchestrationLessons(facts({ kind: "blocked", status: "blocked", blockedReason: "timeout" }));
  assert.match(timeout[0].lesson, /分片|落盘/);

  const same = deriveOrchestrationLessons(facts({ kind: "blocked", status: "blocked", blockedReason: "same_blocker" }));
  assert.match(same[0].lesson, /停止返工/);
});

test("规则：打回 2 轮 / 证据类未过项 / 打回没填未过项；干净成功不产出", () => {
  const two = deriveOrchestrationLessons(facts({ rejectRounds: 2, reworkItems: ["数字对不上"] }));
  assert.ok(two.some((l) => /打回 2 轮/.test(l.lesson)));

  const evidence = deriveOrchestrationLessons(facts({ reworkItems: ["证据：缺少日期列来源"] }));
  assert.ok(evidence.some((l) => /证据类打回/.test(l.lesson)));

  const empty = deriveOrchestrationLessons(facts({ reworkItems: [] }));
  assert.ok(empty.some((l) => /failedChecks/.test(l.lesson)));

  const clean = deriveOrchestrationLessons(
    facts({ kind: "accept", status: "done", rejectRounds: 0, evidence: { verified: 2, total: 2 }, reportState: "done" }),
  );
  assert.deepEqual(clean, [], "干净成功不硬凑教训");
});

test("落盘：去重、上限 100、读取最新", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-lessons-"));
  const projectId = "pj-test";
  const base = { taskId: "t-1", kind: "rework", when: "打回", lesson: "只重做未过项", evidence: "t-1" };
  assert.equal(appendOrchestrationLessons(root, projectId, [base]), 1);
  assert.equal(appendOrchestrationLessons(root, projectId, [base]), 0, "同 kind+lesson 去重");
  for (let i = 0; i < 105; i += 1) {
    appendOrchestrationLessons(root, projectId, [
      { ...base, lesson: `第 ${i} 条不同教训，用来压上限` },
    ]);
  }
  const rows = readOrchestrationLessons(root, projectId);
  assert.equal(rows.length, 100, "上限 100");
  assert.match(rows.at(-1).lesson, /第 104 条/);
});

test("lessonsForBrief：最多 3 条、≤300 字", () => {
  const lessons = Array.from({ length: 5 }, (_, i) => ({
    id: `l-${i}`,
    taskId: "t-1",
    kind: "rework",
    when: "打回",
    lesson: `教训 ${i}：${"长".repeat(120)}`,
    evidence: "t-1",
    at: "2026-11-26T00:00:00.000Z",
  }));
  const text = lessonsForBrief(lessons);
  assert.ok(text.length <= 300, `注入超预算：${text.length}`);
  assert.equal(text.split("\n").length, 4, "标题 + 3 条");
  assert.equal(lessonsForBrief([]), "");
});

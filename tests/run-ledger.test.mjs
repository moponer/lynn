import { test } from "node:test";
import assert from "node:assert/strict";
import {
  appendLedgerDecision,
  buildLedgerView,
  emptyLedger,
  ledgerTasksJson,
  readLedgerState,
  renderLedgerBrief,
} from "../dist/main/run-ledger.js";

/**
 * 运行台账（P0，2026-11-25）：纯函数部分的验收。
 *
 * 这组测试守三件事：
 *  1. 只聚合本群、只给活单（没有活单时给最近归档，别让"刚做完什么"消失）；
 *  2. 简报有预算（≤1200 字符），空台账返回空串（不注入、不白付 token）；
 *  3. 决策去重且有上限（台账不是流水账）。
 */

const task = (over = {}) => ({
  id: "t-1",
  title: "核对表 A",
  teamId: "team-1",
  status: "in_progress",
  version: 1,
  parentId: null,
  evidence: [],
  rejectRounds: 0,
  rejectLimit: 3,
  approvals: [],
  createdAt: "2026-11-25T00:00:00.000Z",
  updatedAt: "2026-11-25T01:00:00.000Z",
  threadId: "th-1",
  member: "阿岚",
  acceptance: ["三表勾稽一致"],
  run: { phase: "running", attempt: 2, updatedAt: "2026-11-25T01:00:00.000Z" },
  ...over,
});

test("台账只收本群活单，卡住排在最前，带进度/阶段/最新回报", () => {
  const view = buildLedgerView({
    threadId: "th-1",
    objective: "给 C 盘材料出对账表",
    tasks: [
      task({ id: "t-run", status: "in_progress" }),
      task({
        id: "t-blocked",
        status: "blocked",
        blockedReason: "member_stuck",
        run: { phase: "blocked", attempt: 1, lastReport: "缺 2024 年数据" },
      }),
      task({ id: "t-other", threadId: "th-2", status: "in_progress" }),
      task({ id: "t-done", status: "done" }),
    ],
    progressOf: (m) => (m === "阿岚" ? 42 : undefined),
    stageOf: (id) => (id === "t-run" ? "抽取 2/3" : undefined),
  });

  assert.equal(view.tasks.length, 2, "只收本群活单");
  assert.equal(view.tasks[0].id, "t-blocked", "卡住排最前");
  assert.equal(view.tasks[1].progress, 42);
  assert.equal(view.tasks[1].stage, "抽取 2/3");
  assert.match(view.nextAction, /t-blocked/);
  assert.match(view.nextAction, /缺料|受阻/);
});

test("没有活单时给最近 3 张已归档单，且说明无在办", () => {
  const view = buildLedgerView({
    threadId: "th-1",
    tasks: [
      task({ id: "d1", status: "done", updatedAt: "2026-11-25T01:00:00.000Z" }),
      task({ id: "d2", status: "done", updatedAt: "2026-11-25T02:00:00.000Z" }),
      task({ id: "d3", status: "done", updatedAt: "2026-11-24T02:00:00.000Z" }),
      task({ id: "c1", status: "canceled" }),
    ],
  });
  assert.deepEqual(view.tasks.map((t) => t.id), ["d2", "d1", "d3"]);
  const text = renderLedgerBrief(view);
  assert.match(text, /【在办 3】/);
});

test("简报有预算；空台账返回空串（不注入）", () => {
  const empty = buildLedgerView({ threadId: "th-1", tasks: [] });
  assert.equal(renderLedgerBrief(empty), "", "空群不注入");

  const many = buildLedgerView({
    threadId: "th-1",
    objective: "很长的目标".repeat(60),
    tasks: Array.from({ length: 12 }, (_, i) =>
      task({ id: `t-${i}`, title: `任务 ${i} `.repeat(10), status: "in_progress" }),
    ),
  });
  const text = renderLedgerBrief(many);
  assert.ok(text.length <= 1_200, `简报超预算：${text.length}`);
  assert.match(text, /read_ledger/);

  const full = renderLedgerBrief(many, { full: true });
  assert.ok(full.length <= 4_000);
  assert.ok(full.length > text.length, "完整版更长");
});

test("完整版带验收点与最近决策", () => {
  const view = buildLedgerView({
    threadId: "th-1",
    tasks: [task({ acceptance: ["三表勾稽一致", "金额保留两位"] })],
    decisions: [
      { at: "2026-11-25T00:00:00.000Z", question: "要不要按文件名猜表头", decision: "不猜，先读表头", by: "user" },
    ],
  });
  const full = renderLedgerBrief(view, { full: true });
  assert.match(full, /验收：三表勾稽一致/);
  assert.match(full, /不猜，先读表头/);
});

test("list_tasks 的 JSON 可机读，且不泄漏验收全文", () => {
  const view = buildLedgerView({
    threadId: "th-1",
    tasks: [task({ acceptance: ["甲", "乙"], reworkFocus: { items: ["未过 A"], round: 1 } })],
  });
  const parsed = JSON.parse(ledgerTasksJson(view));
  assert.equal(parsed.tasks[0].id, "t-1");
  assert.deepEqual(parsed.tasks[0].notDone, ["未过 A"]);
  assert.equal(parsed.tasks[0].acceptance, undefined);
});

test("结构化回报：没有 reworkFocus 时用成员 notDone，nextSteps 进 JSON", () => {
  const view = buildLedgerView({
    threadId: "th-1",
    tasks: [
      task({
        run: {
          phase: "reported",
          attempt: 1,
          updatedAt: "2026-11-26T00:00:00.000Z",
          structured: {
            files: ["a.md"],
            actions: ["核对了表 A"],
            notDone: ["表 B 缺日期列"],
            nextSteps: ["补 2024 年数据"],
          },
        },
      }),
    ],
  });
  assert.deepEqual(view.tasks[0].notDone, ["表 B 缺日期列"]);
  assert.deepEqual(view.tasks[0].nextSteps, ["补 2024 年数据"]);

  const parsed = JSON.parse(ledgerTasksJson(view));
  assert.deepEqual(parsed.tasks[0].nextSteps, ["补 2024 年数据"]);
  assert.match(renderLedgerBrief(view, { full: true }), /下一步：补 2024 年数据/);
});

test("决策追加去重、超上限丢最旧、坏文件当空台账", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-ledger-"));
  const file = path.join(dir, "ledger.json");
  try {
    let state = emptyLedger("th-1");
    state = appendLedgerDecision(state, { question: "q", decision: "d", by: "lynn" });
    state = appendLedgerDecision(state, { question: "q", decision: "d", by: "lynn" });
    assert.equal(state.decisions.length, 1, "同文同问去重");

    for (let i = 0; i < 60; i += 1) {
      state = appendLedgerDecision(state, { question: `q${i}`, decision: `d${i}`, by: "lynn" });
    }
    assert.equal(state.decisions.length, 50, "上限 50");
    assert.equal(state.decisions[49].decision, "d59", "保留最新");

    fs.writeFileSync(file, "{bad json", "utf-8");
    assert.equal(readLedgerState(file, "th-1").decisions.length, 0, "坏文件不炸");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

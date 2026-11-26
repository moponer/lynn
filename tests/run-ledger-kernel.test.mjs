import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";

/**
 * 运行台账 & 内核接线（P0，2026-11-25）：
 *  - 台账只进当轮消息尾部，system prompt 一个字节都不变（缓存分层不被破坏）；
 *  - 压缩后第一轮带「重锚」，只生效一次；
 *  - list_tasks / read_ledger 能直接回答"现在有哪些单、下一步做什么"。
 */

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-ledger-k-"));

function seedModel(root) {
  fs.writeFileSync(
    path.join(root, "settings.json"),
    JSON.stringify({
      model: {
        provider: "test",
        baseUrl: "http://127.0.0.1:9/v1",
        model: "test-model",
        apiKey: { encrypted: false, data: "test-key" },
        updatedAt: new Date().toISOString(),
      },
    }),
    "utf-8",
  );
}

test("台账进当轮尾部、system prompt 不变；压缩后重锚只一次；两个新工具可查", async () => {
  const root = tmp();
  seedModel(root);
  const kernel = new Kernel(root);
  await kernel.init();
  try {
    const threadId = kernel.ensureThreadId();
    const before = kernel.systemPrompt();
    const tasks = kernel.taskStore;
    tasks.create({
      id: "t-ledger-1",
      title: "核对表 A",
      teamId: "team-ledger",
      threadId,
      acceptance: ["三表勾稽一致"],
    });
    tasks.transition("t-ledger-1", "todo", { threadId });
    tasks.transition("t-ledger-1", "in_progress", { member: "阿岚", threadId });
    tasks.setRunState("t-ledger-1", {
      phase: "running",
      attempt: 2,
      reportState: "plain",
      lastReport: "已抽完表 A，表 B 还差日期列",
      updatedAt: new Date().toISOString(),
    });

    kernel.noteLedgerObjective("【目标】给 C 盘三份材料出对账表\n【完成标准】三表勾稽一致");

    const msg = kernel.withTurnFacts("继续");
    assert.match(msg, /【运行台账 · 目标】给 C 盘三份材料出对账表/);
    assert.match(msg, /t-ledger-1/);
    assert.match(msg, /阿岚/);
    assert.match(msg, /【下一步】/);
    assert.equal(kernel.systemPrompt(), before, "system prompt 不得因为台账而变化");

    // 压缩后：第一轮完整重锚，第二轮恢复紧凑
    kernel.ledgerNeedsReanchor = true;
    const reanchored = kernel.withTurnFacts("压缩后继续");
    assert.match(reanchored, /【压缩后重锚】/);
    const normal = kernel.withTurnFacts("再继续");
    assert.ok(!normal.includes("【压缩后重锚】"), "重锚只生效一次");

    // P0 度量：check_progress 与重锚生效要留下 metric 事件（metrics-report 据此汇总）
    kernel.runTool("check_progress", { taskId: "t-ledger-1" });
    const logText = fs.readFileSync(path.join(root, "logs", "agent.log"), "utf-8");
    assert.match(logText, /metric_check_progress/, "check_progress 应埋点");
    assert.match(logText, /metric_reanchor_applied/, "重锚生效应埋点");

    const list = JSON.parse(kernel.runTool("list_tasks", {}));
    assert.equal(list.tasks[0].id, "t-ledger-1");
    assert.ok(list.nextAction);

    const full = kernel.runTool("read_ledger", {});
    assert.match(full, /验收点|验收：/);
    assert.match(full, /给 C 盘三份材料出对账表/);

    // P3 UI：同一份台账进会话快照（界面「台账」视图直接消费，不再自己拼）
    const snap = kernel.handle("session.snapshot");
    assert.equal(snap.ledger.objective, "给 C 盘三份材料出对账表");
    assert.equal(snap.ledger.tasks[0].id, "t-ledger-1");
    assert.ok(snap.ledger.nextAction);
    assert.equal(snap.ledger.reanchorPending, false);

    // 决策落盘：同一决策不重复
    kernel.noteLedgerDecision({ question: "验收 t-ledger-1", decision: "打回：日期列缺失", by: "lynn" });
    kernel.noteLedgerDecision({ question: "验收 t-ledger-1", decision: "打回：日期列缺失", by: "lynn" });
    assert.equal(kernel.currentLedger().decisions.length, 1);
    assert.match(kernel.runTool("read_ledger", {}), /打回：日期列缺失/);
  } finally {
    await kernel.dispose();
  }
});

test("空群不注入台账（不白付 token）", async () => {
  const root = tmp();
  seedModel(root);
  const kernel = new Kernel(root);
  await kernel.init();
  try {
    kernel.ensureThreadId();
    const msg = kernel.withTurnFacts("你好");
    assert.ok(!msg.includes("【运行台账"), "没有在办单/目标时不注入");
  } finally {
    await kernel.dispose();
  }
});

test("台账按回合线程隔离：A 群回合的决策不落到当前群 B", async () => {
  const root = tmp();
  seedModel(root);
  const kernel = new Kernel(root);
  await kernel.init();
  try {
    const a = kernel.ensureThreadId();
    const b = kernel.threads.create("B 群").id;
    // 模拟并行回合：当前群已切到 B，A 群的工具回调在自己的 ALS 上下文里记账。
    kernel.currentThreadId = b;
    kernel.turnAls.run({ sessionId: a }, () => {
      kernel.noteLedgerDecision({ question: "q-a", decision: "d-a", by: "lynn" });
    });
    assert.match(JSON.stringify(kernel.currentLedger(a)), /d-a/, "A 群应记下决策");
    assert.doesNotMatch(JSON.stringify(kernel.currentLedger(b)), /d-a/, "B 群不得串入 A 的决策");
    assert.match(fs.readFileSync(kernel.threads.ledgerFile(a), "utf-8"), /d-a/, "落盘也必须是 A 群");
  } finally {
    await kernel.dispose();
  }
});

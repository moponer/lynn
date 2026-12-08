import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decideIntent,
  verdictMessage,
  countBriefDeliverables,
  countBriefDeps,
  REWORK_COOLDOWN_MS,
  SPLIT_THRESHOLD,
} from "../dist/main/orchestrator-policy.js";

/**
 * 编排意图闸（Stage 1，2026-11-26）：纯函数规则矩阵。
 * 每条规则的 allow / deny / transform 都要钉住——这是"模型漂移再也产生不了动作"的地基。
 */

const NOW = Date.parse("2026-11-26T12:00:00Z");

const live = (over = {}) => ({
  taskId: "t-1",
  title: "桌面端自包含启动",
  member: "前端分析员",
  status: "in_review",
  runPhase: "reported",
  attempt: 1,
  updatedAt: new Date(NOW - 30 * 60_000).toISOString(), // 30 分钟前，冷却已过
  memberRunning: false,
  ...over,
});

const state = (over = {}) => ({ liveTasks: [], now: NOW, ...over });

// ---------- R1 打回前置 ----------

test("R1 打回：成员还在跑 → 拒绝并给替代", () => {
  const v = decideIntent(
    { kind: "reject", taskId: "t-1" },
    state({ liveTasks: [live({ memberRunning: true })] }),
  );
  assert.equal(v.action, "deny");
  assert.equal(v.code, "reject_member_running");
  assert.ok(v.alternatives.length > 0);
});

test("R1 打回：run 未到已交回报阶段 → 拒绝", () => {
  const v = decideIntent(
    { kind: "reject", taskId: "t-1" },
    state({ liveTasks: [live({ runPhase: "running" })] }),
  );
  assert.equal(v.action, "deny");
  assert.equal(v.code, "reject_not_reported");
});

test("R1 打回：状态不是 in_review → 拒绝；全部满足 → 放行", () => {
  const wrong = decideIntent(
    { kind: "reject", taskId: "t-1" },
    state({ liveTasks: [live({ status: "in_progress" })] }),
  );
  assert.equal(wrong.code, "reject_wrong_status");

  const ok = decideIntent({ kind: "reject", taskId: "t-1" }, state({ liveTasks: [live()] }));
  assert.equal(ok.action, "allow");
});

test("R1 打回：目标不存在 → 拒绝", () => {
  const v = decideIntent({ kind: "reject", taskId: "ghost" }, state({ liveTasks: [live()] }));
  assert.equal(v.code, "reject_no_target");
});

// ---------- R2 rework 必须带变更 + 冷却 ----------

test("R2 重派：不带 changes → 拒绝（盲重试）", () => {
  const v = decideIntent({ kind: "rework", taskId: "t-1" }, state({ liveTasks: [live()] }));
  assert.equal(v.action, "deny");
  assert.equal(v.code, "rework_no_changes");
});

test("R2 重派：成员还在跑 → 拒绝（应 nudge 而非重派）", () => {
  const v = decideIntent(
    { kind: "rework", taskId: "t-1", changes: ["换更强模型"] },
    state({ liveTasks: [live({ memberRunning: true })] }),
  );
  assert.equal(v.code, "rework_member_running");
});

test("R2 重派：冷却窗口内 → 拒绝；冷却已过 + 有变更 → 放行", () => {
  const fresh = live({ updatedAt: new Date(NOW - 60_000).toISOString() });
  const denied = decideIntent(
    { kind: "rework", taskId: "t-1", changes: ["补材料"] },
    state({ liveTasks: [fresh] }),
  );
  assert.equal(denied.code, "rework_cooldown");
  assert.match(denied.reason, /冷却/);

  const ok = decideIntent(
    { kind: "rework", taskId: "t-1", changes: ["补材料"] },
    state({ liveTasks: [live({ updatedAt: new Date(NOW - REWORK_COOLDOWN_MS - 1000).toISOString() })] }),
  );
  assert.equal(ok.action, "allow");
});

test("R2 兼容历史写法：dispatch 带 taskId 视为重派", () => {
  const v = decideIntent({ kind: "dispatch", taskId: "t-1" }, state({ liveTasks: [live()] }));
  assert.equal(v.code, "rework_no_changes");
});

// ---------- R3 Goal 唯一 + 拆单 ----------

test("R3 新单：同一件事（标题相近）→ transform 成原单重派（不再开新单）", () => {
  const v = decideIntent(
    { kind: "dispatch", member: "另一个人", title: "桌面端自包含启动（重做版）" },
    state({ liveTasks: [live()] }),
  );
  assert.equal(v.action, "transform");
  assert.equal(v.code, "dispatch_goal_busy");
  assert.equal(v.to.kind, "rework");
  assert.equal(v.to.taskId, "t-1");
});

/**
 * 2026-11-26 修正（影子模式抓到的误伤）：原来"本群有活单就拦"会把风铃
 * 合理并行派的单也判成重复。实机那次：一张查桌面端现状、一张查 mihomo 内核。
 */
test("R3 新单：不同的事 → 放行并行（影子模式抓到的误伤，已修）", () => {
  const v = decideIntent(
    { kind: "dispatch", member: "内核审计员", title: "mihomo 内核能力与节点接口审计" },
    state({ liveTasks: [live()] }),
  );
  assert.equal(v.action, "allow", "两件不同的事应该能并行派");
});

test("R3 新单：没给标题 → 无法判相似度，放行（不猜着拦）", () => {
  const v = decideIntent({ kind: "dispatch", member: "另一个人" }, state({ liveTasks: [live()] }));
  assert.equal(v.action, "allow");
});

test("R3 拆单阈值：验收点/产物/依赖任一超标 → 拒绝并要求拆", () => {
  const big = decideIntent(
    {
      kind: "dispatch",
      scale: { acceptance: SPLIT_THRESHOLD.acceptance + 1, deliverables: 1, deps: 0 },
    },
    state(),
  );
  assert.equal(big.action, "deny");
  assert.equal(big.code, "dispatch_too_big");
  assert.ok(big.alternatives.some((a) => /拆/.test(a)));

  const ok = decideIntent(
    { kind: "dispatch", scale: { acceptance: 3, deliverables: 1, deps: 0 } },
    state(),
  );
  assert.equal(ok.action, "allow", "小活在空群应放行");
});

// ---------- 其余意图 ----------

test("wait/ask_user/close/accept 不被这几条规则拦", () => {
  for (const kind of ["wait", "ask_user", "close", "accept"]) {
    assert.equal(decideIntent({ kind, taskId: "t-1" }, state({ liveTasks: [live()] })).action, "allow");
  }
});

test("verdictMessage：allow 无回话；deny 带 code 与替代", () => {
  assert.equal(verdictMessage({ action: "allow", code: "ok" }), null);
  const msg = verdictMessage({
    action: "deny",
    code: "rework_no_changes",
    reason: "必须说明改了什么",
    alternatives: ["补 changes"],
  });
  assert.match(msg, /编排闸 rework_no_changes/);
  assert.match(msg, /必选|可选：补 changes/);
});


// ---------- 产物数按文件名额（2026-11-27 真机） ----------

test("countBriefDeliverables：按简报点名的文件数算，不靠动词", () => {
  const brief = [
    "1）新建 Word → 周报-新版.docx",
    "2）编辑旧文档 → 周报-旧版.docx",
    "3）新建 Excel → 台账-新版.xlsx",
    "4）编辑旧表格 → 台账-旧版.xlsx",
    "5）做一份 PPT → 周报.pptx",
  ].join("\n");
  assert.equal(countBriefDeliverables(brief), 5, "五种文件 = 5 个产物，应触发拆单阈值 4");
  assert.equal(countBriefDeliverables("随便说两句，没有文件"), 0);
  assert.equal(countBriefDeliverables("同一份 a.docx 提到两次"), 1, "去重");
});

test("countBriefDeliverables：只读任务的输入文件不算产物（2026-12-08 实机误判）", () => {
  // 实测：这条只读分析单原来被数成 4 个产物，差一个就撞阈值 4，好单被拆
  assert.equal(
    countBriefDeliverables(
      "对比 package.json、tsconfig.json、tsconfig.main.json、.oxlintrc.json、vite.config.ts 这五个文件的配置差异，给我结论",
    ),
    0,
    "『对比』后面的文件是输入，不是要交出去的产物",
  );
  assert.equal(
    countBriefDeliverables(
      "审计 src/main/kernel.ts、src/main/task-store.ts、src/main/run-state.ts、src/main/advisor.ts 的错误处理",
    ),
    0,
    "ts 不在产物扩展名里，本来就是 0；这里确认不会被别的规则带出来",
  );
});

test("countBriefDeliverables：输入与产物混在一单里，只数产物", () => {
  assert.equal(
    countBriefDeliverables(
      "读 package.json、tsconfig.json、tsconfig.main.json、vite.config.ts，然后产出 报告.md",
    ),
    1,
    "四个输入 + 一个产物 → 只算 1 个产物，不该触发拆单",
  );
  // 分句/分步骤（→、；、换行）之后动词重新生效
  assert.equal(
    countBriefDeliverables("对比 a.json、b.json；新建 结论.md、附录.md"),
    2,
    "前半句是输入，后半句是产物",
  );
});

test("countBriefDeps：多步串行要数得出来（旧正则最多只数 1）", () => {
  // 旧实现 String.match(/先[^。]{0,14}再/g) 会把整段吃成一个匹配，4 步也返回 1，
  // 而阈值是 deps > 2 —— 这个信号等于从来没触发过。
  assert.ok(countBriefDeps("先 A 再 B 再 C 再 D") > 2, "四步串行应该 > 2");
  assert.ok(countBriefDeps("先读 a.json，再读 b.json，再写 c.md，再跑 d") > 2, "四个动作 > 2");
  assert.ok(countBriefDeps("先审计内核，再写报告，最后归档") > 1, "三步至少 2");
  // 单步/无依赖不能虚高
  assert.equal(countBriefDeps("建一个 hello.txt"), 0);
  assert.equal(countBriefDeps("先读 config.json 再改 settings.json"), 1, "两步 = 1 段衔接");
});


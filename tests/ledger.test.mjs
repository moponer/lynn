// 进度账本（ledger.ts）单测：纯函数，脱离内核跑（node:test）。
//
// 核心要验证的口径（用户定调）：
//   - 轮次用尽 = to_lynn，绝不直接问用户；
//   - 牌打光才 to_user(exhausted_true_infeasible)；
//   - 外部条件（缺授权等）也先让风铃试绕过，绕不过才 to_user；
//   - 有交付 = satisfied。

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  evaluate,
  pickMove,
  recomputeHasUntriedMove,
  MOVE_CAPS,
  isExternalCause,
  objectiveDrift,
} from "../dist/main/ledger.js";

/** @returns {import("../dist/main/ledger.js").ExhaustionLedger} */
function emptyExhaustion(over = {}) {
  return { used: {}, totalAttempts: 0, hasUntriedMove: true, ...over };
}

/** @returns {import("../dist/main/ledger.js").LedgerInput} */
function input(over) {
  return {
    result: {
      status: "reported",
      producedFiles: [],
      deliverables: [],
      ...over.result,
    },
    rec: {
      mode: over.mode ?? "execute",
      exhaustion: over.exhaustion ?? emptyExhaustion(),
      poolHasAlternative: over.poolHasAlternative ?? false,
    },
    isAcceptor: over.isAcceptor ?? false,
    ...(over.objective ? { objective: over.objective } : {}),
  };
}

// ---------- 方向核对（2026-12-13） ----------

test("objectiveDrift：交付物文件名对不上当前步骤 output → 判偏离", () => {
  const inp = input({
    result: { status: "reported", deliverables: ["无关的东西.txt"] },
    objective: { objective: "打安装包", currentStepId: "S2", stepOutput: "dist/installer.exe app.asar" },
  });
  assert.equal(objectiveDrift(inp).drift, true);
});

test("objectiveDrift：交付物命中 output 关键词 → 不偏离", () => {
  const inp = input({
    result: { status: "reported", deliverables: ["dist/installer.exe"] },
    objective: { objective: "打安装包", currentStepId: "S2", stepOutput: "dist/installer.exe app.asar" },
  });
  assert.equal(objectiveDrift(inp).drift, false);
});

test("objectiveDrift：通用产出词（报告/审计/清单…）→ 证据不足不判（防误判）", () => {
  const inp = input({
    result: { status: "reported", deliverables: ["项目审计复现报告.md"] },
    objective: { objective: "打包", currentStepId: "S1", stepOutput: "构建事实清单 技术栈 打包工具版本" },
  });
  assert.equal(objectiveDrift(inp).drift, false);
});

test("objectiveDrift：无计划/关键词太少 → 不判（保守）", () => {
  assert.equal(objectiveDrift(input({ result: { status: "reported", deliverables: ["x"] } })).drift, false);
  const few = input({
    result: { status: "reported", deliverables: ["x"] },
    objective: { objective: "o", currentStepId: "S1", stepOutput: "a" },
  });
  assert.equal(objectiveDrift(few).drift, false);
});

test("evaluate：有交付但明显偏离 → to_lynn（不直接 satisfied）", () => {
  const v = evaluate(
    input({
      result: { status: "reported", deliverables: ["无关文件.txt"] },
      objective: { objective: "打安装包", currentStepId: "S2", stepOutput: "installer.exe app.asar dist" },
    }),
  );
  assert.equal(v.action, "to_lynn");
});

test("reported + 有交付物 → satisfied", () => {
  const v = evaluate(input({ result: { status: "reported", deliverables: ["a.docx"] } }));
  assert.equal(v.action, "satisfied");
});

test("explore + 有结论（notDone 空）→ satisfied", () => {
  const v = evaluate(
    input({
      mode: "explore",
      result: { status: "reported", structured: { files: [], actions: [], notDone: [], nextSteps: [] } },
    }),
  );
  assert.equal(v.action, "satisfied");
});

// ---------- turn_limit：核心，绝不直接问用户 ----------

test("turn_limit + 有牌 → to_lynn，且不是 to_user", () => {
  const v = evaluate(input({ result: { status: "turn_limit" } }));
  assert.equal(v.action, "to_lynn");
  assert.ok(v.move);
  assert.notEqual(v.action, "to_user");
});

test("turn_limit 优先出 research 牌（无产物=方法性卡住）", () => {
  const v = evaluate(input({ result: { status: "turn_limit", producedFiles: [] } }));
  assert.equal(v.action, "to_lynn");
  assert.equal(v.move, "research");
});

test("turn_limit + 已有产物 → 不查，走加预算/续跑（非 research）", () => {
  const v = evaluate(input({ result: { status: "turn_limit", producedFiles: ["out.txt"] } }));
  assert.equal(v.action, "to_lynn");
  assert.notEqual(v.move, "research");
});

test("turn_limit 牌全用尽 → to_user(exhausted_true_infeasible)", () => {
  const used = {};
  for (const [m, cap] of Object.entries(MOVE_CAPS)) used[m] = cap;
  const v = evaluate(
    input({ result: { status: "turn_limit" }, exhaustion: emptyExhaustion({ used, hasUntriedMove: false }) }),
  );
  assert.equal(v.action, "to_user");
  assert.equal(v.escalationCause, "exhausted_true_infeasible");
});

// ---------- 外部条件：先让风铃绕，绕不过才问用户 ----------

test("reported 缺授权 + 还有牌 → to_lynn（风铃先试绕过）", () => {
  const v = evaluate(input({ result: { status: "reported", error: "需要授权: C:/secret" } }));
  assert.equal(v.action, "to_lynn");
});

test("reported 缺授权 + 牌全用尽 → to_user(need_authorization)", () => {
  const used = {};
  for (const [m, cap] of Object.entries(MOVE_CAPS)) used[m] = cap;
  const v = evaluate(
    input({
      result: { status: "reported", error: "需要授权: C:/secret" },
      exhaustion: emptyExhaustion({ used, hasUntriedMove: false }),
    }),
  );
  assert.equal(v.action, "to_user");
  assert.equal(v.escalationCause, "need_authorization");
});

// ---------- 崩溃不是失败 ----------

test("crashed → to_lynn（续跑，不问用户）", () => {
  const v = evaluate(input({ result: { status: "error", crashed: true } }));
  assert.equal(v.action, "to_lynn");
});

test("error 端点故障 → to_lynn，不 to_user", () => {
  const v = evaluate(input({ result: { status: "error", error: "HTTP 429 rate limit" } }));
  assert.equal(v.action, "to_lynn");
});

// ---------- timeout ----------

test("timeout → to_lynn", () => {
  const v = evaluate(input({ result: { status: "timeout" } }));
  assert.equal(v.action, "to_lynn");
});

// ---------- 用户中止 ----------

test("aborted → satisfied（合法停止，不追问）", () => {
  const v = evaluate(input({ result: { status: "aborted" } }));
  assert.equal(v.action, "satisfied");
});

// ---------- pickMove / caps ----------

test("pickMove 按优先级：research 先于 raise_budget", () => {
  const inp = input({ result: { status: "turn_limit" } });
  assert.equal(pickMove(inp), "research");
});

test("pickMove 用尽 research 后转下一张", () => {
  const inp = input({
    result: { status: "turn_limit" },
    exhaustion: emptyExhaustion({ used: { research: MOVE_CAPS.research } }),
  });
  const move = pickMove(inp);
  assert.notEqual(move, "research");
  assert.ok(move);
});

test("allowResearch=false 时跳过 research", () => {
  const inp = input({ result: { status: "turn_limit", producedFiles: ["x"] } });
  assert.notEqual(pickMove(inp, { allowResearch: false }), "research");
});

test("raise_budget 与 continue 共用计数：continue 用尽后 raise_budget 也跳过", () => {
  const inp = input({
    result: { status: "turn_limit", producedFiles: ["x"] },
    exhaustion: emptyExhaustion({ used: { continue: MOVE_CAPS.continue } }),
  });
  // research 因有产物被跳过；raise_budget 复用 continue 计数已满，也不该选它
  const move = pickMove(inp, { allowResearch: false });
  assert.notEqual(move, "continue");
  assert.notEqual(move, "raise_budget");
});

test("research 独立计数：用满 research 后转下一张", () => {
  const inp = input({
    result: { status: "turn_limit" },
    exhaustion: emptyExhaustion({ used: { research: MOVE_CAPS.research } }),
  });
  assert.notEqual(pickMove(inp), "research");
});

test("recomputeHasUntriedMove：全用尽= false，否则 true", () => {
  const open = input({ result: { status: "turn_limit" } });
  assert.equal(recomputeHasUntriedMove(open), true);
  const used = {};
  for (const [m, cap] of Object.entries(MOVE_CAPS)) used[m] = cap;
  const closed = input({ result: { status: "turn_limit" }, exhaustion: emptyExhaustion({ used }) });
  assert.equal(recomputeHasUntriedMove(closed), false);
});

// ---------- 事由归类 ----------

test("isExternalCause：need_authorization 是外部条件，exhausted 不是", () => {
  assert.equal(isExternalCause("need_authorization"), true);
  assert.equal(isExternalCause("exhausted_true_infeasible"), false);
});

// ---------- 验收员不接管验收 ----------

test("验收员跑完 → to_lynn（进复核），不当执行成员续跑", () => {
  const v = evaluate(input({ isAcceptor: true, result: { status: "reported", deliverables: ["x"] } }));
  assert.equal(v.action, "to_lynn");
});

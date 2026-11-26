import { test } from "node:test";
import assert from "node:assert/strict";
import { ToolLoopGuard, normalizeToolArgs } from "../dist/main/tool-loop-guard.js";

/**
 * 工具循环闸（P2，2026-11-26）：同工具+同参+同结果连续 3 次提示、第 5 次中止。
 * 参数相同但结果变了（文件被改过）不算循环；参数变了也不算。
 */

test("normalizeToolArgs：键序稳定；command 折叠空白；字符串 trim", () => {
  assert.equal(
    normalizeToolArgs({ a: 1, b: " x " }),
    normalizeToolArgs({ b: "x", a: 1 }),
    "对象键序不同应归一化一致",
  );
  assert.equal(
    normalizeToolArgs({ command: "  a   b \n c " }),
    normalizeToolArgs({ command: "a b c" }),
    "同一条命令换行/多空格不算新做法",
  );
  assert.equal(normalizeToolArgs({ path: " a.txt " }), normalizeToolArgs({ path: "a.txt" }));
});

test("同工具同参同结果：第 3 次 warn，第 5 次执行前 abort", () => {
  const g = new ToolLoopGuard();
  const key = normalizeToolArgs({ path: "a.txt" });
  const actions = [];
  for (let i = 1; i <= 4; i += 1) {
    assert.equal(g.before("read_file", key).action, "ok", `第 ${i} 次执行前不该中止`);
    actions.push(g.after("read_file", key, "same content").action);
  }
  assert.deepEqual(actions, ["ok", "ok", "warn", "ok"], "第 3 次提示，第 4 次仍放行");
  assert.equal(g.before("read_file", key).action, "abort", "第 5 次应中止");
});

test("结果变化/参数变化/工具变化都会重置连续计数", () => {
  const g = new ToolLoopGuard();
  const a = normalizeToolArgs({ path: "a.txt" });
  g.after("read_file", a, "v1");
  g.after("read_file", a, "v1"); // count=2
  g.after("read_file", a, "v2"); // 结果变了 → reset count=1
  assert.equal(g.before("read_file", a).action, "ok");

  g.after("read_file", a, "v2"); // count=2
  g.after("read_file", a, "v2"); // count=3 → warn
  assert.equal(g.before("read_file", a).action, "ok", "还没到 5 次不中止");

  g.after("read_file", normalizeToolArgs({ path: "b.txt" }), "v2"); // 参数变了 → reset
  assert.equal(g.before("read_file", a).action, "ok");
});

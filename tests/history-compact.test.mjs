/**
 * 工具历史折叠——write/edit 参数折叠（2026-11-23 架构审查 #19 / L7）。
 * write_file 的全文在 assistant.tool_calls[].function.arguments 的 JSON 里，
 * 只折 tool 结果时覆盖写 N 次 = N 份全文永驻上下文。这里验证：
 * 参数被折 / path 等字段保留 / 折后 JSON 合法 / 短不折 / keepRecent 窗口内不折 /
 * 确定性（前缀缓存）/ 已折不重折 / id·name·type 与配对不动 / savedChars 含两者。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { compactToolHistory, FOLD_MARK } from "../dist/main/history-compact.js";

const OPTS = { keepRecent: 2, headChars: 20, tailChars: 10, minChars: 100 };
const LONG = "文件行内容\n".repeat(300); // 1800 字符，> 默认 minChars 1200
const LONG2 = "替换后行内容\n".repeat(300);

/** n 轮工具往返：assistant(tool_calls) + 长 tool 结果（结果与参数同代被折） */
function turns(n, name, args) {
  const msgs = [{ role: "system", content: "s" }];
  for (let i = 0; i < n; i += 1) {
    msgs.push({
      role: "assistant",
      content: null,
      tool_calls: [{ id: `c${i}`, type: "function", function: { name, arguments: JSON.stringify(args) } }],
    });
    msgs.push({ role: "tool", tool_call_id: `c${i}`, name, content: `结果${i}\n` + "x".repeat(2000) });
  }
  return msgs;
}
const writeTurns = (n, args = { path: "src/a.ts", content: LONG }) => turns(n, "write_file", args);
const argsOf = (m, c = 0) => JSON.parse(m.tool_calls[c].function.arguments);

test("write_file 参数被折：content 折成头尾，path 等其余字段原样，JSON 仍合法", () => {
  const msgs = writeTurns(4, { path: "src/a.ts", content: LONG, encoding: "utf-8" });
  const out = compactToolHistory(msgs, OPTS);
  assert.equal(out.folded, 2, "folded 仍指工具结果数");
  assert.equal(out.foldedArgs, 2, "cutoff 前两条 assistant 的参数被折");
  for (const idx of [1, 3]) {
    const a = argsOf(out.messages[idx]); // JSON.parse 不抛 = 折后仍是合法 JSON
    assert.ok(a.content.startsWith(FOLD_MARK), "content 应带折叠标记");
    assert.ok(a.content.includes(String(LONG.length)), "应含原长");
    assert.ok(a.content.includes(LONG.slice(0, 20)), "应含开头");
    assert.ok(a.content.includes(LONG.slice(-10)), "应含结尾");
    assert.equal(a.path, "src/a.ts", "path 原样保留");
    assert.equal(a.encoding, "utf-8", "其余字段原样保留");
  }
});

test("edit_file 折 old_string/new_string，path 保留", () => {
  const msgs = turns(4, "edit_file", { path: "src/b.ts", old_string: LONG, new_string: LONG2 });
  const out = compactToolHistory(msgs, OPTS);
  assert.equal(out.foldedArgs, 2);
  for (const idx of [1, 3]) {
    const a = argsOf(out.messages[idx]);
    assert.ok(a.old_string.startsWith(FOLD_MARK));
    assert.ok(a.new_string.startsWith(FOLD_MARK));
    assert.ok(a.old_string.includes(LONG.slice(0, 20)));
    assert.ok(a.new_string.includes(LONG2.slice(0, 20)));
    assert.equal(a.path, "src/b.ts");
  }
});

test("短内容不折（< minChars），工具结果照折", () => {
  const args = { path: "p", content: "短" };
  const msgs = writeTurns(4, args);
  const out = compactToolHistory(msgs, OPTS);
  assert.equal(out.foldedArgs, 0);
  assert.equal(out.folded, 2, "参数短不折不影响结果折叠");
  assert.equal(out.messages[1].tool_calls[0].function.arguments, JSON.stringify(args));
});

test("keepRecent 窗口内不折（含第一条保留结果对应的 assistant）", () => {
  const msgs = writeTurns(4);
  const out = compactToolHistory(msgs, OPTS);
  // 4 轮留 2：第 3/4 轮（index 5/7）的 assistant 参数必须原样
  for (const idx of [5, 7]) {
    assert.equal(out.messages[idx].tool_calls[0].function.arguments, msgs[idx].tool_calls[0].function.arguments);
  }
  const tools = out.messages.filter((m) => m.role === "tool");
  for (const t of tools.slice(-2)) assert.ok(!String(t.content).startsWith(FOLD_MARK));
});

test("确定性：同输入两次折叠结果完全一致（保前缀缓存）", () => {
  const a = compactToolHistory(writeTurns(5), OPTS);
  const b = compactToolHistory(writeTurns(5), OPTS);
  assert.deepEqual(a, b);
});

test("已折不重折（幂等）：第二遍 folded/foldedArgs 均为 0", () => {
  const once = compactToolHistory(writeTurns(5), OPTS);
  assert.ok(once.foldedArgs > 0);
  const twice = compactToolHistory(once.messages, OPTS);
  assert.equal(twice.folded, 0);
  assert.equal(twice.foldedArgs, 0);
  assert.deepEqual(twice.messages, once.messages);
});

test("tool_calls 的 id/name/type 不动，assistant↔tool 配对保留", () => {
  const msgs = writeTurns(4);
  const out = compactToolHistory(msgs, OPTS);
  const call = out.messages[1].tool_calls[0];
  assert.equal(call.id, "c0");
  assert.equal(call.type, "function");
  assert.equal(call.function.name, "write_file");
  assert.equal(out.messages[2].tool_call_id, "c0");
});

test("savedChars 含参数与结果两者", () => {
  const longArgs = compactToolHistory(writeTurns(4, { path: "p", content: LONG }), OPTS);
  const shortArgs = compactToolHistory(writeTurns(4, { path: "p", content: "s" }), OPTS);
  assert.equal(longArgs.folded, shortArgs.folded, "结果折叠数相同");
  assert.ok(shortArgs.savedChars > 0, "结果本身省字符");
  assert.ok(longArgs.savedChars > shortArgs.savedChars, "长参数额外省字符");
});

test("其他工具（read_file 等）的参数不折", () => {
  const args = { path: "p", offset: 1, limit: 99999, blob: LONG };
  const msgs = turns(4, "read_file", args);
  const out = compactToolHistory(msgs, OPTS);
  assert.equal(out.foldedArgs, 0);
  assert.equal(out.messages[1].tool_calls[0].function.arguments, JSON.stringify(args));
});

test("非法 arguments JSON 原样保留、不抛错", () => {
  const msgs = writeTurns(4);
  const broken = "{不是 JSON" + "x".repeat(300);
  msgs[1].tool_calls[0].function.arguments = broken;
  const out = compactToolHistory(msgs, OPTS);
  assert.equal(out.messages[1].tool_calls[0].function.arguments, broken);
  assert.equal(out.foldedArgs, 1, "只折合法的那条");
});

test("同一 assistant 多个 tool_calls：只折 write/edit，其余调用原样", () => {
  const readArgs = JSON.stringify({ path: "r", big: LONG });
  const msgs = [
    { role: "system", content: "s" },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "a", type: "function", function: { name: "read_file", arguments: readArgs } },
        { id: "b", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "w", content: LONG }) } },
      ],
    },
    { role: "tool", tool_call_id: "a", content: "r".repeat(2000) },
    { role: "tool", tool_call_id: "b", content: "w".repeat(2000) },
    { role: "assistant", content: null, tool_calls: [{ id: "c", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "w2", content: LONG }) } }] },
    { role: "tool", tool_call_id: "c", content: "z".repeat(2000) },
  ];
  const out = compactToolHistory(msgs, OPTS);
  assert.equal(out.foldedArgs, 1);
  const calls = out.messages[1].tool_calls;
  assert.equal(calls[0].function.arguments, readArgs, "read_file 调用原样");
  assert.ok(argsOf(out.messages[1], 1).content.startsWith(FOLD_MARK));
  assert.equal(calls[0].id, "a");
  assert.equal(calls[1].id, "b");
});

test("fromIndex 之外的历史不动（参数同样排除）", () => {
  const msgs = writeTurns(6); // tool 结果在 index 2/4/6/8/10/12
  const out = compactToolHistory(msgs, { ...OPTS, fromIndex: 8 });
  assert.equal(out.folded, 1, "只折 index 8 那条结果");
  assert.equal(out.foldedArgs, 0, "fromIndex 之前的 assistant 参数不动");
  assert.equal(out.messages[1].tool_calls[0].function.arguments, msgs[1].tool_calls[0].function.arguments);
});

test("默认口径（minChars 1200 / head 400 / tail 300）同样折参数", () => {
  const out = compactToolHistory(writeTurns(4), { keepRecent: 2 });
  assert.equal(out.foldedArgs, 2);
  const a = argsOf(out.messages[1]);
  assert.ok(a.content.startsWith(FOLD_MARK));
  assert.ok(a.content.includes(LONG.slice(0, 400)));
  assert.ok(a.content.includes(LONG.slice(-300)));
});

test("不修改入参；未折位置保持原引用", () => {
  const msgs = writeTurns(4);
  const snapshot = JSON.stringify(msgs);
  const out = compactToolHistory(msgs, OPTS);
  assert.equal(JSON.stringify(msgs), snapshot, "入参不被修改");
  assert.equal(out.messages[0], msgs[0], "system 原引用");
  assert.equal(out.messages[5], msgs[5], "窗口内 assistant 原引用");
  assert.notEqual(out.messages[1], msgs[1], "折过的位置换新对象");
});

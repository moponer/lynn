import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildContextSnapshot, readThreadSessionEntries } from "../dist/main/context-snapshot.js";

/**
 * 上下文继承（P2，2026-11-26）：本群近期会话 → 带封印快照，进成员首条 user。
 * 守三件事：封印与角色化；system/thinking 不进；超预算从最旧开始丢。
 */

const entry = (role, content, extra = {}) => ({
  type: "message",
  message: { role, content, ...extra },
});

test("快照：带封印、保留用户/风铃/工具结论；system 与 thinking 不进", () => {
  const entries = [
    { type: "session", id: "s1" },
    entry("system", "SYSTEM PROMPT 不该出现"),
    entry("user", "我们确认过：只改前端，不动代理内核"),
    entry("assistant", [
      { type: "thinking", thinking: "SECRET THINKING" },
      { type: "text", text: "收到，保留代理内核。" },
      { type: "toolCall", name: "probe_path", arguments: { path: "F:\\proxy" } },
    ]),
    entry("toolResult", [{ type: "text", text: `结论：${"x".repeat(2000)}` }], { toolName: "probe_path" }),
  ];
  const snap = buildContextSnapshot(entries);
  assert.match(snap, /<context-seal>/, "必须有封印");
  assert.match(snap, /只改前端，不动代理内核/);
  assert.match(snap, /收到，保留代理内核/);
  assert.match(snap, /\[调用 probe_path\]/);
  assert.match(snap, /【工具 probe_path】/);
  assert.ok(!snap.includes("SYSTEM PROMPT"), "system 不进快照");
  assert.ok(!snap.includes("SECRET THINKING"), "thinking 不进快照");
  assert.ok(snap.length < 2500, `工具结果应被截断，实际 ${snap.length}`);
});

test("快照：超预算时从最旧的开始丢，并标注省略", () => {
  const entries = [
    { type: "session", id: "s1" },
    ...Array.from({ length: 12 }, (_, i) => entry("user", `第 ${i} 条材料：${"长".repeat(400)}`)),
  ];
  const snap = buildContextSnapshot(entries, { maxTokens: 120 });
  assert.ok(snap.length <= 480 + 80, `应受预算约束，实际 ${snap.length}`);
  assert.match(snap, /更早的 \d+ 条已省略|快照已截断/);
});

test("读会话：取 piDir 下最新的 .jsonl，坏行跳过", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-ctx-"));
  const oldFile = path.join(dir, "old.jsonl");
  const newFile = path.join(dir, "new.jsonl");
  fs.writeFileSync(oldFile, `${JSON.stringify(entry("user", "旧会话"))}\n`, "utf-8");
  fs.writeFileSync(newFile, `${JSON.stringify(entry("user", "新会话"))}\n{坏行\n`, "utf-8");
  const oldT = new Date(Date.now() - 60_000);
  fs.utimesSync(oldFile, oldT, oldT);
  const rows = readThreadSessionEntries(dir);
  assert.equal(rows.length, 1, "只读最新一份，坏行跳过");
  assert.match(JSON.stringify(rows), /新会话/);
});

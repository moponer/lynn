import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  appendRunJournal,
  readRunJournalTail,
  buildRunJournalFallback,
} from "../dist/main/run-journal.js";
import { buildMemberCrashFallback } from "../dist/main/member-host.js";

/**
 * 运行 journal（P1，2026-11-26）：成员崩溃后不再"跑了很久，一崩全丢"。
 * 这组守三件事：
 *  1. 逐行追加、坏行跳过；
 *  2. 2MB 轮转保留上一份备份（读尾部时两份都读）；
 *  3. 崩溃兜底取最后一条有效进展，聚合已写文件与 token；无记录返回 null（不伪造回报）。
 */

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "lynn-journal-"));
}

function entry(turn, over = {}) {
  return {
    turn,
    at: new Date(2026, 10, 26, 0, 0, turn).toISOString(),
    member: "阿岚",
    assistantText: `第 ${turn} 轮`,
    toolCalls: [],
    usage: { prompt: 10, completion: 5, cacheRead: 0, cacheWrite: 0 },
    producedFiles: [],
    ...over,
  };
}

test("append/read：逐行追加，坏行跳过，member/usage 原样可读", () => {
  const file = path.join(tmpDir(), "run.jsonl");
  appendRunJournal(file, entry(1, { assistantText: "先看材料" }));
  appendRunJournal(file, entry(2, { assistantText: "", toolCalls: [{ name: "read_file", ok: true, ms: 12 }] }));
  fs.appendFileSync(file, "{坏行\n", "utf-8");

  const rows = readRunJournalTail(file);
  assert.equal(rows.length, 2, "坏行跳过，不拖垮整份 journal");
  assert.equal(rows[0].assistantText, "先看材料");
  assert.equal(rows[1].toolCalls[0].name, "read_file");
  assert.equal(rows[1].usage.completion, 5);
});

test("2MB 轮转：备份保留上一份，读尾部两份都读", () => {
  const file = path.join(tmpDir(), "run.jsonl");
  // 小上限强制触发轮转（真实上限 2MB，逻辑相同）
  appendRunJournal(file, entry(1, { assistantText: "x".repeat(200) }), { maxBytes: 100 });
  appendRunJournal(file, entry(2, { assistantText: "y".repeat(200) }), { maxBytes: 100 });

  assert.ok(fs.existsSync(file.replace(/\.jsonl$/, ".1.jsonl")), "应生成 run.1.jsonl 备份");
  const rows = readRunJournalTail(file);
  assert.deepEqual(rows.map((r) => r.turn), [1, 2], "备份里的第 1 轮也要读得到");
});

test("fallback：取最后有效进展，聚合已写文件与 token；空 journal 返回 null", () => {
  const entries = [
    entry(1, {
      assistantText: "",
      toolCalls: [{ name: "read_file", ok: true, ms: 12 }],
      producedFiles: ["a.md"],
      usage: { prompt: 100, completion: 20, cacheRead: 50, cacheWrite: 0 },
    }),
    entry(2, {
      assistantText: "已读完表 A，表 B 差日期列",
      toolCalls: [
        { name: "read_file", ok: true, ms: 8 },
        { name: "write_file", ok: false, ms: 4 },
      ],
      producedFiles: ["a.md", "b.md"],
      usage: { prompt: 200, completion: 30, cacheRead: 80, cacheWrite: 0 },
    }),
  ];
  const fb = buildRunJournalFallback(entries, { reason: "code 1" });
  assert.ok(fb);
  assert.match(fb.report, /未完成但已确认/);
  assert.match(fb.report, /表 B 差日期列/);
  assert.match(fb.report, /write_file（失败）/, "失败动作也要如实写");
  assert.match(fb.report, /b\.md/);
  assert.equal(fb.turns, 2);
  assert.deepEqual(fb.producedFiles.sort(), ["a.md", "b.md"]);
  assert.deepEqual(fb.usage, { prompt: 300, completion: 50, cacheRead: 130, cacheWrite: 0 });

  assert.equal(buildRunJournalFallback([], { reason: "x" }), null, "没有记录不伪造回报");
  assert.equal(
    buildRunJournalFallback([entry(1, { assistantText: "  ", toolCalls: [] })], { reason: "x" }),
    null,
    "只有空白文本、没有动作也不算有效进展",
  );
});

test("host fallback：只认本次 run 的记录，映射成 crashed 结果", () => {
  const dir = tmpDir();
  const file = path.join(dir, "run.jsonl");
  const startedAt = Date.now();
  // 同一张单上一轮（重派）的残留：不能混进这次崩溃回报
  appendRunJournal(file, entry(9, { at: new Date(startedAt - 3_600_000).toISOString(), assistantText: "上一轮残留", producedFiles: ["old.md"] }));
  appendRunJournal(file, entry(1, { at: new Date(startedAt + 10).toISOString(), assistantText: "本次第一轮已确认", producedFiles: ["x.md"] }));

  const r = buildMemberCrashFallback({ journalPath: file, runStartedAt: startedAt, taskId: "t-1" }, new Error("code 1"));
  assert.ok(r, "有本次 journal 就该给兜底回报");
  assert.equal(r.status, "error");
  assert.equal(r.crashed, true);
  assert.match(r.report, /本次第一轮已确认/);
  assert.doesNotMatch(r.report, /上一轮残留/, "上一轮重派的记录不能混进来");
  assert.deepEqual(r.producedFiles, ["x.md"]);
  assert.match(r.report, /code 1/);

  assert.equal(
    buildMemberCrashFallback({ journalPath: path.join(dir, "none.jsonl"), runStartedAt: startedAt }, new Error("x")),
    null,
    "没有 journal 不能伪造回报",
  );
});

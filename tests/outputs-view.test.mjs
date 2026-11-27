// 交付箱视图逻辑（2026-11-27 用户："任务多了列表一堆内容，无法区分、没有归档清理"）
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  kindOf,
  toViewItems,
  filterOutputs,
  groupOutputs,
  sumBytes,
} from "../dist/shared/outputs-view.js";

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-27T12:00:00+08:00");
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();

function out(o) {
  return {
    abs: o.abs,
    path: o.abs,
    ref: o.abs,
    bytes: o.bytes ?? 0,
    updatedAt: o.at,
    jobs: o.jobs ?? 1,
    job: { id: o.jobId ?? "t1", title: o.title ?? "任务", projectName: o.project, workspaceRoot: "F:\\p" },
  };
}

test("kindOf：按扩展名分类（认不出的归 other）", () => {
  assert.equal(kindOf("周报.docx"), "doc");
  assert.equal(kindOf("台账.xlsx"), "sheet");
  assert.equal(kindOf("汇报.pptx"), "slide");
  assert.equal(kindOf("sum.mjs"), "code");
  assert.equal(kindOf("截图.png"), "image");
  assert.equal(kindOf("没扩展名"), "other");
});

test("按项目分组：组内按时间倒序，组按条目数降序", () => {
  const items = toViewItems([
    out({ abs: "F:/p/a.docx", project: "甲项目", at: iso(3 * DAY) }),
    out({ abs: "F:/p/b.docx", project: "甲项目", at: iso(1 * DAY) }),
    out({ abs: "F:/p/c.xlsx", project: "乙项目", at: iso(2 * DAY) }),
  ]);
  const groups = groupOutputs(items, { by: "project", now: NOW });
  assert.equal(groups.length, 2);
  assert.equal(groups[0].label, "甲项目", "条目多的组排前");
  assert.equal(groups[0].items[0].name, "b.docx", "组内最近的排最前");
});

test("按时间分组：今天 / 昨天 / 更早 各归各位", () => {
  const items = toViewItems([
    out({ abs: "F:/p/today.md", at: iso(1000) }),
    out({ abs: "F:/p/y.md", at: iso(1.2 * DAY) }),
    out({ abs: "F:/p/old.md", at: iso(40 * DAY) }),
  ]);
  const labels = groupOutputs(items, { by: "time", now: NOW }).map((g) => g.label);
  assert.deepEqual(labels, ["今天", "昨天", "更早"]);
});

test("过期：整组都超过 30 天 → stale（UI 默认折起，但不删）", () => {
  const items = toViewItems([
    out({ abs: "F:/p/old1.md", project: "老项目", at: iso(40 * DAY) }),
    out({ abs: "F:/p/old2.md", project: "老项目", at: iso(50 * DAY) }),
    out({ abs: "F:/p/new.md", project: "新项目", at: iso(1 * DAY) }),
  ]);
  const groups = groupOutputs(items, { by: "project", now: NOW, staleDays: 30 });
  assert.equal(groups.find((g) => g.label === "老项目").stale, true);
  assert.equal(groups.find((g) => g.label === "新项目").stale, false);
});

test("组里混着新文件就不算过期（别把新的也藏起来）", () => {
  const items = toViewItems([
    out({ abs: "F:/p/old.md", project: "混", at: iso(40 * DAY) }),
    out({ abs: "F:/p/new.md", project: "混", at: iso(1 * DAY) }),
  ]);
  const g = groupOutputs(items, { by: "project", now: NOW, staleDays: 30 })[0];
  assert.equal(g.stale, false);
});

test("筛选：关键词匹配文件名/任务名/项目名，类型可多选", () => {
  const items = toViewItems([
    out({ abs: "F:/p/周报.docx", title: "写周报", project: "甲" }),
    out({ abs: "F:/p/台账.xlsx", title: "做台账", project: "乙" }),
  ]);
  assert.equal(filterOutputs(items, { q: "周报" }).length, 1);
  assert.equal(filterOutputs(items, { q: "乙" }).length, 1, "项目名也能搜到");
  assert.equal(filterOutputs(items, { kinds: ["sheet"] }).length, 1);
  assert.equal(filterOutputs(items, { kinds: ["sheet", "doc"] }).length, 2);
});

test("批量合计：只累计真实字节", () => {
  const items = toViewItems([out({ abs: "F:/p/a.md", bytes: 1024 }), out({ abs: "F:/p/b.md", bytes: 2048 })]);
  assert.equal(sumBytes(items), 3072);
});

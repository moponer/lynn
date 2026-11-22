/**
 * 上下文容量卡的内核数据（2026-11-21）。
 *
 * 盯住三件事：
 *  ① 快照里真的带上 capacity（缺了卡就永远不出现）；
 *  ② 构成各项都是"能算出来的真实估算"（工具面 > 0，工具件数 > 0），不是摆设；
 *  ③ 成员口径：干净实例上没有成员跑过 → memberHasData=false、memberTotal=0，
 *     绝不报假的 0 成员（那是"看起来像统计了"的假象）；
 *     底层 memberUsage 是本次内核运行内的 lifetime（teamId::成员），卡片按它汇总。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Kernel } from "../dist/main/kernel.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-ctxcap-"));

test("快照带 capacity：窗口、工具面、成员口径都算得出来", async () => {
  const root = tmp();
  const kernel = new Kernel(root);
  try {
    await kernel.init();
    const cap = kernel.handle("session.snapshot").capacity;
    assert.ok(cap, "快照必须带 capacity，否则卡片永远不出现");
    // 窗口：没配模型时可能为 0，但不能是负数
    assert.ok(cap.window >= 0, "窗口不能为负");
    // 系统提示词与工具面是"真实存在的东西"，估算应 > 0
    assert.ok(cap.systemTokens > 0, "系统提示词估算应 > 0（提示词非空）");
    assert.ok(cap.toolTokens > 0, "内置工具面估算应 > 0");
    assert.ok(cap.toolCount > 0, "工具件数应 > 0");
    // 干净实例没有成员跑过：不画假成员
    assert.equal(cap.memberHasData, false, "干净实例不该有成员数据");
    assert.equal(cap.memberTotal, 0, "没有成员跑过时成员累计应为 0");
    assert.ok(Array.isArray(cap.members), "members 必须是数组");
    // 总计 = 风铃 + 成员
    assert.equal(cap.grandTotal, cap.lynnTotal + cap.memberTotal, "总计必须等于风铃 + 成员");
  } finally {
    await kernel.dispose();
  }
});

test("percent 与 used 同源：没有上游百分比时如实给 null，不编数", async () => {
  const root = tmp();
  const kernel = new Kernel(root);
  try {
    await kernel.init();
    const snap = kernel.handle("session.snapshot");
    const cap = snap.capacity;
    // 干净会话没有跑过对话：contextPercent 未知 → percent 应为 null
    if (snap.usage.contextPercent == null && snap.usage.contextTokens === 0) {
      assert.equal(cap.percent, null, "没有上游百分比也没有累加值时，percent 必须是 null（界面显示未知）");
      assert.equal(cap.used, null, "percent 未知时 used 也应为 null");
    }
  } finally {
    await kernel.dispose();
  }
});

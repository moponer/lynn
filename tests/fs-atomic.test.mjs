import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { renameWithRetry } from "../dist/main/fs-atomic.js";

/**
 * 原子落盘的 Windows 兜底（2026-11-26）：杀软扫描期间目标被短暂独占，
 * rename 抛 EPERM/EBUSY，用户侧表现是「状态没保存」。要短暂重试，不能退回非原子写。
 */

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-atomic-"));

test("正常情况：tmp 原子改名成目标文件", () => {
  const dir = tmp();
  const from = path.join(dir, "a.tmp");
  const to = path.join(dir, "a.json");
  fs.writeFileSync(from, "x", "utf-8");
  renameWithRetry(from, to);
  assert.equal(fs.readFileSync(to, "utf-8"), "x");
  assert.equal(fs.existsSync(from), false, "tmp 不该残留");
});

test("非可重试错误（源文件不存在）立刻抛，不做无谓等待", () => {
  const dir = tmp();
  assert.throws(() => renameWithRetry(path.join(dir, "missing.tmp"), path.join(dir, "b.json")));
});

test("目标被占用时能重试成功（用目录占位模拟 EPERM/EACCES 类占用）", () => {
  const dir = tmp();
  const from = path.join(dir, "c.tmp");
  const to = path.join(dir, "c.json");
  fs.writeFileSync(from, "payload", "utf-8");
  // 目标先建一个同名目录 → rename 到已存在的目录上会失败（EACCES/EPERM 类）
  fs.mkdirSync(to);
  assert.throws(() => renameWithRetry(from, to, 2), "确实失败的场景要如实抛，不吞错");
  // 清掉占位后重试即可成功
  fs.rmdirSync(to);
  renameWithRetry(from, to, 2);
  assert.equal(fs.readFileSync(to, "utf-8"), "payload");
});

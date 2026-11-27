import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { TaskCase } from "../dist/main/task-case.js";

/**
 * 卷宗同名产物的"读最新"（2026-11-27 真机暴露）。
 *
 * 卷宗"永不改写"：同名不同内容会加时间戳另存一份。留证是对的，
 * 但读的时候必须读最新——实机因此把 12.7KB 完整版当成 3.0KB「待补」稿打回，白跑两轮。
 */

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-case-"));

test("同名多版本：latestArtifactName 取最新那份", () => {
  const root = tmp();
  const tc = new TaskCase(root);
  const id = "task-x";
  const dir = tc.artifactsDir(id);
  fs.mkdirSync(dir, { recursive: true });

  const oldFile = path.join(dir, "现状盘点.md");
  const newFile = path.join(dir, "20261126234521-现状盘点.md");
  fs.writeFileSync(oldFile, "# v1\n待补", "utf-8");
  fs.writeFileSync(newFile, "# v2\n完整内容", "utf-8");
  // 明确拉开 mtime，避免同毫秒导致顺序不定
  const past = new Date(Date.now() - 300_000);
  fs.utimesSync(oldFile, past, past);

  assert.equal(tc.latestArtifactName(id, "现状盘点.md"), "20261126234521-现状盘点.md");
});

test("只有一份时原样返回，不会误指向别人的文件", () => {
  const root = tmp();
  const tc = new TaskCase(root);
  const id = "task-y";
  const dir = tc.artifactsDir(id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "report.md"), "x", "utf-8");
  fs.writeFileSync(path.join(dir, "other.md"), "y", "utf-8");
  assert.equal(tc.latestArtifactName(id, "report.md"), "report.md");
  assert.equal(tc.latestArtifactName(id, "missing.md"), "missing.md", "不存在时原样返回，由调用方判存在性");
});

test("目录不存在时不抛错", () => {
  const tc = new TaskCase(tmp());
  assert.equal(tc.latestArtifactName("nope", "a.md"), "a.md");
});

// 群会话隔离：hostStamp 必须含 currentThreadId（2026-11-22 串群根因）。
//
// 根因复盘：ensureHost 用 hostStamp 判断"能否复用现有 PI host"。
// 旧指纹只含 模型/根/工具面，不含群 id —— 两个群若模型同、项目根同、工具面同
// （同一项目下开两个群、或两边 root 都为空，非常常见），指纹完全相等 →
// 复用同一个 host，PI 会话进程没切、sessionDir 也没重新生效 →
// 新群读到旧群的 PI 会话，表现为"新群出现旧群消息"。
// 这条断言守住：指纹构造必须包含 currentThreadId，切群必重建 PI 会话。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

test("hostStamp 必须含 currentThreadId（ensureHost 与暖宿主池复用同一指纹闸）", () => {
  const src = fs.readFileSync(path.join(here, "..", "src", "main", "kernel.ts"), "utf8");
  // P1-#12 后指纹构造抽成 hostStampFor；池复用（hostPool.take）必须过同一 stamp+sessionDir 双闸，
  // 否则暖宿主池会变成串群的新通道——守卫同时钉住构造与两个消费点。
  const m = src.match(/private hostStampFor\(cfg: StoredModelConfig\): string \{\s*return `[^`]*`/s);
  assert.ok(m, "找不到 hostStampFor 指纹构造");
  assert.ok(m[0].includes("currentThreadId"), "hostStamp 必须包含 currentThreadId 才能按群隔离 PI 会话");
  assert.match(src, /const stamp = this\.hostStampFor\(cfg\)/, "ensureHost 必须用统一指纹构造");
  assert.match(src, /hostPool\.take\(this\.currentThreadId, stamp, wantSessionDir\)/, "池复用必须过同一 stamp + sessionDir 双闸");
});

test("PiRpcHost 按线程独立 sessionDir（每群一个 PI 会话目录）", () => {
  const src = fs.readFileSync(path.join(here, "..", "src", "main", "kernel.ts"), "utf8");
  assert.match(src, /sessionDir:\s*this\.currentThreadId\s*\?\s*this\.threads\.piDir\(this\.currentThreadId\)/, "sessionDir 必须按 currentThreadId 取独立目录");
  const threads = fs.readFileSync(path.join(here, "..", "src", "main", "threads.ts"), "utf8");
  assert.match(threads, /piDir\(id: string\)[\s\S]*path\.join\(this\.dir, id, "pi"\)/, "piDir 必须用 id 分子目录");
});

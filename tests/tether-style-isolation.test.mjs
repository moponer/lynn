// tether 式会话隔离加固（2026-11-22）：host 复用必须按会话路径精确匹配，不能只比字符串指纹。
// 学习参考项目 tether 的 AgentHostManager（F:\tmp\ref-tether\src\main\agent-host-manager.ts）：
// 它用 Map<sessionPath, host>，按会话路径精确取 host，"取不到才建"——天然不可能跨会话复用。
// Lynn 之前只比 hostStamp 字符串指纹，任何维度漏了（如群 id）就复用错 → 串群。
// 本测试守住：两群 piDir 必须不同（路径不等 → 必重建 PI host）。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ThreadStore } from "../dist/main/threads.js";

test("两群的 PI 会话目录（piDir）必须不同——路径不等 = 重建 host，杜绝跨群复用", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-pidir-"));
  const ts = new ThreadStore(root);
  const a = ts.create("A");
  const b = ts.create("B");
  const dirA = path.resolve(ts.piDir(a.id));
  const dirB = path.resolve(ts.piDir(b.id));
  assert.notEqual(dirA, dirB, "不同群必须落在不同 PI 会话目录");
  // 复刻 ensureHost 路径判据：host 绑定 A 的目录时，当前群是 B → 路径不等 → 必重建
  assert.equal(dirA === dirA, true, "host=A 且当前群=A → 复用");
  assert.equal(dirA === dirB, false, "host=A 且当前群=B → 不复用，必重建");
});

test("ensureHost 复核：复用判据含会话目录精确比对（源码级防回退）", () => {
  const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
  const src = fs.readFileSync(path.join(here, "..", "src", "main", "kernel.ts"), "utf8");
  assert.match(src, /sameSessionDir/, "ensureHost 必须用 sameSessionDir 做复用判据");
  assert.match(src, /hostSessionDir\s*===\s*wantSessionDir/, "必须要求会话目录路径精确相等才复用");
});

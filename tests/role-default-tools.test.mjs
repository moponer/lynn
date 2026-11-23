// 角色默认工具面（2026-11-23 P0）：补上"角色 → 工具面"这根线后的回归闸。
//
// 事故背景：create_member.tools 一直是风铃临场填的自由数组，
// 没有任何机制保证「开发角色一定拿得到 edit_file」。实机出现过 implementer
// 只有 read/write/run_command，改代码只能整篇覆盖或自写 split/join 脚本。
// 现在 RoleSpec.defaultTools 给每个角色一份默认，风铃省略 tools 时按角色兜底。
//
// 这个测试盯三件事：
//   1. 每个角色都有非空 defaultTools（否则兜底等于没兜）；
//   2. 每个 defaultTool 都是 MEMBER_EXEC_TOOLS 里的真实名字（名称漂移当场红）；
//   3. implementer 的默认里必须有 edit_file 与符号四件套（本次事故的直接防线）。

import { test } from "node:test";
import assert from "node:assert/strict";

import { ROLE_REGISTRY, roleSpec, defaultToolsFor } from "../dist/main/role-registry.js";
import { MEMBER_EXEC_TOOLS } from "../dist/main/member-runner.js";

test("每个角色都有非空 defaultTools", () => {
  for (const r of ROLE_REGISTRY) {
    assert.ok(
      Array.isArray(r.defaultTools) && r.defaultTools.length > 0,
      `角色 ${r.roleId} 缺 defaultTools（兜底会落空）`,
    );
  }
});

test("每个 defaultTool 都是 MEMBER_EXEC_TOOLS 里的真实名字", () => {
  const allowed = new Set(MEMBER_EXEC_TOOLS);
  for (const r of ROLE_REGISTRY) {
    for (const t of r.defaultTools) {
      assert.ok(
        allowed.has(t),
        `角色 ${r.roleId} 的 defaultTools 含未知工具「${t}」——必须是 MEMBER_EXEC_TOOLS 里的名字`,
      );
    }
  }
});

test("implementer 默认工具面含 edit_file 与符号四件套", () => {
  const tools = new Set(roleSpec("implementer")?.defaultTools ?? []);
  for (const t of ["edit_file", "repo_map", "find_symbol", "read_symbol", "find_references"]) {
    assert.ok(tools.has(t), `implementer 默认工具面缺 ${t}（改代码只能整篇覆盖的根因）`);
  }
});

test("defaultToolsFor：已知角色返回非空，未知/空返回空数组", () => {
  assert.ok(defaultToolsFor("implementer").length > 0);
  assert.deepEqual(defaultToolsFor("no-such-role"), []);
  assert.deepEqual(defaultToolsFor(null), []);
  assert.deepEqual(defaultToolsFor(undefined), []);
});

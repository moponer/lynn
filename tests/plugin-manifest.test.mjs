import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import {
  checkManifest,
  loadManifestOrThrow,
  satisfiesKernelRange,
  MANIFEST_API_VERSION,
  KERNEL_VERSION,
} from "../dist/main/plugin-manifest.js";

const valid = (over = {}) => ({
  id: "lynn.theme.lingqing",
  name: "铃青",
  version: "1.0.0",
  apiVersion: MANIFEST_API_VERSION,
  tier: "L0",
  engines: { kernel: "^0.0.1" },
  ...over,
});

test("合法的 L0 manifest 通过校验", () => {
  const r = checkManifest(valid());
  assert.equal(r.ok, true, JSON.stringify(r.issues));
});

test("id 必须是反向域名格式", () => {
  const r = checkManifest(valid({ id: "my-plugin" }));
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => i.field === "id"));
});

test("apiVersion 不匹配直接拒绝", () => {
  const r = checkManifest(valid({ apiVersion: 99 }));
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => i.field === "apiVersion"));
});

test("engines.kernel 缺失 = 版本闸门失败", () => {
  const r = checkManifest({ ...valid(), engines: {} });
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => i.field === "engines.kernel"));
});

test("L1 必须有 .ts 入口且显式声明权限", () => {
  const noEntry = checkManifest(valid({ tier: "L1" }));
  assert.equal(noEntry.ok, false);
  assert.ok(noEntry.issues.some((i) => i.field === "entry"));
  assert.ok(noEntry.issues.some((i) => i.field === "permissions"));

  const withEntry = checkManifest(
    valid({
      tier: "L1",
      entry: "./index.ts",
      permissions: { fs: ["$HOME/.lynn/knowledge/**"], net: ["api.deepseek.com"] },
    }),
  );
  assert.equal(withEntry.ok, true, JSON.stringify(withEntry.issues));
});

test("L1 声明 proc=true 直接拒绝（任意执行必须走 L2）", () => {
  const r = checkManifest(
    valid({
      tier: "L1",
      entry: "./index.ts",
      permissions: { proc: true },
    }),
  );
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => i.field === "permissions.proc"));
});

test("L2 必须有 mcp.recipe", () => {
  const r = checkManifest(valid({ tier: "L2" }));
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => i.field === "mcp.recipe"));

  const ok = checkManifest(valid({ tier: "L2", mcp: { recipe: "./recipe.json" } }));
  assert.equal(ok.ok, true, JSON.stringify(ok.issues));
});

test("U 档 slots 必须在卡槽白名单内", () => {
  const bad = checkManifest(
    valid({ tier: "U", contributes: { slots: ["free.canvas"] } }),
  );
  assert.equal(bad.ok, false);
  assert.ok(bad.issues.some((i) => i.field === "contributes.slots"));

  const good = checkManifest(
    valid({ tier: "U", contributes: { slots: ["card.renderer", "theme.tokens"] } }),
  );
  assert.equal(good.ok, true, JSON.stringify(good.issues));
});

test("独立工作台只允许 U 档、安全路径和受限元数据", () => {
  const workbench = { title: "清理工作台", icon: "broom", entry: "panel/index.html", sidebar: true };
  assert.equal(checkManifest(valid({ tier: "U", contributes: { workbench } })).ok, true);
  for (const entry of ["../escape.html", "/absolute.html", "C:/outside.html", "https://a/x.html", "a\\b.html", "x/../y.html", "x//y.html"]) {
    const r = checkManifest(valid({ tier: "U", contributes: { workbench: { ...workbench, entry } } }));
    assert.ok(r.issues.some((i) => i.field === "contributes.workbench.entry"), entry);
  }
  assert.equal(checkManifest(valid({ contributes: { workbench } })).ok, false);
  assert.equal(checkManifest(valid({ tier: "U", contributes: { workbench: { ...workbench, title: "x".repeat(81) } } })).ok, false);
  assert.equal(checkManifest(valid({ tier: "U", contributes: { workbench: { ...workbench, sidebar: false } } })).ok, false);
});

test("工具短名不合法即拒绝（命名空间在运行时统一添加）", () => {
  const r = checkManifest(
    valid({ contributes: { tools: ["office_write", "Bad-Name"] } }),
  );
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => i.field === "contributes.tools"));
});

test("自研插件必须可追溯（generatedBy）", () => {
  const r = checkManifest(valid({ source: "self-authored" }));
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => i.field === "generatedBy"));
});

test("loadManifestOrThrow：通过返回对象，失败抛错并列出全部问题", () => {
  const m = loadManifestOrThrow(valid());
  assert.equal(m.id, "lynn.theme.lingqing");
  assert.throws(() => loadManifestOrThrow({ id: "x" }), /manifest 校验失败/);
});

test("版本闸门：^ / ~ / .x / 精确", () => {
  assert.equal(satisfiesKernelRange("1.4.0", "^1.2.0"), true);
  assert.equal(satisfiesKernelRange("2.0.0", "^1.2.0"), false);
  assert.equal(satisfiesKernelRange("1.4.9", "~1.4.0"), true);
  assert.equal(satisfiesKernelRange("1.5.0", "~1.4.0"), false);
  assert.equal(satisfiesKernelRange("1.4.2", "1.4.x"), true);
  assert.equal(satisfiesKernelRange("1.5.0", "1.4.x"), false);
  assert.equal(satisfiesKernelRange("1.4.0", "1.4.0"), true);
  // #25/F11：裸版本改为**精确匹配**（旧实现按「同 major.minor 且 patch≥」放行 1.4.1）
  assert.equal(satisfiesKernelRange("1.4.1", "1.4.0"), false);
  assert.equal(satisfiesKernelRange("1.3.9", "1.4.0"), false);
});

// ---------- #25/F11：完整语义化区间（比较符 / 复合 / 通配 / fail-closed） ----------

test("版本闸门：>= / > / <= / < / = 比较区间（含边界相等，数值比较非字典序）", () => {
  // >=：边界相等必须满足（模板 ">=0.0.1" 在 0.0.1 内核上也要过）
  assert.equal(satisfiesKernelRange("0.0.3", ">=0.0.1"), true);
  assert.equal(satisfiesKernelRange("0.0.1", ">=0.0.1"), true);
  assert.equal(satisfiesKernelRange("0.0.0", ">=0.0.1"), false);
  assert.equal(satisfiesKernelRange("1.0.0", ">=0.0.1"), true);
  // >：边界相等不满足
  assert.equal(satisfiesKernelRange("1.2.3", ">1.2.3"), false);
  assert.equal(satisfiesKernelRange("1.2.4", ">1.2.3"), true);
  assert.equal(satisfiesKernelRange("2.0.0", ">1.9.9"), true);
  // <=：边界相等满足
  assert.equal(satisfiesKernelRange("1.2.3", "<=1.2.3"), true);
  assert.equal(satisfiesKernelRange("1.2.4", "<=1.2.3"), false);
  assert.equal(satisfiesKernelRange("0.9.9", "<=1.0.0"), true);
  // <：边界相等不满足
  assert.equal(satisfiesKernelRange("1.2.3", "<1.2.3"), false);
  assert.equal(satisfiesKernelRange("1.2.2", "<1.2.3"), true);
  // =：精确
  assert.equal(satisfiesKernelRange("1.2.3", "=1.2.3"), true);
  assert.equal(satisfiesKernelRange("1.2.4", "=1.2.3"), false);
  // 数值比较：10 > 9（字典序会判反）
  assert.equal(satisfiesKernelRange("0.10.0", ">=0.9.0"), true);
  assert.equal(satisfiesKernelRange("10.0.0", ">9.9.9"), true);
  assert.equal(satisfiesKernelRange("1.2.10", "<1.2.9"), false);
  // 缺省段补 0：>=1.2 即 >=1.2.0；裸 1.2 即精确 1.2.0
  assert.equal(satisfiesKernelRange("1.2.0", ">=1.2"), true);
  assert.equal(satisfiesKernelRange("1.0.0", ">=1"), true);
  assert.equal(satisfiesKernelRange("1.2.0", "1.2"), true);
  assert.equal(satisfiesKernelRange("1.2.3", "1.2"), false);
  // 比较符与版本之间允许空格
  assert.equal(satisfiesKernelRange("0.0.3", ">= 0.0.1"), true);
});

test("版本闸门：复合区间（空格分隔取交集 AND）", () => {
  assert.equal(satisfiesKernelRange("0.0.3", ">=0.0.1 <2.0.0"), true);
  assert.equal(satisfiesKernelRange("0.0.1", ">=0.0.1 <2.0.0"), true); // 下边界相等
  assert.equal(satisfiesKernelRange("2.0.0", ">=0.0.1 <2.0.0"), false); // 上边界相等不满足
  assert.equal(satisfiesKernelRange("0.0.0", ">=0.0.1 <2.0.0"), false);
  assert.equal(satisfiesKernelRange("1.5.0", ">=1.0.0 <=1.5.0"), true); // 双闭边界
  assert.equal(satisfiesKernelRange("1.5.1", ">=1.0.0 <=1.5.0"), false);
  assert.equal(satisfiesKernelRange("0.0.3", ">= 0.0.1 < 2.0.0"), true);
  // 三段复合
  assert.equal(satisfiesKernelRange("1.4.2", ">=1.0.0 <2.0.0 !=1.4.2"), false); // 非法比较符 → fail-closed
  assert.equal(satisfiesKernelRange("1.4.2", ">=1.0.0 <2.0.0 >1.4.0"), true);
});

test("版本闸门：通配 x / X / *（1.4.x / 1.x / 全通配）", () => {
  assert.equal(satisfiesKernelRange("1.4.2", "1.4.x"), true);
  assert.equal(satisfiesKernelRange("1.4.2", "1.4.X"), true);
  assert.equal(satisfiesKernelRange("1.4.2", "1.4.*"), true);
  assert.equal(satisfiesKernelRange("1.5.0", "1.4.x"), false);
  assert.equal(satisfiesKernelRange("1.9.9", "1.x"), true);
  assert.equal(satisfiesKernelRange("1.9.9", "1.x.x"), true);
  assert.equal(satisfiesKernelRange("2.0.0", "1.x"), false);
  assert.equal(satisfiesKernelRange("0.0.3", "*"), true);
  assert.equal(satisfiesKernelRange("0.0.3", "x"), true);
  assert.equal(satisfiesKernelRange("1.4.2", "=1.x"), true);
  assert.equal(satisfiesKernelRange("0.0.3", "=1.x"), false);
});

test("版本闸门：^ 的 0.x 项目约定与 ~ 的锁 minor 规则", () => {
  // 项目约定（见 satisfiesKernelRange 头注）：^ 锁 major + 不低于下界，0.x 不锁 minor/patch。
  // 模板/能力目录预置用 ^0.0.1 表示「兼容当前 0.0.x 内核」，0.0.3 必须过。
  assert.equal(satisfiesKernelRange("0.0.3", "^0.0.1"), true);
  assert.equal(satisfiesKernelRange("0.5.0", "^0.0.1"), true);
  assert.equal(satisfiesKernelRange("0.0.0", "^0.0.1"), false); // 低于下界不行
  assert.equal(satisfiesKernelRange("1.0.0", "^0.0.1"), false); // 跨 major 不行
  assert.equal(satisfiesKernelRange("1.2.0", "^1.2"), true);
  assert.equal(satisfiesKernelRange("1.1.9", "^1.2.0"), false);
  // ~：锁 major.minor + 不低于下界
  assert.equal(satisfiesKernelRange("0.0.3", "~0.0.1"), true);
  assert.equal(satisfiesKernelRange("0.1.0", "~0.0.1"), false);
  assert.equal(satisfiesKernelRange("1.4.9", "~1.4"), true);
  assert.equal(satisfiesKernelRange("1.5.0", "~1.4"), false);
  assert.equal(satisfiesKernelRange("1.4.0", "~1.4.9"), false); // 低于下界不行
  assert.equal(satisfiesKernelRange("1.9.9", "~1"), true); // ~1 只锁 major
  assert.equal(satisfiesKernelRange("2.0.0", "~1"), false);
  assert.equal(satisfiesKernelRange("1.4.7", "~1.4.x"), true);
});

test("版本闸门：非法区间 fail-closed（写错区间不等于放行）", () => {
  for (const bad of ["", "   ", "abc", ">=abc", "1.2.3.4", "1.x.2", ">=1.0.0 || <0.5.0", "1.0.0 - 2.0.0", ">=1.0.0 <", ">>1.0.0", "~>1.2.3", "v1.2.3"]) {
    assert.equal(satisfiesKernelRange("0.0.3", bad), false, `区间 "${bad}" 应 fail-closed`);
  }
  // 内核版本本身非法 / 带通配 → false
  assert.equal(satisfiesKernelRange("abc", ">=0.0.1"), false);
  assert.equal(satisfiesKernelRange("1.x.0", "*"), false);
  // 预发布/构建后缀忽略（只比数值）
  assert.equal(satisfiesKernelRange("0.0.3", ">=0.0.1-beta"), true);
  assert.equal(satisfiesKernelRange("0.0.3+build.5", ">=0.0.1"), true);
});

test("KERNEL_VERSION 与 package.json 同步；模板区间 >=0.0.1 在当前内核下必须满足", () => {
  // 同步守卫：发版 bump package.json 而忘了改 KERNEL_VERSION（或反之）这里会红
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf-8"));
  assert.equal(KERNEL_VERSION, pkg.version, "KERNEL_VERSION 必须与 package.json version 同步");
  // 关键安全（#25/F11）：七个模板的 engines.kernel 都是 ">=0.0.1"，接闸后绝不能误禁
  assert.equal(satisfiesKernelRange(KERNEL_VERSION, ">=0.0.1"), true);
  assert.equal(satisfiesKernelRange(KERNEL_VERSION, "^0.0.1"), true); // 能力目录预置同款
});

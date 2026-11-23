/**
 * 插件生命周期与显示一致性（F8 / #25，2026-11-23）：
 *  - F8：更新换文件前后钩子（beforeSwap 停运行时 → 换文件 → afterSwap 恢复），顺序与透传；
 *  - #25：四档 loadable 全 true（L2/U 不再被误报「该档加载器还没接」）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const jiti = createJiti(import.meta.url);
const { updatePluginFromDir } = await jiti.import("../src/main/plugin-versions.ts", { default: true });
const { importPluginPackage } = await jiti.import("../src/main/plugin-package.ts", { default: true });
const { PluginHost } = await import("../dist/main/plugin-host.js");

const tmp = (p = "lynn-lc-") => fs.mkdtempSync(path.join(os.tmpdir(), p));
function makePlugin(dir, id, version) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({
    id, name: id, version, apiVersion: 1, tier: "L0", engines: { kernel: ">=0.0.1" }, contributes: { langs: ["lang.json"] },
  }), "utf-8");
  fs.writeFileSync(path.join(dir, "lang.json"), JSON.stringify({ lang: "zh", strings: { "x.y": version } }), "utf-8");
  return dir;
}

test("F8：更新按 beforeSwap → 换文件 → afterSwap 顺序，钩子收到插件 id", () => {
  const data = tmp("data-");
  const id = "lynn.demo.upd";
  const v1 = makePlugin(path.join(tmp(), "v1"), id, "1.0.0");
  assert.equal(importPluginPackage(v1, data).ok, true);
  const v2 = makePlugin(path.join(tmp(), "v2"), id, "2.0.0");
  const calls = [];
  const r = updatePluginFromDir(data, id, v2, {
    beforeSwap: (pid) => calls.push(["before", pid]),
    afterSwap: (pid) => calls.push(["after", pid]),
  });
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(r.version, "2.0.0");
  assert.deepEqual(calls, [["before", id], ["after", id]], "先停后启，顺序与 id 正确");
  const live = JSON.parse(fs.readFileSync(path.join(data, "plugins", id, "plugin.json"), "utf-8"));
  assert.equal(live.version, "2.0.0", "文件真换成新版");
});

test("F8：importPluginPackage override 透传钩子", () => {
  const data = tmp("data-");
  const id = "lynn.demo.upd2";
  assert.equal(importPluginPackage(makePlugin(path.join(tmp(), "v1"), id, "1.0.0"), data).ok, true);
  const calls = [];
  const r = importPluginPackage(makePlugin(path.join(tmp(), "v2"), id, "2.0.0"), data, {
    override: true,
    beforeSwap: (pid) => calls.push(["before", pid]),
    afterSwap: (pid) => calls.push(["after", pid]),
  });
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.deepEqual(calls, [["before", id], ["after", id]]);
});

test("#25：四档模板 loadable 全 true（L2/U 不再误报加载器未接）", () => {
  const data = tmp("data-");
  const pluginsDir = path.join(data, "plugins");
  fs.mkdirSync(pluginsDir, { recursive: true });
  for (const tpl of ["tool-l1", "mcp-l2", "ui-u", "lang-l0"]) {
    const src = path.join(repo, "plugins", "_templates", tpl);
    const manifest = JSON.parse(fs.readFileSync(path.join(src, "plugin.json"), "utf-8"));
    fs.cpSync(src, path.join(pluginsDir, manifest.id), { recursive: true });
  }
  const scanned = new PluginHost(data).scan();
  assert.deepEqual(scanned.errors, [], scanned.errors.join("；"));
  const byTier = {};
  for (const p of scanned.plugins) byTier[p.tier] = p.loadable;
  assert.equal(byTier["L0"], true, "L0 loadable");
  assert.equal(byTier["L1"], true, "L1 loadable");
  assert.equal(byTier["L2"], true, "L2 loadable（旧值误报 false）");
  assert.equal(byTier["U"], true, "U loadable（旧值误报 false）");
});

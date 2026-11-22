/**
 * U 档协议守卫（P1-#13/#25，2026-11-22）：
 *  ① resolvePluginFile 私有区黑名单——state/ 可能躺着凭据碎片，请求路径与 realpath 后都查；
 *  ② 插件文档 CSP 常量禁外联（connect-src 'none'）——SVG/XHTML 经响应头下发同一份策略，
 *     堵「iframe 自导航到无 CSP 的 SVG 再 fetch 外泄」的文档类型差异链。
 * 协议 handler 的启用态检查依赖 Electron protocol，本机 node 直跑测不了（CI/实机验证），
 * 这里测它依赖的纯守卫与常量。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolvePluginFile } from "../dist/main/ui-plugins.js";
import { readPluginFile, listPluginFiles } from "../dist/main/plugin-files.js";
import { PLUGIN_DOC_CSP, withPluginCsp } from "../dist/shared/plugin-url.js";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-proto-guard-"));
  fs.writeFileSync(path.join(dir, "ui.html"), "<html><head></head><body>ok</body></html>");
  fs.mkdirSync(path.join(dir, "sub"));
  fs.writeFileSync(path.join(dir, "sub", "ok.css"), "body{}");
  fs.mkdirSync(path.join(dir, "state"));
  fs.writeFileSync(path.join(dir, "state", "secret.json"), JSON.stringify({ apiKey: "sk-***" }));
  fs.mkdirSync(path.join(dir, ".versions"));
  fs.writeFileSync(path.join(dir, ".versions", "old.html"), "<html>old</html>");
  fs.mkdirSync(path.join(dir, "node_modules"));
  fs.writeFileSync(path.join(dir, "node_modules", "x.js"), "module.exports={}");
  return dir;
}

test("resolvePluginFile：正常文件放行，私有区（state/.versions/node_modules）一律拒", () => {
  const dir = fixture();
  try {
    assert.ok(resolvePluginFile(dir, "ui.html"), "正常入口要放行");
    assert.ok(resolvePluginFile(dir, "sub/ok.css"), "子目录资源要放行");
    assert.equal(resolvePluginFile(dir, "state/secret.json"), null, "state/ 凭据碎片绝不能 served");
    assert.equal(resolvePluginFile(dir, ".versions/old.html"), null, "历史版本不 served");
    assert.equal(resolvePluginFile(dir, "node_modules/x.js"), null, "依赖不 served");
    assert.equal(resolvePluginFile(dir, "sub/../state/secret.json"), null, "规范化后拐进 state/ 也拒");
    assert.equal(resolvePluginFile(dir, "../outside"), null, "目录外照旧拒");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("readPluginFile/listPluginFiles：state/ 读不到也列不出（与协议同口径）", () => {
  const dir = fixture();
  try {
    const r = readPluginFile(dir, "state/secret.json");
    assert.equal(r.ok, false, "详情页也不能读 state/ 凭据");
    const list = listPluginFiles(dir);
    assert.ok(!list.files.some((f) => f.path.startsWith("state/")), "清单不列 state/");
    assert.ok(list.files.some((f) => f.path === "ui.html"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("插件文档 CSP：禁外联纪律不变，meta 注入在脚本之前", () => {
  assert.match(PLUGIN_DOC_CSP, /connect-src 'none'/, "fetch/XHR/WebSocket 全灭");
  assert.match(PLUGIN_DOC_CSP, /default-src 'none'/);
  const html = withPluginCsp("<html><head><script>evil()</script></head></html>");
  assert.ok(html.indexOf("Content-Security-Policy") < html.indexOf("evil()"), "CSP 必须在任何脚本之前");
});

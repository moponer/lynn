/**
 * U 插件 iframe 文档的协议与 CSP（2026-11-20）。
 *
 * 背景：插件界面原来以 srcDoc 塞进 iframe，而 srcdoc 是 local scheme，
 * 继承宿主 CSP（script-src 'self'）——插件里的内联脚本被整段拦掉，
 * 工作台"点按钮没反应"。改为 lynn-plugin:// 文档后守三件事：
 *  ① scan 出来的插件带协议地址（渲染层 iframe 用它，不再用 srcdoc）；
 *  ② 注入的 CSP 必须在任何 <script> 之前，且仍然禁外联；
 *  ③ 协议不能变成读任意文件的通道：带 .. 的路径解析失败。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PLUGIN_DOC_CSP, uiPluginUrl, withPluginCsp } from "../dist/shared/plugin-url.js";
import { resolvePluginFile, scanUiPlugins } from "../dist/main/ui-plugins.js";

test("插件文档地址：每个插件一个 origin，路径分段编码", () => {
  assert.equal(uiPluginUrl("lynn.core.junk-cleaner.ui", "workbench.html"), "lynn-plugin://lynn.core.junk-cleaner.ui/workbench.html");
  assert.equal(uiPluginUrl("lynn.demo.x", "assets/a b.png"), "lynn-plugin://lynn.demo.x/assets/a%20b.png");
  // ../ 这类穿越段在生成 URL 时就被丢掉，不会再被协议层解释
  assert.equal(uiPluginUrl("lynn.demo.x", "../secret.html"), "lynn-plugin://lynn.demo.x/secret.html");
});

test("插件文档 CSP：meta 在脚本之前，且仍然禁外联、放行内联脚本", () => {
  const html = '<!doctype html><html><head><meta charset="utf-8"></head><body><script>parent.postMessage({lynn:true},"*")</script></body></html>';
  const out = withPluginCsp(html);
  const cspAt = out.indexOf("Content-Security-Policy");
  const scriptAt = out.indexOf("<script");
  assert.ok(cspAt > 0, "必须注入 CSP meta");
  assert.ok(cspAt < scriptAt, "CSP meta 必须在第一个 <script> 之前，否则不生效");
  assert.match(PLUGIN_DOC_CSP, /script-src 'self' 'unsafe-inline'/);
  assert.match(PLUGIN_DOC_CSP, /connect-src 'none'/);
  assert.match(PLUGIN_DOC_CSP, /default-src 'none'/);
  // 没有 <head> 的文档也要能注入（放最前面）
  const bare = withPluginCsp("<p>hi</p><script>1</script>");
  assert.ok(bare.startsWith('<meta http-equiv="Content-Security-Policy"'));
  assert.ok(bare.indexOf("Content-Security-Policy") < bare.indexOf("<script"));
});

test("协议只能送插件目录里的文件：../ 与不存在的路径都解析失败", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-plugin-file-"));
  const dir = path.join(root, "lynn.demo.x");
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "ui.html"), "<p>hi</p>");
  fs.writeFileSync(path.join(dir, "assets", "a.css"), "body{}");
  fs.writeFileSync(path.join(root, "outside.txt"), "secret");

  assert.equal(resolvePluginFile(dir, "ui.html"), fs.realpathSync(path.join(dir, "ui.html")));
  assert.equal(resolvePluginFile(dir, "assets/a.css"), fs.realpathSync(path.join(dir, "assets", "a.css")));
  assert.equal(resolvePluginFile(dir, "../outside.txt"), null, "不许跳出插件目录");
  assert.equal(resolvePluginFile(dir, "assets/../../outside.txt"), null);
  assert.equal(resolvePluginFile(dir, "missing.html"), null);
  assert.equal(resolvePluginFile(dir, "."), null, "目录不算文件");
});

test("scan 出来的工作台插件带 lynn-plugin:// 地址（渲染层据此放弃 srcDoc）", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lynn-ui-scan-"));
  fs.mkdirSync(path.join(root, "plugins"), { recursive: true });
  fs.cpSync(path.resolve("plugins/junk-cleaner-ui"), path.join(root, "plugins", "junk-cleaner-ui"), { recursive: true });

  const r = scanUiPlugins(root);
  assert.deepEqual(r.errors, []);
  const p = r.plugins.find((x) => x.manifest.id === "lynn.core.junk-cleaner.ui");
  assert.ok(p, "工作台插件要被扫描到");
  assert.equal(p.manifest.workbench?.url, "lynn-plugin://lynn.core.junk-cleaner.ui/workbench.html");
  assert.equal(typeof p.manifest.workbench?.html, "string", "html 兜底通道要保留");
});

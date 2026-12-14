// web_search：DuckDuckGo HTML 结果页解析（纯函数，无需网络/浏览器）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDuckDuckGoHtml } from "../dist/main/browser.js";

test("parseDuckDuckGoHtml：解析出标题/URL/摘要", () => {
  const sample = [
    "1.",
    "How to fix electron-builder missing exe",
    "常见原因是没有配置 target 或 build 失败，检查 build 日志。",
    "https://example.com/fix-electron",
    "",
    "2.",
    "Electron builder not producing exe - Stack Overflow",
    "回答：在 package.json 加 win.target=n 或检查 nsis 依赖。",
    "https://stackoverflow.com/q/123",
  ].join("\n");
  const hits = parseDuckDuckGoHtml(sample);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].title, "How to fix electron-builder missing exe");
  assert.equal(hits[0].url, "https://example.com/fix-electron");
  assert.match(hits[0].snippet, /target|日志/);
  assert.equal(hits[1].url, "https://stackoverflow.com/q/123");
});

test("parseDuckDuckGoHtml：www. 前缀补 https，面包屑行不进摘要", () => {
  const sample = ["1.", "某个结果", "› 站点 › 分类", "www.example.org/page"].join("\n");
  const hits = parseDuckDuckGoHtml(sample);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].url, "https://www.example.org/page");
  assert.doesNotMatch(hits[0].snippet, /›/);
});

test("parseDuckDuckGoHtml：limit 生效，空输入返回空", () => {
  const sample = ["1.", "A", "https://a.com", "2.", "B", "https://b.com", "3.", "C", "https://c.com"].join("\n");
  assert.equal(parseDuckDuckGoHtml(sample, 2).length, 2);
  assert.deepEqual(parseDuckDuckGoHtml(""), []);
});

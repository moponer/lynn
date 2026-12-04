import { test } from "node:test";
import assert from "node:assert/strict";
import { linkifyMentions } from "../dist/shared/mention-link.js";
import { nudgeLine } from "../dist/main/nudge-copy.js";

/**
 * 对话流分层（2026-11-27 用户真机反馈）：
 *  - @某人 要用主色标出来（走 mention: 链接，不开 HTML 注入）
 *  - 「补了一句（下一轮生效）：<一整段命令>」这种系统腔 + 技术原文不该进气泡
 */

test("linkifyMentions：把 @名字 改成 mention 链接", () => {
  assert.equal(linkifyMentions("交给 @林工 处理"), "交给 [@林工](mention:%E6%9E%97%E5%B7%A5) 处理");
});

test("linkifyMentions：代码块与行内代码不动（不能改坏命令）", () => {
  const fenced = ["```", "node -e \"ping @someone\"", "```"].join("\n");
  assert.equal(linkifyMentions(fenced), fenced);
  const inline = "看 `@notamention` 这个写法";
  assert.equal(linkifyMentions(inline), inline);
});

test("linkifyMentions：邮箱/路径里的 @ 不认", () => {
  assert.equal(linkifyMentions("发到 a@b.com"), "发到 a@b.com");
  assert.equal(linkifyMentions("路径 user@host"), "路径 user@host");
});

test("linkifyMentions：没有 @ 时原样返回（零开销）", () => {
  const s = "一句普通的话";
  assert.equal(linkifyMentions(s), s);
});

test("nudgeLine：技术指令不把原文倒进气泡，只说一句人话", () => {
  const line = nudgeLine({
    member: "办公文档工程师",
    text: "$z=[System.IO.Compression.ZipFile]::Open('F:\\office-test2\\周报-旧版.docx','Update')",
    mode: "nudge",
    byUser: false,
  });
  assert.ok(!line.includes("[System."), "命令原文不能进气泡：" + line);
  assert.ok(!line.includes("下一轮生效"), "系统腔不能进气泡：" + line);
  // 2026-12-04：@ 已指明对象，正文不许再重复人名
  assert.ok(!line.includes("办公文档工程师"), "正文不该重复人名（@ 已指明）：" + line);
  assert.ok(line.length < 60, "应当是一句短话：" + line.length);
});

test("nudgeLine：普通人话取第一句，带引号", () => {
  const line = nudgeLine({
    member: "林工",
    text: "别重新调研，直接把已有证据落进报告。后面还有别的。",
    mode: "nudge",
    byUser: false,
  });
  assert.ok(!line.includes("林工"), "正文不该重复人名（@ 已指明）：" + line);
  assert.match(line, /别重新调研/);
  assert.ok(!line.includes("后面还有别的"), "只取第一句");
});

test("nudgeLine：用户转达与回话分开说", () => {
  const byUser = nudgeLine({ member: "林工", text: "快点收尾。", mode: "nudge", byUser: true });
  assert.match(byUser, /转达/);
  const reply = nudgeLine({ member: "林工", text: "先读一遍再改。", mode: "reply", byUser: false });
  assert.match(reply, /回复/);
  assert.ok(!reply.includes("林工"), "正文不该重复人名：" + reply);
});

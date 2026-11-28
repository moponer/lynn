// 视觉通道（2026-11-28）：用户贴的图必须真的发给模型，而不是只写一行路径。
//
// 事故背景：attachments 把图落盘后在正文里写「已保存到 X（如具备读图能力，可用 read_file 查看）」——
// 模型没有读图工具，这句话等于没说；成员拍完截图同样只拿到路径，界面其实"看不见"。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildTurnAttachments } from "../dist/main/attachments.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lynn-vision-"));
// 1x1 PNG
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("图片随附：正文里说明 + 图片本体作为 imageParts 交出去", () => {
  const dir = tmp();
  const r = buildTurnAttachments(dir, dir, "看这张图", {
    images: [{ name: "界面.png", data: `data:image/png;base64,${PNG}` }],
  });
  assert.equal(r.errors.length, 0, "不该有错误：" + r.errors.join("；"));
  assert.equal(r.imageParts.length, 1, "要把图片本体带上");
  assert.match(r.imageParts[0].dataUrl, /^data:image\/png;base64,/);
  assert.match(r.fullText, /图片 界面\.png/, "正文里仍要有一句说明");
  assert.ok(r.savedImages.length === 1, "原图也落盘（可追溯）");
});

test("图片超过上限：如实报错，不静默吞", () => {
  const dir = tmp();
  const big = `data:image/png;base64,${Buffer.alloc(9 * 1024 * 1024).toString("base64")}`;
  const r = buildTurnAttachments(dir, dir, "大图", { images: [{ name: "大.png", data: big }] });
  assert.equal(r.imageParts.length, 0);
  assert.ok(r.errors.some((e) => /8MB/.test(e)), "要说明为什么没带上：" + r.errors.join("；"));
});

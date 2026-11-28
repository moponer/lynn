// 视觉能力探测（2026-11-28 用户口径：不支持识图的模型**直接报出拒绝**）。
//
// 关键约束：探测结果要缓存（每个模型只探一次）；探测失败要按"不支持"处理，
// 宁可不发图，也不要让端点因为 image_url 报 400。
import { test } from "node:test";
import assert from "node:assert/strict";
import { modelSeesImages, rememberVision, _clearVisionCache } from "../dist/main/vision-capability.js";

function stubFetch(impl) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: init?.body });
    return impl(url, init);
  };
  return calls;
}

const okRes = () => ({ ok: true, status: 200, text: async () => '{"choices":[{"message":{"content":"红"}}]}' });
const errRes = () => ({ ok: false, status: 400, text: async () => '{"error":{"message":"image not supported"}}' });

test("模型接受图片 → 判定有视觉，且只探一次", async () => {
  _clearVisionCache();
  const calls = stubFetch(okRes);
  const a = await modelSeesImages({ baseUrl: "http://x/v1", apiKey: "k", model: "m-vision" });
  const b = await modelSeesImages({ baseUrl: "http://x/v1", apiKey: "k", model: "m-vision" });
  assert.equal(a, true);
  assert.equal(b, true);
  assert.equal(calls.length, 1, "第二次要走缓存，不能每轮都探");
});

test("端点拒绝图片 → 判定无视觉（由调用方拦下图并如实说）", async () => {
  _clearVisionCache();
  stubFetch(errRes);
  const sees = await modelSeesImages({ baseUrl: "http://x/v1", apiKey: "k", model: "m-text" });
  assert.equal(sees, false);
});

test("探测本身失败（网络/超时）→ 按无视觉处理", async () => {
  _clearVisionCache();
  stubFetch(() => {
    throw new Error("boom");
  });
  const sees = await modelSeesImages({ baseUrl: "http://x/v1", apiKey: "k", model: "m-offline" });
  assert.equal(sees, false);
});

test("显式声明可跳过探测", async () => {
  _clearVisionCache();
  rememberVision("http://x/v1", "m-declared", true);
  const calls = stubFetch(okRes);
  const sees = await modelSeesImages({ baseUrl: "http://x/v1", apiKey: "k", model: "m-declared" });
  assert.equal(sees, true);
  assert.equal(calls.length, 0, "声明过就别再发探测请求");
});

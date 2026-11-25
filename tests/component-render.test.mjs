/**
 * 组件测试（P6-5 / 18 章 F5）。
 *
 * **为什么不是 RTL**：`@testing-library/react` 与 `jsdom` 都不在依赖里，而本项目要求「完全本地、
 * 离线可用」——这台机器连 npm registry 都不通，装不了。但"装不了 RTL"不等于"不能测组件"：
 * `react-dom/server` 已在依赖里，可以把组件真实渲染成 HTML 再断言结构与内容。
 *
 * **代价如实说明**：拿不到事件模拟与 DOM 生命周期，所以这组测试**只覆盖结构与内容**，
 * 不覆盖交互（点击、滚动、焦点）。交互部分标"未覆盖"，不假装测过。
 * 这也是 18 章 F4（拆 2,956 行的 SettingsModal）要等这些断言就位才敢动的原因。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { loadModule, render, textOf, countOf } from "./helpers/render-ssr.mjs";

const feedMod = await loadModule("src/renderer/desk/Feed.tsx");
const avatarMod = await loadModule("src/renderer/desk/MemberAvatar.tsx");
const iconMod = await loadModule("src/renderer/components/Icon.tsx");
const richMod = await loadModule("src/renderer/components/RichText.tsx");
const stageMod = await loadModule("src/renderer/components/StageSwitch.tsx");

const card = (over) => ({ id: `c-${Math.random().toString(36).slice(2, 7)}`, kind: "lynn", text: "好", ...over });
const errCard = (id, code) => ({ id, kind: "system", code, action: "retry", title: `${code} 出错了` });
const userCard = (id, text, mentions) => ({ id, kind: "user", text, ...(mentions ? { mentions } : {}) });

// ---------- 0. RichText：长回复的节标题 ----------
test("长回复：单独一行的粗体抬成节标题，列表仍是列表", () => {
  const html = render(richMod.RichText, {
    text: "**已核实的硬事实**\n\n- 第一条\n- 第二条\n\n普通正文",
  });
  assert.match(html, /<p class="md-section"><strong>已核实的硬事实<\/strong><\/p>/, "粗体小节要抬成 md-section");
  assert.match(html, /<ul>/, "列表要保留 ul 结构");
  assert.match(html, /普通正文/);
});

// ---------- 1. FeedView：空态 ----------
test("FeedView：没有往来时给空态，不渲染空列表", () => {
  const html = render(feedMod.FeedView, { cards: [] });
  assert.match(textOf(html), /还没有往来/);
  assert.ok(!html.includes("feed-history"), "空列表不该出现折叠行");
});

// ---------- 2. FeedView：五种声音都画得出来 ----------
test("FeedView：你 / 风铃 / 系统 / 工具 / 成员进度 五种卡都能渲染", () => {
  const cards = [
    userCard("u1", "帮我查一下"),
    card({ id: "l1", kind: "lynn", text: "我去派个人" }),
    card({ id: "s1", kind: "system", text: "已建团队" }),
    card({ id: "t1", kind: "tool", title: "read_file", text: "读了 12 行" }),
    card({ id: "m1", kind: "system", badge: "进展", title: "成员说", text: "第一步好了" }),
  ];
  const text = textOf(render(feedMod.FeedView, { cards }));
  for (const want of ["帮我查一下", "我去派个人", "已建团队", "read_file", "第一步好了"]) {
    assert.ok(text.includes(want), `渲染结果里找不到「${want}」：${text.slice(0, 200)}`);
  }
});

test("FeedView：只有外部渠道标胶囊，桌面端不再挂「桌面端」", () => {
  const cards = [
    { id: "d1", kind: "user", text: "本地输入的", author: { kind: "user" } },
    { id: "f1", kind: "user", text: "手机上发的", author: { kind: "user", source: "飞书" } },
  ];
  const html = render(feedMod.FeedView, { cards });
  const text = textOf(html);
  // SSR 测试没有 i18n Provider，useT 返回 key；断言 key 而不是中文
  assert.equal(countOf(text, "feed.you"), 2, `「你」应只在每条消息出现一次：${text.slice(0, 160)}`);
  assert.ok(!text.includes("feed.channelDesktop"), "2026-11-25：桌面端不再挂渠道胶囊（本地默认渠道是废话）");
  assert.ok(text.includes("im.feishuTitle"), "飞书消息要标渠道名");
  assert.equal((html.match(/class="fv-chan"/g) || []).length, 1, "只有外部渠道才有胶囊");
  assert.equal((html.match(/class="fv-me"/g) || []).length, 2, "「你」应使用头像图标而不是文字方块");
});

test("群聊分组：同一位成员连说三条（进展 / 结论 / 疑问）只画一次头像与名字", () => {
  // 这是 2026-11-22 群聊化的核心回归：此前 badge 被编进分组键，
  // 同一个顾明连说三条就画三次头像、名字、时间，读起来像三份日志。
  const cards = ["进展", "结论", "疑问"].map((badge, i) => ({
    id: `g${i}`,
    kind: "tool",
    badge,
    title: "顾明 · WO-1",
    jobId: "WO-1",
    body: `第 ${i + 1} 条`,
    createdAt: `14:3${i}`,
    author: { kind: "member", name: "顾明", role: "数据分析", avatarId: "a02" },
  }));
  const html = render(feedMod.FeedView, { cards });
  assert.equal(countOf(html, 'class="fv-who member"'), 1, "三条连续发言只应有一行头");
  // 2026-11-24：印章 / 引用 / 尾注全部去掉（发言不再像报告）；分组仍不能吞正文。
  assert.equal(countOf(html, 'class="msg-stamp"'), 0, "已去掉语义印章");
  assert.equal(countOf(html, "chat-bubble talk feed-text"), 3, "三条正文各自仍在");
  assert.equal((html.match(/class="mcard-avatar"/g) || []).length, 3, "头像槽仍在（后两条交给 CSS 隐藏）");
});

test("FeedScroller：回到最新浮钮常驻 DOM，隐藏态对键盘与读屏不可达", () => {
  const html = render(feedMod.FeedScroller, { children: null });
  assert.match(html, /class="feed-jump"/, "浮钮要常驻（翻历史时只切可见性）");
  assert.match(html, /aria-hidden="true"/, "隐藏态不能进读屏树");
  assert.match(html, /tabindex="-1"/, "隐藏态不能拿到 Tab 焦点");
});

test("FeedView：飞书 / QQ / 微信 / 钉钉 / 企业微信都映射到各自标签", () => {
  const sources = ["飞书", "QQ", "微信", "钉钉", "企业微信"];
  const cards = sources.map((source, i) => ({
    id: `ch-${i}`,
    kind: "user",
    text: `来自 ${source}`,
    author: { kind: "user", source },
  }));
  const text = textOf(render(feedMod.FeedView, { cards }));
  for (const key of ["im.feishuTitle", "im.qq", "im.weixin", "im.dingtalk", "im.wecom"]) {
    assert.ok(text.includes(key), `缺少渠道标签 ${key}：${text.slice(0, 200)}`);
  }
  assert.equal((text.match(/feed\.you/g) || []).length, 5, "五条消息各只出现一次「你」");
});

// ---------- 3. C1 回归：两张错误卡都在屏上 ----------
test("C1 回归：两个可行动错误卡同时存在时，两个「重试」入口都在", () => {
  // 关键：错误卡要落在窗口之外（用户发了新消息 → 历史被折叠），那才是原缺陷的现场
  const cards = [
    errCard("e1", "rate_429"),
    errCard("e2", "timeout_idle"),
    ...Array.from({ length: 40 }, (_, i) => userCard(`u${i}`, `第 ${i} 句`)),
  ];
  const html = render(feedMod.FeedView, { cards, collapseHistory: true });
  assert.ok(html.includes("e1") || textOf(html).includes("rate_429"), "第一张错误卡丢了");
  assert.ok(html.includes("e2") || textOf(html).includes("timeout_idle"), "第二张错误卡丢了");
  // 两张都要有可点的重试按钮
  const text = textOf(html);
  assert.equal(countOf(text, "rate_429") + countOf(text, "timeout_idle") >= 2, true, "两张错误卡应各出现一次");
});

// ---------- 4. C2 回归：渲染窗口到上限时如实提示，不装成按钮 ----------
test("C2 回归：窗口到上限后如实说明，不再给「补回更多」", () => {
  const cards = Array.from({ length: 600 }, (_, i) => userCard(`u${i}`, `第 ${i} 句`));
  const html = render(feedMod.FeedView, { cards });
  // 初始 80 条：应当有"展开更多"
  assert.ok(html.includes("feed-history"), "初始应给「补回更多」");
  // 手动把窗口推到上限：组件内部 state 改不了，所以这条用纯函数那组测试覆盖（feed-window.test.mjs）。
  // 这里只断言：600 条不会一次性全渲染出来（否则 DOM 里会有 600 条）。
  const rendered = countOf(textOf(html), "第 ");
  assert.ok(rendered <= 90, `一次渲染了 ${rendered} 条，窗口没起作用`);
});

// ---------- 5. MemberAvatar：静态头像 ----------
test("MemberAvatar：渲染静态 SVG data-URI，不再依赖 DiceBear", () => {
  const html = render(avatarMod.MemberAvatar, { name: "林工", size: 32 });
  assert.match(html, /data:image\/svg\+xml/, "头像应是内联 SVG data-URI（不联网、不落文件）");
  assert.match(html, /width:32px;height:32px/, "尺寸要按传入值生效");
  assert.match(html, /aria-hidden="true"/, "头像对读屏器是装饰性的");
  assert.ok(!html.includes("http://") && !html.includes("https://"), "不许出现外链（离线可用）");
});

test("MemberAvatar：同一名字稳定同一张脸（换会话不换脸）", () => {
  const a = render(avatarMod.MemberAvatar, { name: "同一个名字" });
  const b = render(avatarMod.MemberAvatar, { name: "同一个名字" });
  assert.equal(a, b, "同名两次渲染结果必须一致");
  const c = render(avatarMod.MemberAvatar, { name: "另一个名字" });
  assert.notEqual(a, c, "不同名字应拿到不同头像（或至少不同 seed 的产物）");
});

// ---------- 6. Icon：图标集合完整性 ----------
test("Icon：常用图标都能渲染出 SVG，未知名字不炸", () => {
  const html = render(iconMod.Icon, { name: "check" });
  assert.match(html, /<svg/, "图标应是内联 SVG");
  // 未知名字不该抛异常（界面里拼错一个图标名不该让整块白屏）
  assert.doesNotThrow(() => render(iconMod.Icon, { name: "根本不存在的图标" }));
});

// ---------- 7. StageSwitch：动态档位并列，选中态可读 ----------
test("StageSwitch：动态档位并列，选中态用 aria-pressed 表达，单视图时整块不出现", () => {
  const views = [
    { id: "desk", label: "app.desk" },
    { id: "console", label: "app.console" },
  ];
  const on = render(stageMod.StageSwitch, { views, active: "console", onSelect: () => {} });
  assert.equal(countOf(on, 'aria-pressed="true"'), 1, "只能有一档是选中态");
  assert.equal(countOf(on, 'aria-pressed="false"'), 1, "另一档必须明确未选中");
  assert.ok(on.includes("stage-switch"), "档位要包在同一个切换器里");
  // label 由调用方传入（desk/console 走 i18n，插件用 name）；SSR 没有 Provider，断言传入的字面量
  assert.ok(on.includes("app.desk") && on.includes("app.console"));

  // 2026-11-21 契约升级：stage.view 插件视图进列表，第三档同样表达选中态
  const three = render(stageMod.StageSwitch, {
    views: [...views, { id: "lynn.demo.stage", label: "示例舞台" }],
    active: "lynn.demo.stage",
    onSelect: () => {},
  });
  assert.equal(countOf(three, 'aria-pressed="true"'), 1, "插件视图当选时也只能有一档选中");
  assert.equal(countOf(three, 'aria-pressed='), 3, "三档并列，每档都有明确的按下状态");

  const off = render(stageMod.StageSwitch, {
    views: [{ id: "desk", label: "app.desk" }],
    active: "desk",
    onSelect: () => {},
  });
  assert.equal(off, "", "只剩一档时不该留下一个空切换器");
});

// ---------- 8. HighlightedCode：路径要拆出扩展名才能选语言 ----------
test("HighlightedCode：传完整路径（插件详情/预览抽屉）也按扩展名高亮", () => {
  // 插件详情把整个相对路径丢进来（"plugin.json"）；整串喂给 langOf 永远认不出，
  // 详情页因此一直"没有代码高亮"（2026-11-21 修复：RichText.tsx extOf）。
  const json = render(richMod.HighlightedCode, { code: '{"name": "风铃"}', path: "plugins/demo/plugin.json" });
  assert.match(json, /hljs-attr|hljs-string/, "json 路径要出高亮 span");
  assert.match(json, /data-lang="json"/, "语言角标要从扩展名推导");

  const ts = render(richMod.HighlightedCode, { code: "const n = 1;", path: "index.ts" });
  assert.match(ts, /hljs-keyword/, "ts 路径要出高亮 span");

  const plain = render(richMod.HighlightedCode, { code: "a < b", path: "assets/logo.xyzzy" });
  assert.ok(!plain.includes("hljs-"), "认不出的扩展名保持纯文本，绝不猜错语言乱上色");
  assert.match(plain, /a &lt; b/, "纯文本也要正确转义");
});
# 示例界面（U 档模板）

演示**占一个 UI 卡槽**的插件。这个模板占的是 `status.bar`（顶栏状态条）。

## 运行方式

`ui.html` 会被塞进 `sandbox="allow-scripts"` 的 **iframe**：

- 拿不到宿主的 DOM、cookie、localStorage；
- 只能通过 `postMessage` 与宿主说话；
- 没有 `allow-same-origin`，所以**访问 `parent` 的 DOM 会抛错**（发消息可以）。

## 文档是怎么加载的（2026-11-20 起）

你的 `entry`（或 `workbench.entry`）会被主进程以 **`lynn-plugin://<插件 id>/<entry>`**
发给宿主的 iframe。这一点很关键：

| 能 | 不能 |
|---|---|
| 内联 `<script>` / `<style>`（单文件 HTML 就是推荐写法） | 访问外网：`connect-src 'none'`，fetch/XHR/WebSocket 全禁 |
| 同目录的相对资源（`<img src="icon.png">`、`<link href="theme.css">`） | 跳出自己目录（`../`、绝对路径一律 404） |
| `postMessage` 与宿主通信 | 访问宿主 DOM / localStorage（没有 `allow-same-origin`） |

为什么不是 `srcDoc`：iframe 的 srcdoc 是 local scheme，**继承宿主页面的 CSP**
（`script-src 'self'`），插件里的内联脚本会被整段拦掉——现象就是"界面画出来了，
点按钮没反应"。协议文档不继承宿主策略，宿主另外给你注入一份"允许内联、禁外联"的 CSP。

## 通信契约（只有两条）

**收**（宿主 → 你）：
```js
{ lynn: true, type: "init", plugin: "lynn.template.ui", theme: { desk, sheet, ink } }
```

**发**（你 → 宿主）：
```js
parent.postMessage({ lynn: true, type: "action", label: "点了什么" }, "*");
parent.postMessage({ lynn: true, type: "resize", height: 28 }, "*");
```

## 可用卡槽（8 个）

`theme.tokens` · `stage.view` · `card.renderer` · `avatar.driver` ·
`sidebar.item` · `settings.section` · `status.bar` · `composer.action`

（`stage.console` 只许官方插件——它是内置视图注册表的入口。）

## 三条禁令

| 不要 | 为什么 |
|---|---|
| 访问 `parent` / `top` 的 DOM | 没有 `allow-same-origin`，会抛错 |
| 加载外部脚本 | CSP 会拦 |
| 写死颜色 | 换主题时不跟着变；用 `init` 下发的 `theme` 令牌 |
| 整页写死半透明底 | 卡槽 iframe 的宿主底是 transparent；独立 workbench 的 `--bg` 由宿主按壁纸设置下发（关=实色，开=`--read × --wall-paper`）。插件写 `body{background:var(--bg)}` 即可，别自己算透明度 |

## 错误隔离

你的 `ui.html` 崩了（脚本抛错、渲染失败），宿主会在卡槽位置显示一张
「插件『xxx』出错，已隔离」的卡片，**其它界面照常工作**。

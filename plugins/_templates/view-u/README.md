# 示例舞台视图（U 档模板 · stage.view）

演示**占 `stage.view` 卡槽**的插件：你的 HTML 铺满整屏主舞台，
在顶栏视图切换器里与「任务台 / 全景台」并列，是一个真正改界面的 UI 插件
（2026-11-21 契约升级做实——此前这个卡槽只承诺、未实现）。

## 装上后长什么样

- 顶栏切换器多一档「示例舞台视图（模板）」，点它 → 你的 `index.html` 铺满主区；
- `desk` 快照与内核事件由宿主推给你，与任务台、全景台**同一份只读数据**；
- 禁用插件 → 切换器里这一档消失，本地旧选择自动回落任务台。

## manifest 要点

```json
{
  "tier": "U",
  "entry": "index.html",
  "contributes": { "slots": ["stage.view"] }
}
```

- `stage.view` 是 M0 冻结白名单里的 8 个卡槽之一，第三方可注册；
- `sandbox` 不用写：主进程对磁盘第三方 U 档**强制** `sandbox: true`
  （校验器还要求占 stage.view 必须 sandbox=true——它只有 iframe 一种呈现，
  要宿主内置组件请走 `stage.console`，那是官方专属卡槽）；
- `entry` 必须是插件目录内的 `.html`，会被主进程以 `lynn-plugin://<id>/<entry>`
  下发给 iframe（不继承宿主 CSP，内联脚本能跑；外联照禁）。

## 数据桥契约（只有四条消息，全部带 `lynn:true` 与 `plugin` id）

**收**（宿主 → 你）：

| type | 载荷 | 说明 |
|---|---|---|
| `stage-init` | `theme` | 主题令牌整表；主题变化时重发，你据此重涂画布 |
| `stage-snapshot` | `desk` | Desk 模型整帧（宿主 150ms 合并，结构化克隆直传） |
| `stage-event` | `ev` | 内核事件原样转发（流式补字等未落快照的增量靠它保实时） |
| `stage-action-result` | `requestId` + `ok/value/error` | 你发的动作回执，一一对应 |

**发**（你 → 宿主）：

| type | 说明 |
|---|---|
| `stage-ready` | 脚本就绪；宿主立刻补发一次 init + 快照（幂等，晚启动的脚本靠它补数据） |
| `stage-exit` | 请求退回任务台。**整屏视图必须自备退出钮**——切换器随 Desk 卸载，没有这条用户会被困在整屏里 |
| `stage-action` | 请求执行**已申报**的动作：`{ action, requestId, params }` |

## 功能通道（stage-action，申报制）

manifest 里 `contributes.actions` 逐项申报（安装时展示给用户，与 L1 permissions 同一哲学）：

```json
"contributes": { "slots": ["stage.view"], "actions": ["send"] }
```

已开放的动作（`src/shared/stage-bridge.ts` 注册表，冻结在测试里）：

| action | 目标 RPC | params |
|---|---|---|
| `send` | `feed.send` | `{ text, mode?: "queue"\|"steer" }` |
| `decision.resolve` | `decision.resolve` | `{ id, action: "answer"\|"start"\|"revise"\|"reject", text? }` |
| `task.decide` | `task.decide` | `{ taskId, action: "approve"\|"reject", reason? }` |
| `task.cancel` | `task.cancel` | `{ taskId }` |
| `abort` | `session.abort` | `{}` |

宿主只放行「**已申报 ∧ 在注册表里**」的动作，参数经宿主整形（trim/截断/枚举校验）才进真实 RPC；
回执按 `requestId` 一一对应。插件永远拿不到通用 RPC——注册表之外不存在写通道。

## 窗口栏与窗口控制（宿主提供，**插件不必自己写**）

从 2026-11-22 起，宿主会给每个 `stage.view` 插件在**顶部统一套一条窗框栏**：

- **可拖动标题栏**（`-webkit-app-region: drag`），双击 = 最大化/还原；
- **窗口控制按钮**（最小化 / 最大化 / 关闭），与任务台同一套 `window.control`；
- 左侧显示插件名（取自 `plugin.json` 的 `name`）。

所以插件**不需要**再自己画标题栏或最小化/最大化/关闭按钮——那是宿主默认必备的窗口能力。
你要做的是：把内容当整屏 `flex` 的一部分来排（宿主栏在上、你的 iframe 在下，高度已经扣掉栏高），
**不要**在顶部再贴一条和宿主重复的窗口按钮条。

## 模式入口与窗口栏（宿主统一提供）

- **回任务台**：由宿主统一提供，插件**不必**再自备「◂ 任务台」按钮——
  · 顶部窗框栏（见上节）与右下角常驻切换器都由宿主渲染，插件关不掉；
  · 右下角切换器随 Desk 卸载，所以住宿主来兜底，用户不会被困在整屏里。
- 布局请给**右下角留空（约 220×32）**，别把内容压在兜底切换器下面。
- 如果你确实想加自己的"返回"入口，可以发 `stage-exit`（见下表），但**不是必须**了。

`desk` 的完整字段见 `src/renderer/desk/model.ts`（`Desk` / `DeskJob` / `FeedCard`）——
工单、成员、消息流、裁决、队列、会话列表全都在，与任务台、全景台看的是同一份数据。

## 三条纪律

| 不要 | 为什么 |
|---|---|
| 指望 `window.lynn` 或通用 RPC | 数据桥**只有读没有写**；派单/裁决这类动作走工作台（workbench）模式 |
| 访问 `parent` / `top` 的 DOM | iframe sandbox 没有 `allow-same-origin`，必抛错 |
| 外联（fetch / WebSocket / 外部脚本） | CSP `connect-src 'none'`，宿主直接拦 |

## 校验

```bash
node scripts/check-plugin-package.mjs plugins/_templates/view-u
```

## 错误隔离

iframe 崩了只影响这一档视图（切回任务台即可），宿主界面照常工作。
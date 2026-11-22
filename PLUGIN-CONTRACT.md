# 风铃 UI 插件契约 v1（冻结版）

冻结日期：2026-11-02（M2-17）。**承诺：v1 冻结后一年内不删除、不改语义**（立项计划书 §5：契约一旦冻结就要兼容一年）。

## 兼容承诺

- **允许（不破坏 v1）**：新增卡槽；manifest 新增可选字段；校验器放宽（如接受新的 source 枚举）；`apiVersion` 仍为 `1` 的一切新增。
- **不允许在 v1 内做**（必须升 `apiVersion: 2` 并双轨过渡）：删除/改名卡槽；删除/改语义 manifest 必填字段；收紧已放行的校验规则导致存量插件失效；改动沙箱强制语义。
- 判定规则写进测试（`tests/contract-frozen.test.mjs`）：以下清单任何一个从代码里消失或改名，CI 直接红。

## 卡槽白名单（U 档第三方插件可注册的 8 个卡槽）

| 卡槽 | 语义 |
|---|---|
| `theme.tokens` | 主题 token 覆盖（只许声明式 Token，禁止脚本） |
| `stage.view` | 整屏主舞台视图（U 档第三方，iframe + 数据桥；2026-11-21 做实） |
| `card.renderer` | 对话卡片渲染器 |
| `avatar.driver` | 形象驱动 |
| `sidebar.item` | 台账侧栏条目 |
| `settings.section` | 设置页分区 |
| `status.bar` | 状态区读数 |
| `composer.action` | 指令台动作按钮 |

## 内置视图卡槽（v1 新增，仅官方）

| 卡槽 | 语义 | 声明要求 |
|---|---|---|
| `stage.console` | 控制台主视图（整屏舞台） | 只许 `source: "official"`；必须声明 `contributes.view`（内置注册表里的 id）；`sandbox` 必须为 `false` |

**为什么不给第三方**：这个卡槽要读会话快照、订阅内核事件、画 Canvas——全在宿主进程里，
iframe 沙箱（U 档）拿不到 `window.lynn`。所以卡槽只开「选一个内置视图」，组件永远来自
`src/renderer/console/registry.ts`，插件代码一行都不执行。第三方声明本卡槽会被 manifest
校验直接拒（`contributes.slots: "stage.console" 只许官方插件声明`），不是靠自觉。

L0 插件占本卡槽时**不读 entry、不下发 html**，只把 `view` 这个名字传给渲染层；
禁用插件 → `<Slot>` 渲染空 → 自动回落值台，不需要在本地记「当前是不是大屏」。

## stage.view：第三方整屏主舞台（2026-11-21 做实）

`stage.view` 是上面 8 个冻结卡槽之一，语义"整屏主舞台视图"自冻结日起就写在这里；
2026-11-21 之前渲染层一直没有挂载点（声明了也无处渲染）。本次**把承诺兑现**：
占 `stage.view` 的 U 档插件自带 `entry` HTML，iframe 铺满主舞台，在顶栏视图切换器里
与「任务台 / 全景台」并列。这属于 v1 允许的增量（实现已声明的卡槽语义 + 校验器新增规则），
不动卡槽名、不动必填字段、不升 `apiVersion`。

- **呈现形态只有 iframe**：谁占 `stage.view` 都必须 `sandbox: true`（校验器拦），没有
  "宿主内组件"形态——要宿主组件请走 `stage.console`（官方专属）。
- **数据桥（读）**：宿主把与任务台/全景台同一份 Desk 模型按帧推给 iframe
  （`stage-snapshot`，150ms 合并），内核事件原样转发（`stage-event`），主题令牌整表下发
  （`stage-init`）；iframe 拿不到 `window.lynn` 与通用 RPC。
- **功能通道（stage-action，申报制）**：整屏视图要对接功能，走 `stage-action` 动作申报——
  manifest `contributes.actions` 逐项申报（安装时展示给用户，与 L1 permissions 同一哲学），
  宿主只放行「**已申报 ∧ 在注册表里**」的动作，参数经宿主整形（trim/截断/枚举校验）才进
  真实 RPC。已开放：`send` → `feed.send`、`decision.resolve`、`task.decide`、
  `task.cancel`、`abort` → `session.abort`（注册表在 `src/shared/stage-bridge.ts`，
  冻结在测试里）。插件 → 宿主还有 `stage-ready`（宿主补发一次 init + 快照）。
  **注册表之外不存在写通道**——这是刻意的：申报制 + 白名单，不是"任意 RPC 透传"。
- **模式入口（必须 + 兜底）**：整屏视图**必须**自带「任务台」入口（`stage-exit`）——
  切换器随 Desk 卸载，没有它用户会被困在整屏里（2026-11-21 实测踩到后补进协议）；
  同时宿主在右下角**常驻**一枚宿主渲染的兜底切换器（插件关不掉）——插件不合规也困不住人，
  这就是"必须"能兜住的原理。插件布局给右下角留空（约 220×32）。
- **协议定义**：`src/shared/stage-bridge.ts`（消息形状 + 白名单守卫 + 动作注册表，
  node 测试直接覆盖）；模板：`plugins/_templates/view-u/`（模板即规范）。
- **禁用回落**：插件被禁用 → 切换器里这一档消失 → 本地记的旧视图 id 自动回落任务台。

## manifest 必填字段（v1）

`id`（反向域名 `lynn.<作者>.<插件名>`）、`name`、`version`、`apiVersion`（=1）、`tier`（L0/L1/L2/U）、`engines.kernel`（版本闸门，不满足则禁用并提示）。

## 沙箱与权限（v1 语义）

- U 档第三方插件**强制 iframe sandbox**（`allow-scripts` + CSP + 只许 postMessage），entry 必须是 `.html` 且不得跳出插件目录。
- L1 权限声明 `permissions`（`fs`/`net`/`proc`/`secrets`）安装时逐项展示；第三方 `proc` 默认必须 `false`；`secrets` 经内核凭据代理按需下发，插件永不直读。
- 工具权限：三种来源（内置/L1/MCP）同一道 `tool_call` 权限门禁；`allowed-tools` 只做减法。

## Windows 签名与分发说明

安装包代码签名属发布侧配置（需证书）；无签名不影响本契约的任何语义。

## 违反冻结的处理

卡槽清单 / manifest 必填字段 / 权限字段 / apiVersion 的任何破坏性改动，都会被 `tests/contract-frozen.test.mjs` 拦下——改这些之前先升 `apiVersion: 2` 并双轨。

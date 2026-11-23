# 桌面消息区视觉改造 · 方案与落地说明（项目：lynn）

日期：2026-11-23 · 岗位：桌面端消息流与会话列表前端工程师
范围：`src/renderer` 的消息流（Feed.tsx）+ 会话列表（Ledger.tsx）+ 样式（tokens.css / components.css）

---

## 1. 现状核对（已读源码确认，非猜测）

| 事实 | 位置 |
|---|---|
| 成员/风铃消息气泡类名 `.chat-bubble`，自己发的加 `.me` | `src/renderer/styles/dispatch.css:4188`、`:4204` |
| 气泡底色取自 `--sheet-3`（脏灰：浅色 `#F1F1EF`、深色 `#333333`） | `dispatch.css` 的 `.chat-bubble` 规则 + `tokens.css:27` / `:174` |
| 自己的气泡是蓝底 `--bubble-me`（浅 `#1A6FC4` / 深 `#1E5FA8`），字 `--bubble-me-ink` `#FFFFFF` | `tokens.css:43-44`、`:187-188` |
| 消息 DOM：成员 = `.feed-item.msg.talk.author-member` → `.msg-av` + `.msg-body` → `.chat-bubble.talk`（内含 `.msg-stamp` 小标签） | `Feed.tsx:862-905` |
| 系统消息 DOM：`.feed-item.system.tone-*` → `.feed-sys-line` → `.feed-sys-pill`（图标 + `.feed-sys-k` 标签 + `.feed-sys-text.md-wrap` 正文） | `Feed.tsx:810-826` |
| 工具卡 = `details.feed-item.tool`；风铃 = `.feed-item.msg.lynn`；自己 = `.feed-item.msg.me` | `Feed.tsx:753/779/919` |
| 会话列表 DOM：`.thread-line` → `button.thread-row` → `span.thread-av`（26×26，圆角 `--r-m`，底色 `--desk-3` 灰）+ `.thread-main` | `Ledger.tsx:330-375`、`dispatch.css:2989-3000` |
| 会话列表数据源 `desk.threads`，排序后 `.map((th) => …)` | `Ledger.tsx:322-330` |
| 样式表加载顺序注释：tokens → dispatch → …（`components.css` 为组件原语来源） | `src/renderer/main.tsx:14-15`、`AGENTS.md:122-123` |

**关键约束（必须知道）**：真正的气泡/消息流样式写在 `dispatch.css`，而本次授权的样式文件是 `components.css` + `tokens.css`。
处理办法：`components.css` 里用**高权重选择器**覆盖（`.feed .feed-item.msg .chat-bubble:not(.me)` = 0,5,0 > dispatch 的 0,1,0），
**不依赖样式表先后顺序**，也不越界改 `dispatch.css`。

---

## 2. 改造一：成员消息气泡底色改亮（要求 ①）

不再用灰/半透明灰叠色，改成**带靛紫调的亮面**（低饱和，避免 AGENTS.md 说的"发脏"）。

| | 改动前 | 改动后 | 其上文字色 | 对比度 |
|---|---|---|---|---|
| 浅色主题 | `--sheet-3` = `#F1F1EF`（脏灰） | `--bubble-member-bg` = **`#F4F6FD`**（亮靛紫雾面） | `--bubble-member-ink` = **`#1B1E28`** | **15.4 : 1**（过 AA 与 AAA） |
| 深色主题 | `--sheet-3` = `#333333`（脏灰） | `--bubble-member-bg` = **`#2A3046`**（靛紫雾面抬一档） | `--bubble-member-ink` = **`#E9ECF8`** | **11.1 : 1**（过 AA 与 AAA） |
| 描边 | 无 | `--bubble-member-line` = `#E1E7F8`（浅）/ `#3A4364`（深），用 `inset 0 0 0 1px` 不占布局 | — | — |
| 自己发的气泡 | `--bubble-me` `#1A6FC4` / `#1E5FA8` | **不动**（`:not(.me)` 排除） | `#FFFFFF` | 约 5.9 : 1 |

深浅两套底色都落在**低饱和、有色相**的一侧：浅色底比 `#F1F1EF` 亮，深色底比 `#333333` 亮，
字色分别用近黑与近白，明暗两套主题下都能读清，且底色与卡片 `--sheet` 有可见的层级差。

---

## 3. 改造二 + 三：会话列表图标纯色底 & 新会话自动分配（要求 ②③）

### 3.1 色板（10 色，值只存在 `tokens.css` 一处）

| # | 名称 | 底色 | 前景 | 白字对比 |
|---|---|---|---|---|
| 1 | 靛紫 indigo | `#4C4BA6` | `#FFFFFF` | 7.5 : 1 |
| 2 | 青碧 teal | `#0E7C86` | `#FFFFFF` | 5.07 : 1 |
| 3 | 琥珀 amber | `#9A6212` | `#FFFFFF` | 5.1 : 1 |
| 4 | 玫红 rose | `#B03A5B` | `#FFFFFF` | 5.9 : 1 |
| 5 | 雾蓝 mist-blue | `#3C6E9E` | `#FFFFFF` | 5.3 : 1 |
| 6 | 薰衣草 lavender | `#7A5CA8` | `#FFFFFF` | 5.4 : 1 |
| 7 | 苔绿 moss | `#3F6B45` | `#FFFFFF` | 6.3 : 1 |
| 8 | 陶土 clay | `#A3543C` | `#FFFFFF` | 5.4 : 1 |
| 9 | 梅紫 plum | `#8C3F6B` | `#FFFFFF` | 7.1 : 1 |
| 10 | 石青 slate-blue | `#37566E` | `#FFFFFF` | 8.0 : 1 |

全部过 WCAG AA（≥4.5:1）；没有纯蓝/纯黑/纯白/纯绿这类基础色。深浅主题共用同一组色值（它们在深色侧栏上同样站得住）。

### 3.2 形状与排版

沿用现有 `.thread-av`（26×26、圆角 `--r-m`、grid 居中），**只换底色与字色**，行高、间距、圆角都不动 → 不破坏现有排版。

### 3.3 分配规则（`Ledger.tsx` 模块级，纯函数 + 缓存）

1. **首选 = 会话 id 的 FNV-1a 稳定哈希 % 10** → 同一会话在任何一次渲染、任何一次启动都落同一个颜色，**不跳色**。
2. 哈希位被别人占走时，**取当前使用最少的颜色**（同数取序号小的）→ 满足"色板用尽时先复用最少使用的颜色"。
3. 本次运行内已分配的会话记进模块级 `HUE_ASSIGNED`，之后不再改 → 列表重渲染/新增会话都不影响旧会话的颜色。
4. 新会话：它一出现在列表里就由 `threadRows()` 统一分配 → **新建会话自动拿到纯色底**，无需额外操作。

---

## 4. 改造四：消息排版按类型与内容分档（要求 ④）

| 档位 | DOM 结构 | 类名 | 呈现 |
|---|---|---|---|
| 成员消息 | `div` > `.msg-av` + `.msg-body` > `div` | `.feed-item.msg.talk.author-member` → `.chat-bubble.talk` | 保留气泡正文形态；底色改亮（见 §2）；组内圆角仍由 `.grp-top/middle/bottom/single` 控制 |
| 风铃消息 | 同上 | `.feed-item.msg.lynn` → `.chat-bubble` | 同成员气泡（亮面），与成员同档 |
| 自己消息 | 同上（反向） | `.feed-item.msg.me` → `.chat-bubble.me` | 蓝色气泡，不动 |
| **系统/事件类** | `div` > `div` > `span` | `.feed-item.system.sys-compact` → `.feed-sys-line` → `.feed-sys-pill`（图标 + `.feed-sys-k` 小标签 + `.feed-sys-text.md-clamp`） | **紧凑单行**：左侧 2px 竖线（`--rule`）作标识，图标 + 小标签 + 正文一行，正文 `ellipsis` 截断，完整内容进 `title`；不再长段落换行堆叠 |
| 工具卡 | `details` > `summary` | `.feed-item.tool` | 不动（本来就是折叠卡） |

不塌的保障：`.feed-item.msg { flex: none }`、`.feed-item.system.sys-compact { flex: none }`（消息行不许被 flex 压扁）；
连续系统行用 `+` 相邻选择器贴紧排（`margin-top: var(--sp-2)`），连续成员消息沿用既有 `.grp-*` 分组间距。

---

## 5. 落地清单（改哪些文件、为什么）

| 文件 | 改动 | 为什么 |
|---|---|---|
| `src/renderer/styles/tokens.css` | 浅色段加 `--bubble-member-bg/ink/line` + 10 组 `--thread-hue-*`；深色段覆盖前三个 | AGENTS.md：颜色唯一值来源是 tokens.css |
| `src/renderer/styles/components.css` | 追加"桌面消息区"覆盖块：成员气泡、系统行紧凑、会话图标字重 | 组件形态来源；用高权重选择器覆盖 dispatch.css 的旧形态，不越界改 dispatch.css |
| `src/renderer/desk/Feed.tsx` | 系统消息 class 加 `sys-compact`；正文 `md-wrap` → `md-clamp` + `title={body}` | 让 CSS 落到真实渲染的 class 上 |
| `src/renderer/desk/Ledger.tsx` | 新增 `THREAD_HUES`/`hueSlot`/`pickHueSlot`/`assignThreadHues`/`threadRows`；`[...desk.threads]` → `threadRows(desk.threads)`；`.thread-av` 加内联底色/字色 | 会话列表图标纯色底 + 稳定分配 |

未动：`src/renderer/desk/ModelSwitcher.tsx`、`src/renderer/styles/model-switcher.css`（禁区）、`dispatch.css`（未授权）、
`vite.config.ts` / `tsconfig*` / `package.json`（未改构建配置）、无新依赖。

---

## 6. 执行与验证

- 落地脚本：`deliverables/apply-desk-message-visual.mjs`（`node deliverables/apply-desk-message-visual.mjs`）
  —— 事务性：先在内存改完并断言，断言不过一行都不写；写完回读校验 + 跑类型检查，结果写进 `deliverables/apply-result.json`。
- 类型检查：优先 `npm run typecheck`（无此脚本则 `npx tsc --noEmit -p tsconfig.json`），命令与完整输出见 `apply-result.json` 的 `typecheck` 段。
- 截图：**未取到**。本次没起 dev server（Electron 工程 + 轮次预算），不编造截图。

## 7. 待确认 / 风险

1. `dispatch.css` 未在授权清单内，本方案用 `components.css` 高权重覆盖实现；若你更希望直接改 `dispatch.css` 的 `.chat-bubble` 原规则，需要授权该文件。
2. AGENTS.md 说"中性面不要加色相偏，否则发脏"；本次要求"气泡改亮且不能是灰"，二者有张力 —— 取法是**极低饱和靛紫**（浅 `#F4F6FD` / 深 `#2A3046`）+ 一根同色系发丝线，兼顾"亮"与"不脏"，如不满意可换色相。
3. 会话色板跨应用重启仍稳定（哈希决定），但"最少使用优先"只在本次运行内按缓存生效；若要求重启后也严格保持"最少使用"顺序，需要把分配表持久化（要改主进程或加存储，超出本次授权）。

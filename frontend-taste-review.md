# Lynn 前端优化审查 · design-taste-frontend (tasteskill 2.5.1)

日期：2026-11-22 · 审查者：lead (DSH) · 技能：design-taste-frontend（全局安装）
对象：F:\spiker\lynn 渲染层（src/renderer，Electron + React + TS）

## 结论

GATE: NOT RUN —— 技能自带的浏览器闸门（gate.mjs / consistency.mjs / check.mjs / perf.mjs）
无法对 Electron 壳运行：渲染层依赖 preload 注入的 IPC，没有可独立伺服的页面。
按技能报告规则，此行如实记录，不重跑。审查改为**静态执行技能 §5 检查清单**，
辅以本项目 CI（lint:design / lint:i18n 均通过）与构建产物实测。

总评：**设计系统纪律优秀，局部交互态与一处对比度是真实缺陷。**
令牌单一来源、零描边、四功能色双档、reduced-motion 全覆盖、入口体积有 CI 闸——
这些在同类项目里少见。问题集中在 dispatch.css 的"原语库之外"的自定义按钮类：
它们绕过了 CI 的按钮四态检查（BUTTON_CLASSES 白名单只列了 9 个类）。

## FAIL（建议修复，按优先级）

### F1 · 亮色模式下形象气泡不可读 [text-contrast]
- 位置：src/renderer/styles/dispatch.css:1744-1749（.av-bubble）
- 事实：背景硬编码 rgba(27,37,48,.92)（亮色下合成 #2d3641），文字用 var(--ink-2)。
  亮色 --ink-2 = #4A4844 → 对比度 **1.34:1**（需 4.5）；暗色 6.37:1 正常。
- 修复：气泡底与字改成主题感知令牌对（如亮色 --sheet + --ink，暗色保持深底浅字），
  或在 tokens.css 增 --bubble-peer / --bubble-peer-ink 双档（参照 --bubble-me 的先例）。

### F2 · 可点通知是 <p onClick>，键盘不可达 [a11y-name / keyboard]
- 位置：src/renderer/desk/Roster.tsx:309（.roster-note，点击关闭提示）
- 事实：无 role、无 tabIndex、无 onKeyDown；Tab 永远到不了它。
- 修复：改 <button type="button">（样式已有 cursor:pointer，补四态），
  或 role="button" + tabIndex=0 + Enter/Space 处理。

### F3 · 形象舞台/输入区切换按钮缺 hover 与 focus [hover / focus-visible]
- 位置：src/renderer/styles/dispatch.css:1755-1760（.av-vbtn / .av-sbtn）
- 使用：AvatarStage.tsx:133,151；Composer.tsx:579,582（都是真 <button>）
- 事实：68 个 pointer 类里唯一"hover、focus 双缺"的一组；只有 .on 选中态。
  违反本项目"按钮四态齐全"原则——CI 没拦是因为它们不在 BUTTON_CLASSES 白名单。
- 修复：补 :hover（--hover-bg）与 :focus-visible（统一环），并把这两个类加进
  scripts/check-design.mjs 的 BUTTON_CLASSES。

### F4 · 两处中文绕过 t()，英文界面漏中文 [copy / 项目 i18n 规则]
- 位置 1：src/renderer/desk/AvatarStage.tsx:31,140 —— VIEW_LABEL = {front:"正",side:"侧",back:"背"}
  直接 {VIEW_LABEL[v]} 渲染；lint:i18n 只查 JSX 字面量，查不到常量引用。
- 位置 2：src/renderer/desk/Roster.tsx:688 —— aria-label={`${m.name} 的资料`}
  模板字符串里的中文同样绕过 linter。
- 修复：视图标签走 t("avatar.viewFront/Side/Back")；资料弹层 aria-label 走
  t("roster.profileOf", { name })。顺手给 lint-i18n 补"常量中文 + 模板字符串"两条规则。

## WARN（键盘焦点环缺口，一条共享规则可全修）[focus-visible]

以下类有 :hover 但无 :focus-visible（键盘 Tab 上去看不见环）：
- .plug-tab (dispatch.css:959) / .plug-pill (:982) / .plug-file (:993)
- .usage-meter-btn (:227) / .crumb-btn (:1989) / .thread-row (:2989)
- .tgroup-toggle (:3557) / .gnotice-toggle (:3751)
- .feed-examples button (:2155) / .attach-chip .x (:3299) / .sf-slider (:2811, range)
修复：一条分组选择器统一 outline: var(--ring-w) solid var(--blue); outline-offset: var(--ring-off)。
console.css 在 2026-11-18 做过同样的整补（见其 2489-2515 行头注），dispatch.css 照抄口径即可。

## WARN（令牌纪律 / 次要）

- W1 · .av-stage 内阴影 rgba(0,0,0,.45) 硬编码且偏重（dispatch.css:1674）：
  亮色白面上压 45% 黑内阴影，是"中性面发脏"的来源（AGENTS.md 明令避免）。
  建议改令牌并降档（如 --sh-sunken 口径）。[grounds]
- W2 · .av-bubble / .av-views 裸 px 定位（12px/8px）与裸 line-height 1.55
  （dispatch.css:1745,1752,1748）：CI 第 10 条只扫 padding/gap/margin，定位值漏网。
- W3 · ErrorBoundary.tsx:45 内联 marginBottom: 8 裸 px（CI 第 12 条只查 fontSize）。
- W4 · SettingsModal 各 pane 用 h3，但模态标题是 <b> 不是 h2 —— 标题层级跳级。[heading-order]
- W5 · fontsource 全子集导入（main.tsx:4-6）：构建产物含 23 个字体文件约 230 KB
  （cyrillic/vietnamese 等用不到）。运行时靠 unicode-range 只下需要的子集，无性能问题，
  但安装包虚胖；可改 latin 子集导入。[font-load / perf]
- W6 · composer.send = "发送"/"Send" 是纯动词（技能要求动词+宾语）。
  聊天输入区语境下宾语在屏幕上，属桌面惯例——保留，记此豁免理由。[copy-buttons]

## PASS（已验证的强项）

- [reduced-motion] dispatch.css 与 console.css 各有 * 通配 reduce 块
  （animation/transition → .001ms），另有 10+ 定点块与 JS matchMedia 检查
  （AmbientLayer / Wallpaper / Feed / pet-motion）。动效全部可静。
- [hover] dispatch.css 68 个 pointer 类仅 F3 一组缺 hover；console.css 全覆盖。
- [focus-visible] 除上述 WARN 缺口外，dispatch.css 有 30+ 定点焦点环；
  console.css 2026-11-18 已整补（头注自述 WCAG 2.4.7 修复）。
- [text-contrast] CI 第 7 条强制 ink 三级 AA 4.5、ink-4 占位/禁用 3.0、
  功能色文本档 4.5 / 填充档 3.0，两套主题都查；--bubble-me 头注还记录了
  "白字 2.76 不达标所以加深"的实测——对比度是有意识维护的。
- [button-styles / card-family / heading-scale] 单一 .btn 族 + 别名、
  卡片靠阴影分层不描边、圆角/间距/层级全走令牌，CI 18 条规则看住。
- [font-load] Archivo / IBM Plex Mono 经 @fontsource 本地加载（main.tsx:4-6），
  零网络依赖，符合离线硬约束。（审查初期曾误判"未加载"，已核实撤销。）
- [perf] 真入口 index-CEWOPZTO.js 535 KB（CI 550 KB 闸），react-vendor 138 KB 独立块，
  1.65 MB 的 xlsx 预览与 1.22 MB 的 pptx 预览均按需 import；
  feed-item 用 content-visibility:auto + contain-intrinsic-size；
  舞台 keep-alive 用 visibility 而非 display:none（避免 Canvas 重建卡顿，头注有载）。
- [a11y-name] CI 第 15 条强制纯图标按钮 aria-label；dialog 均有 role+aria-label，
  真模态有 aria-modal；命令面板 Esc/↑↓/Enter/autoFocus 齐全（Palette.tsx:101-122）。
- [lang / page-meta] html lang=zh-CN、title、CSP default-src 'self'。
- [copy] 标题皆名词短语（能力中心/我的风铃），按钮多动词+宾语（返回任务台），
  全库无"了解更多/探索/赋能"类 slop 词；唯一"一键"在空态说明里且只出现 1 次（预算内）。

## 豁免（网站专属规则，不适用于 Electron 桌面助理）

技能为营销/公司网站而写，以下检查项按"产品形态不符"豁免，理由统一：
Lynn 是本地桌面助理，不是落地页；AGENTS.md 的设计系统（Notion 密度、桌/纸两级表面）优先。
- one-section-per-screen / hero-fill / fold-action / dealt moments / photo-chapters
- 照片数量与 stand-in 规则、shader/effects/scenes、footer _credit 行
- 地址/电话/ VAT 规则（rule 9）
- tap-size 44px：桌面控件 28-34px 是 Notion 式密度设计，非触屏
- 320px 溢出检查：桌面窗口有最小宽度，非移动浏览器
- copy-lint.mjs：面向英文营销 HTML，Lynn 文案在 i18n-strings.ts，已按其精神人工抽查

## 未能检查

- 浏览器实测（技能 gate/consistency/check/perf/shoot）：Electron 壳无独立页面，见结论。
  如需实测，可在 Electron 内开 devtools 用 skills 的 perf 思路量 LCP/CLS，或给渲染层
  做一个 mock IPC 的 storybook 壳——那是另一个任务。
- 交互真机验证（hover 手感、焦点环可见性）：静态审查只能断言规则存在与否。
- 插件 iframe 内部（U 插件自带 HTML）：不在本仓库样式管辖内。

## 修复记录（2026-11-23，审查后当日执行）

F1-F4 与焦点环缺口已修复，另含审查时未列出的同类泄漏（收紧 linter 后揪出）：

| 项 | 修复 | 位置 |
|---|---|---|
| F1 气泡对比度 | 新增 --bubble-peer / --bubble-peer-ink 令牌对（亮浅底深字 / 暗保持原样）；亮色 1.34 → **9.12:1**，暗色 6.37 不变 | tokens.css 两主题块 + dispatch.css .av-bubble |
| F2 键盘不可达 | <p onClick> → <button type="button">，CSS 补按钮重置 + hover + focus | Roster.tsx:309 + dispatch.css .roster-note |
| F3 双缺按钮 | .av-vbtn/.av-sbtn 补 hover + focus；tgroup-toggle/gnotice-toggle 补 hover | dispatch.css 尾部"交互态整补"块 |
| 焦点环缺口 | 11 个类一条分组 :focus-visible 规则（口径照 console.css 2026-11-18 整补） | dispatch.css 同上块 |
| F4 i18n 泄漏 | VIEW_LABEL → 键表 + t()；AVATAR_STATE_LABEL 渲染点同改；5 处属性模板串（的资料/的头像/画风/可写只读/N 人）全走 t()；筛选 chips 5 个中文标签走 t() | AvatarStage / Roster / SettingsModal / WorkspaceMenu |
| CI 加固 | check-design.mjs BUTTON_CLASSES +10 类；lint-i18n.mjs 新增 jsx-attr-tpl 规则（属性模板串中文）+ 对应测试 | scripts + tests/lint-i18n.test.mjs |
| 字典 | +21 键 × zh/en（视图 3、状态 7、筛选 5、资料/计数/头像/画风/只读/目录模式 6） | i18n-strings.ts |

验证：typecheck ✓ · oxlint ✓ · lint:design ✓ · lint:i18n ✓（含新规则）·
全量 npm test：**1558/1559 通过**。唯一失败 tests/desk-derive.test.mjs:171 是性能预算测试
（2ms 预算，全量并发负载下测得 2.273ms）；单独重跑 5/5 通过，属计时抖动，
且该测试覆盖 desk/model.ts 的派生函数，不在本次改动范围内。
另注：工作区含用户已有的在途改动（kernel.ts / history-compact.ts / prefix-hash.ts /
ModelSwitcher.tsx 等），本次未触碰，测试亦覆盖它们通过。
复扫：68 个 pointer 类中真实按钮 hover/focus 缺口清零（余标记为子选择器/容器类/休眠桌宠的误报）。
mention-item 保持 listbox 模式（aria-selected + 输入框方向键驱动），不加焦点环——这是该模式的正确形态。

### WARN 清理（同日第二批）

| 项 | 修复 | 验证 |
|---|---|---|
| W1 舞台重内阴影 | 新增 --sh-stage 令牌：亮色 45% 黑 → 8% 墨（发脏源消除），暗色保持原值 | lint:design ✓ |
| W2 裸 px 定位/行高 | av-bubble/av-views 的 12px/8px → --sp-7/--sp-5；line-height 1.55 → --lh-snug | 同上 |
| W3 崩溃页内联裸值 | ErrorBoundary 7 处改 var(--token, 原值) 令牌优先式——保留裸值兜底是刻意的：样式表加载失败时崩溃页仍要可读 | typecheck ✓ |
| W4 标题跳级 | 设置模态标题 <b> → <h2 class="sf-title">（margin:0 抹平 UA 默认）；各 pane h3（含 CapabilityCenter）随之归位 | 同上 |
| W5 字体全子集 | Plex 改 latin-400/500 子集导入；构建产物字体 23 → 7 个、约 230 → 133.5 KB。Archivo 变量包无子集 css 可导，wght.css 自带 unicode-range 运行时只取所需——剩余 latin-ext/vietnamese 约 44 KB 记此豁免理由 | build:renderer ✓ |

第二批验证：typecheck ✓ · oxlint ✓ · lint:design ✓ · lint:i18n ✓ · build:renderer ✓ ·
全量 npm test：**1573/1573 通过，0 失败**（上一轮抖动的 desk-derive 性能测试本轮亦通过）。
新构建入口 208.85 KB（gzip 81.48 KB），远低于 550 KB CI 闸。

至此报告内 FAIL ×4 与 WARN ×6 全部处置完毕（W5 部分豁免，理由见上表）。

## 修复顺序建议

1. F1 气泡对比度（亮色用户现在读不到气泡字）——半小时
2. F2 roster-note 键盘可达 + F3 av-vbtn/av-sbtn 四态——一小时
3. F4 两处 i18n 泄漏 + linter 补规则——一小时
4. WARN 焦点环一条分组规则 + BUTTON_CLASSES 扩白名单——半小时
5. W1-W5 令牌清理，随下次样式改动顺手做

## 安装记录

- 技能：design-taste-frontend（tasteskill 2.5.1），源 https://github.com/Leonxlnx/taste-skill
  commit f6b76575f949707b4e3c37cd86cb44b0b98643e8（2026-11-07）
- 全局位置：C:\Users\Administrator\.dsh\skills\design-taste-frontend（junction）
  → C:\Users\Administrator\.dsh\skill-repos\taste-skill\skills\taste-skill
- 方法：git 协议在本机卡死，改逐文件 HTTPS（raw + jsdelivr 镜像）下载 1635 个文件；
  溯源见 skill-repos\taste-skill\INSTALL-PROVENANCE.txt
- 验证：DSH skill 目录已识别，skill 工具加载成功（provider: filesystem）
- 更新：重跑 skill-repos\final-retry.mjs 即可按 main 补齐（无 .git，不能 git pull）

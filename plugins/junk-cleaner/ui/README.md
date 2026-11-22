# 风铃清理台 · 工作台（U 档界面）

从左侧栏「插件」分组进入的独立工作台：扫描数据目录占用、预览可清理项、执行清理。

顶栏胶囊入口已移除（2026-11-20）——它与工作台重复，且在小尺寸里信息展不开。

## 通信契约

- 收 `init`：宿主下发主题令牌与插件 id。
- 发 `action`：带 `action: "scan" | "dryRun" | "clean" | "deepClean" | "report"` 与 `requestId`；
  宿主只走白名单 RPC `ui.panelAction`，不暴露通用 rpc。
- 收 `action-result`：按 `requestId` 对应回传结果。
- **不要用 `confirm()` / `alert()`**：iframe 是 `sandbox="allow-scripts"`，没有
  `allow-modals`，Chromium 会直接忽略并返回 false。确认一律用页面内复选框
  （2026-11-20：点「确认清理」没反应就是这行导致的）。
- `deepClean`：清理 `tasks/*/artifacts/` 下 1 小时前的构建产物（宿主写死
  `categories:["tasks"] + includeRecent + minAgeHours:1 + pathIncludes:"/artifacts/"`，
  iframe 不能自拼）；任务 JSON / 时间线 / 报告保留。

## 背景：谁负责

- **插件 body**：用 `background: var(--bg)`，不要写死 `rgba(...)`。
  壁纸关闭时宿主下发 `--sheet` 实色；壁纸开启时下发
  `color-mix(--read × --wall-paper)`（默认 80% 纸面）。**透明度由宿主决定，插件不判断。**
- **iframe 外层**：壁纸开启时 `.center-plugin` 只负责模糊壁纸，
  `.workbench` / `.workbench-frame` 透明；纸面由插件 body 的 `--bg` 铺。
- **效果**：hero / 面板 / 表格保持 `--sheet` 实底，壁纸只从 body 留白透出；
  文字区不会压在照片深色块上。

## 校验

```bash
node scripts/check-plugin-package.mjs plugins/junk-cleaner/ui
```

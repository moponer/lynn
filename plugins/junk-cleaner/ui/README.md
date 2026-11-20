# 风铃清理台 · 工作台（U 档界面）

从左侧栏「插件」分组进入的独立工作台：扫描数据目录占用、预览可清理项、执行清理。

顶栏胶囊入口已移除（2026-11-20）——它与工作台重复，且在小尺寸里信息展不开。

## 通信契约

- 收 `init`：宿主下发主题令牌与插件 id。
- 发 `action`：带 `action: "scan" | "dryRun" | "clean" | "report"` 与 `requestId`；
  宿主只走白名单 RPC `ui.panelAction`，不暴露通用 rpc。
- 收 `action-result`：按 `requestId` 对应回传结果。

## 校验

```bash
node scripts/check-plugin-package.mjs plugins/junk-cleaner/ui
```

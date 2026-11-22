# 风铃清理台（L1 + U 组合插件）

风铃的「资源管理器 + 大扫除」：

- **L1 工具**（`index.ts`）：扫描 `~/.lynn` 数据目录，按
  后台任务 / 会话 / 日志 / 临时 / 检查点 / 插件残留 / IM 状态 分类，
  给出占用与可清理清单；执行清理（默认 `dryRun`，安全）；
  读当前进程的内存 / 运行时长 / 数据目录总占用。
- **U 档界面**（`ui/`，占 `status.bar` 卡槽）：顶栏常驻胶囊，
  显示当前占用；点击展开面板，一键 Dry Run / 清理。
- **形态层**（`style.css`）：胶囊的视觉抬升，颜色走宿主令牌。

## 安装

插件包在 `plugins/junk-cleaner/`（仓库内）。应用启动时
`plugin-host` 会自动扫描 `~/.lynn/plugins/` 目录——
所以"内置"意味着把本目录复制到 `~/.lynn/plugins/junk-cleaner/`，
或通过 `plugins.import` RPC 导入。

## 工具清单

| 工具 | 作用 | 关键参数 |
|---|---|---|
| `junk_scan` | 扫描数据目录，按规则分类 | `rootDir`（可选覆盖） |
| `junk_clean` | 清理可清理文件 | `dryRun`（默认 true，false 才真删） |
| `resource_report` | 读主进程内存 / 运行时长 / 数据目录占用 | — |
| `junk_categories` | 列出清理规则（不读盘） | — |

## 安全纪律

- 只动 `~/.lynn`（manifest 的 `fs` / `fsWrite` 已申报读与写范围）。
- 删东西前先看清单：`junk_clean` 默认 `dryRun=true`。
- 后台任务不硬杀：默认只清理已落盘的"旧任务文件"（超过 7 天），运行中的不动。
- 工作台有「清理任务产物」按钮：必须勾选确认，只清 1 小时前的
  `tasks/*/artifacts/` 构建产物（不删任务记录；产物可能含交付物，删除不可撤销）；
  默认清理仍按 7/14/30 天阈值。

## 校验

```bash
node scripts/check-plugin-package.mjs plugins/junk-cleaner
node scripts/check-plugin-package.mjs plugins/junk-cleaner/ui
```

两条都过 = 包合法、可被 `plugins.import` 接收。

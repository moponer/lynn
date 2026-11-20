# 示例主题（L0 模板）

这是一个**最小可用的 L0 主题插件**，用来当模板复制。

## 怎么用

1. 把整个目录复制到别处，改成你自己的名字；
2. 改 `plugin.json` 里的 `id` / `name` / `version`（`id` 必须是反向域名格式，2–4 段小写）；
3. 改 `theme.json` 里的配色；
4. 校验：`node scripts/check-plugin-package.mjs <你的目录>`；
5. 装：应用里导入这个目录，或走 RPC `plugins.import`。

## 这个模板演示了什么

| 能力 | 在哪 |
|---|---|
| 配色（深/浅两套） | `theme.json` 的 `dark` / `light` |
| 几何（间距/圆角/字号/行高） | `theme.json` 的 `dark` / `light`（可选，与颜色同一张表） |
| 图标字形覆盖 | `icons.json`（可选） |
| 形态层 CSS | `style.css`（可选，禁 `@import`） |

## 能覆盖哪些 Token

令牌表在 `src/shared/skin.ts`：

- **颜色**（`SKIN_TOKEN_KEYS`）：表面、四级墨色、四功能色的填充档与文本档、分隔线、交互底色……
- **几何**（`THEME_GEOMETRY_KEYS`）：`--sp-*` 间距、`--r-*` 圆角、`--fs-*` 字号、`--lh-*` 行高、
  `--h-*` 控件高度、`--ic-*` 图标尺寸、`--z-*` 层级。

**不能新增、不能改名**——换皮不允许破坏四功能色语义。
皮肤包（`.lynnskin`）只能改颜色；主题可以连几何一起改（"紧凑主题"就是这么做的）。

## 注意

- L0 **没有代码**，改不了行为边界——这是它能被风铃自启用的原因；
- `theme.json` 里的五个颜色键是**必需的**：`desk` / `sheet` / `blue` / `seal` / `brass`。
  缺了界面会有地方取不到色；
- `icons.json` 只放 SVG **内联标记**（`<path>` / `<circle>` / `<rect>` …），
  禁 `script` / 事件属性 / 外链 / `<foreignObject>`。名字与内置图标相同即覆盖。

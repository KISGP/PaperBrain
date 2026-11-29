# 样式设计风格指南

## 总体风格

Notion 式极简（无渐变 / 重阴影 / 高饱和）。

## 深浅主题

设置项 `theme` 三态：浅色 / 深色 / 跟随系统（默认）。解析链路单一：设置值由
`lib/theme.ts` 解析出 light/dark 写 `html[data-theme]`，`prefers-color-scheme`
只作系统档监听源；令牌变量随属性整表切换，utility 与组件层不写主题分支。
跨窗同步走 `theme-changed` 广播（主窗 / 阅读窗 / 全部阅读标签）。

PDF 页面恒为白纸，不随主题反相；图谱等 canvas 绘制经 `graphPalette()` 在绘制时读令牌变量。

## 配色方案

设置项 `themeScheme` 选择四套内置 Radix 配对：Gray · Blue（默认）、Sand · Amber、
Slate · Indigo、Sage · Grass；与 `theme` 三态正交（方案管色彩，三态管明暗）。

四套方案都把 `@radix-ui/colors` 的 12 级色阶映射成应用令牌，覆盖中性色与强调色家族
（窗口底、面板与软底、边框与发丝线、文字三档、悬停/按下/选中、滚动条、强调色与图谱色）。
表面三档：浅色 panel=1 / soft=2 / win=3，深色 win=1 / soft=2 / panel=3；文字 11/12 取
Radix 文本档，弱文字由 11 与窗口底混合。危险红、想读黄、绿等语义色取自 Radix
red / amber / green 固定阶，跨方案不变；PDF 白纸与批注颜色不受方案影响。

令牌唯一来源 `src/shared/lib/themeSchemes.ts`：renderer 写 `html` 内联变量，preload 首帧
同源铺色，main 原生窗口底色取方案窗口底。默认方案的方案令牌由 `electron.vite.config.ts`
在构建/启动时生成为 `styles/theme-default.generated.css`，同时充当 Tailwind `@theme`
基线与首帧兜底。跨窗同步走 `theme-scheme-changed`。组件只消费令牌 utility 与
`var(--color-*)`，不得读取方案 id 做样式分支。

自定义方案：下拉底部「新建自定义…」打开弹窗，任选 6 个 Radix 中性阶 × 25 个强调阶
组合并命名；可保存多套，存设备设置 `themeSchemeCustom`，`themeScheme` 以 `custom:<id>`
引用。读侧按不可信输入校验，失效引用回落默认方案；主按钮文字按 Radix 例外表自动定
（Sky / Mint / Lime / Yellow / Amber 用深色）。

## 方案令牌映射

默认方案 Gray · Blue 的浅/深取值由 `themeSchemes.ts` 映射生成；下表是令牌与 Radix 阶的
对应关系（数字为 Radix 档位）。

| 令牌 | 阶 |
| --- | --- |
| `win` | neutral3（深色 neutral1） |
| `panel` | neutral1（深色 neutral3） |
| `panel-soft` | neutral2 |
| `chipbg` | neutral3（深色 neutral4） |
| `hover` / `active` / `selected` | neutral4 / neutral5 / neutral5 |
| `panel-border` / `hairline` | neutral6 |
| `chipborder` | neutral7 |
| `text` / `muted` / `faint` | neutral12 / neutral11 / neutral11 与 win 混合 |
| `accent` / `primary` / `read` | accent9 |
| `primary-text` | 亮色阶深字，其余白字 |
| `accent-line` | accent7 |
| `blue-soft` | accent3 |
| `scrollbar` / `scrollbar-hover` | neutral7 / neutral8 |
| 图谱点 / 高亮 / 暗点 / 外点 | accent8 / accent9 / neutral7（深色 5） / neutral6（深色 4） |
| 图谱边 / 边高亮 / 连线高亮 | neutral5（深色 4） / neutral7 / accent8 |
| 图谱选中文字 | accent11 |

## 语义色

全局固定，不随方案变化。

| 令牌 | 浅色 | 深色 |
| --- | --- | --- |
| `want` / `want-text` | `#ffc53d` / `#ab6400` | `#ffc53d` / `#ffca16` |
| `green` | `#218358` | `#3dd68c` |
| `danger` / `danger-hover` / `danger-active` / `danger-soft` | `#e5484d` / `#dc3e42` / `#dc3e42` / `#feebec` | `#e5484d` / `#ec5d5e` / `#ec5d5e` / `#3b1219` |
| `danger-text` | `#ce2c31` | `#ff9592` |
| `shadow-pb` / `pb-md` / `pb-float` | 黑 6% / 10% / 12% | 黑 40% / 45% / 50% |

## 动效

动效克制；外观设置提供跟随系统、始终开启和减少动效三档，默认跟随 `prefers-reduced-motion`。

## 令牌

令牌结构：`renderer/styles/index.css` 的 `@theme` 与 `:root[data-theme="dark"]` 提供非方案
令牌（语义色、阴影、字号、字体等）；方案令牌由 `styles/theme-default.generated.css` 提供
默认方案的静态值，`src/shared/lib/themeSchemes.ts` 在运行时把所选方案映射成同名变量并以
`html` 内联变量覆盖。组件只允许用令牌 utility 与 `var(--color-*)`；主题恒定色
（PDF 白纸、彩色按钮上的白字）例外。

## 字号

字号一律 rem（根字号由设置项 `uiFontSize` 运行时写入 `html`，16 = 标准），禁止写 px 字号。
档位走 `@theme` 的 `text-2xs/xs/sm/base/md/lg/xl` 七档（全库任意值已收敛于此），新文案先选档再动手。

## 圆角与间距

圆角三档：图标钮 `rounded`(4px)、面板/输入/文字钮 `rounded-md`(6px)、大面板 `rounded-lg`(8px)、
胶囊 `rounded-full`；禁止 `rounded-[…]` 任意值。跨文件数值契约的间距走具名 token
（`pl-pane-label` / `pl-pane-attach` / `pr-titlebar-reserve`），其余小间距用 v4 动态分数倍
utility（如 `py-1.25`）。

## 组件优先（硬约定）

新写 UI 一律先查 `renderer/components/ui/`（单控件）与 `components/widget/`（组合件），
能匹配就不手写；确需手写时在下面「特例清单」登记原因。

- **按钮（禁裸 `<button>`）**：`ui/` 与 `widget/` 之外禁止出现 `<button>` 元素——一律用
  `ui/Button`（variant：default=主操作 / outline=次级 / secondary / ghost=幽灵文字 /
  destructive=危险 / link；size：default/sm/xs/lg/icon*）。形状差异（圆形、宽扁、全宽）
  用 className 覆盖，不登记为特例；`ui/` 原语自身实现与 BubbleButton 除外。
- **条件类名一律 cn()**：`className` 内的字符串拼接（`"a" + x`、模板串插值）禁止——
  一律 `cn("a", x)`（`lib/cn.ts`，clsx+tailwind-merge）。
- **菜单**：面板用 `styles/menu.ts` 的 `MENU_PANEL_CLS`，条目用 `menuItemCls(active)`，
  分组线用 `MENU_SEPARATOR_CLS`；radix Content/Item 与手写浮层同源消费。
- **输入**：设置页字段 `FIELD_CLS`、弹窗大字段 `FIELD_LG_CLS`、行内就地编辑 `INLINE_INPUT_CLS`
  （`styles/formField.ts`），禁止再造字段常量。
- **分隔线**：`ui/Divider`（横/竖）；**空态**：`ui/EmptyHint`（卡片式提示块）。
- **模态**：`widget/ModalShell`（壳）+ `widget/ConfirmDialog`（危险确认），z 走 `styles/overlayZ.ts`。
- **z 层级**：一律从 `styles/overlayZ.ts` 取档，禁止裸写 `z-40/z-50`（菜单/浮层新档位先在阶梯登记）。

### 特例清单（允许手写的登记处）

| 位置 | 原因 |
| --- | --- |
| `ui/` 原语自身实现（Switch/Select/Segmented/PartialDateInput 等） | 组件即为原语本体，无再包装对象 |
| `MarkdownInput.tsx` 内 `BubbleButton` | 浮条工具栏 h-6 密度形态，属编辑器内部件（已改用 Button 包装，允许模块内私有） |
| `settings/components/AnnColors.tsx` Sketch 色卡 | 独立设计定稿：深色卡（14px 圆角、白描边、深阴影），不受面板令牌约束 |
| 列表行网格 `pl-pane-label` / `pl-pane-attach` | 与 `ListPane.PANE_PAD_X` 数值契约耦合，见组件注释 |

### 检查命令（验收/自查用）

```bash
# 裸 <button>（应为 0；ui/ widget/ 原语自身实现除外）
grep -rn "<button" src/renderer --include="*.tsx" | grep -vE "components.(ui|widget)." | wc -l
# className 手拼（应为 0）
grep -rnE "className=\{\"[^\"]*\" \+|className=\{\`" src/renderer --include="*.tsx" | grep -vE "components.(ui|widget)." | wc -l
# 任意值圆角/字号（应为 0）
grep -rE "rounded-\[[0-9.]+rem\]|text-\[[0-9.]+rem\]" src/renderer --include="*.tsx" | wc -l
```


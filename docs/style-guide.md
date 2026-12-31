# 样式设计风格指南

## 总体风格

经典使用实色分区、紧凑控件和轻分隔线。玻璃按工作区选择悬浮布局，材质只作用于导航、面板和操作组的实际轮廓。两者共用业务状态、明暗模式和配色方案。默认使用玻璃。

## 双主题开发与审计

从 `src/renderer/` 开始查找。给某个部件改外观时，先在组件找到它引用的部件名，再进入目标主题的同名部件。两套主题平级，禁止跨主题导入、继承、缺省回退和全局覆盖。

| 位置 | 责任 |
| --- | --- |
| `app/`、`features/`、`components/` | 业务状态、事件、可访问性、结构、定位、滚动、虚拟列表测量和命中范围。仅使用与这些约束相关的工具类。 |
| `themes/parts/<域>.ts` | 通过 `pairParts` 配对两套同名部件，向组件提供稳定的接口。 |
| `themes/{classic,glass}/parts/<域>.ts` | 各自声明背景、边框、阴影、字形、视觉间距、图标大小、状态反馈和动效。即使初始值相同，也分别维护。 |
| 每套主题的 `tokens.css`、`components.css`、`layouts.css` 和工作区 CSS | 主题变量、复合选择器、伪元素、材质与布局。选择器限定当前根属性，关键帧使用主题专属名称。独立拖拽窗口使用 `ghost.css`，预览使用卡片的 `data-preview`。 |
| `themes/layout.ts` 与每套主题的 `layout.ts` | 只承载影响挂载、交互与尺寸计算的策略。工作区通过 `useThemeLayout()` 读取，禁止按主题名分支业务流程。 |
| `themes/shared/`、`themes/runtime.ts` | 共享调色板、字体、样式入口、主题订阅、基础渲染和辅助功能约束。 |

### 共享样式的边界

`themes/index.css` 只组装入口、Tailwind 插件、扫描源与变体。主题初始化、切换与跨窗订阅归 `themes/runtime.ts`。下列共享文件均位于 `themes/shared/`。新增规则前先判断它是否承担两套主题共同需要的功能。

- `tokens.css` 定义共同的明暗配色、字体、字号和尺寸契约，并将阴影、动画工具类映射到各主题变量。构建生成的配色文件保持独立。
- `base.css` 负责窗口高度、拖拽、文本选择、滚动和减少动效。透明拖拽窗口单独加载主题的 `ghost.css`。
- `pdf.css` 保留 PDF.js 文本层的定位、选择和光标行为。选区底色归各主题的 `pdf.css`。`katex.css` 在需要公式的窗口单独加载，保持公式基础样式与排版规则的顺序。
- `menu.ts` 组合菜单结构与主题的 `Menu` 部件，`overlayZ.ts` 维护浮层层级。域内专用结构跟随功能目录。审查时检查共享入口是否新增了业务选择器、装饰值或仅供一套主题使用的规则。

`npm run lint:themes` 会检查旧的 `src/renderer/styles/` 目录是否重新出现，并检查共享 CSS 是否包含主题选择器或关键帧。

### 新增或调整一个部件

右键菜单和下拉菜单统一使用 [SubMenu](../src/renderer/components/ui/SubMenu.tsx) 展开子菜单。`menu` 传入父级使用的 Radix 菜单原语，`label` 指定标题，`icon` 和 `trailing` 分别放置图标和当前状态。组件负责箭头、展开间距、边缘避让和滚动，调用方提供子菜单内容和选择行为。

1. 在两个 `parts/pdf.ts` 的 `PdfToolbar` 中分别维护 `moreMenu`。每个工具类都带所属主题前缀，例如 `classic:rounded-md classic:hover:bg-hover` 或 `glass:rounded-xl glass:hover:bg-active`。保留完整静态字符串供 Tailwind 扫描。新增组件时再向公共域文件登记配对。
2. 按用途命名，例如 `moreMenu`、`activeTool`。不同用途即使当前值相同也要能独立修改。禁用颜色、像素值和序号给新增部件命名。优先使用现有控件及菜单原语。
3. 状态由业务组件给出，例如 `cn(skin.item, selected && skin.selected)`。主题负责定义状态的视觉反馈。两组类名可同时存在于 DOM，只有当前根属性匹配的规则生效。检查实际计算样式，不能只看类名字符串。
4. 内容色、标注墨色、用户标签色、文档排版、画布坐标和拖动中的实时几何值随数据变化，留给内容渲染。第三方接口要求内联样式时用主题变量传值。固定装饰色、渐变和阴影不得借 `style` 绕开主题。

### 玻璃材质与折射

在 `themes/glass/parts/<域>.ts` 的目标部件上加一个材质类即可。比如 `panel: 'glass:surface-menu glass:p-1 glass:text-sm'`。业务组件继续使用 `skin.panel`，无需导入玻璃组件、增加包裹层或登记选择器。把材质放在实际可见的控件上，避免让整行空白区域参与采样。

| 材质类 | 适用位置 |
| --- | --- |
| `glass:surface-menu` | 菜单、下拉框、级联子菜单。标准 Radix 菜单和 `MENU_PANEL_CLS` 已自动接入。 |
| `glass:surface-popover` | 日期选择、画笔设置、划词翻译等含表单或多行文字的轻量弹窗。比短菜单使用更高的底色占比。 |
| `glass:surface-toolbar` | 悬浮操作组。按钮组使用 `ButtonGroup`，内部浮层需要相对窗口定位时用 `backdrop` 单独绘制背景。 |
| `glass:surface-clear-toolbar` | 批量操作等需要更通透底色的悬浮操作组。 |
| `glass:surface-panel` | 普通浮动面板、文档侧栏。 |
| `glass:surface-rail` | 主导航。现有导航会根据折叠状态自动选择外框或分组。 |
| `glass:surface-inspector` | 文字较多的详情栏。 |
| `glass:surface-field` | 主搜索框、对话输入区。 |
| `glass:surface-simulated` | 分组、标签和跨窗口拖入时的预览。共用底色和阴影，跳过尺寸监听和折射贴图。 |

[ButtonGroup](../src/renderer/components/ui/ButtonGroup.tsx) 用 `aria-label` 命名一组操作。`sm`、`md`、`lg` 的高度分别为 32、36、40px，图标按钮边长分别为 26、28、32px，间距统一为 2px。默认使用 `md`。纵向组设置 `vertical`，由组宽决定端部半径。图标按钮使用 `Button` 的图标尺寸，文字按钮和输入框保留自身宽度。两套主题共用[尺寸规则](../src/renderer/themes/shared/button-group.css)，玻璃主题的端部为正半圆。

[materials.css](../src/renderer/themes/glass/materials.css) 统一定义底色占比、阴影、圆角预设、折射强度、模糊、饱和度、高光和降级策略。修改全局参数影响全部使用该参数的控件，单独调整某类控件时改对应的 `[data-glass-surface="…"]` 规则。新增预设也在这里定义。`npm run lint:themes` 检查预设名称、同一部件重复声明、与静态底色或阴影冲突，以及工作区 CSS 中散落的玻璃变量和背景滤镜。

嵌套玻璃按实际 DOM 层级处理。存在需要折射的后代时，材质系统自动把父层的底色和滤镜移至 `::before`，避免父层截断子菜单的背景采样。宿主应保留这个伪元素，滚动放在内部容器。独立挂到页面根部的弹层和模拟材质不触发父层切换。检查时将菜单移到文字上方，确认背景文字发生模糊和偏折，前景文字清晰，开关菜单不改变定位。

每个窗口挂载一次 `ThemeEffects`。[GlassSurfaces](../src/renderer/themes/glass/GlassSurfaces.tsx) 识别材质类，处理第三方菜单和依赖布局状态的宿主。显式材质类优先，同一宿主只挂载一份滤镜。[GlassBackdrop](../src/renderer/themes/glass/GlassBackdrop.tsx) 在挂载和尺寸变化时读取参数，按实际轮廓生成折射和高光贴图。调试时若仅修改 SVG 参数，重新打开控件或刷新窗口以更新贴图。

跨视图阅读标签栏、独立拖拽窗中的标签和设置页缩略预览使用模拟材质。它们共用 `materials.css` 的底色、阴影、明暗配色和减少透明度规则，跳过背景采样。普通部件直接用 `glass:surface-simulated`，独立于主题运行时的静态预览由同一文件的共同材质选择器处理。拖拽窗仅由 `ghost.css` 引入材质，禁止加载完整主题入口或给透明窗背景着色。预览卡按 `data-preview` 生效，经典界面也能展示玻璃样例。

审查浮层时同时检查手写绝对定位元素、Portal 和动态创建的菜单。优先给悬浮操作和短时交互提供材质。模态编辑器、正文预览、错误与恢复信息、纯文字提示保留稳定底色。验证时让菜单覆盖文字或网格，观察边缘位移、中央可读性和滚动时的边界。减少透明度、强制色彩和不支持滤镜时保留降级路径。LaTeX 专注预览关闭浮动工具栏的背景采样。

### 玻璃主题的主窗口布局

主窗共用一个连续的内容背景。[主窗口布局](../src/renderer/themes/glass/main-window.css)管理各栏的位置、悬浮范围和窄窗避让。[玻璃材质](../src/renderer/themes/glass/materials.css)只在导航、工具组和详情栏的实际轮廓内采样。设置分类和会话列表属于工作区的分栏，内容区本身不加外框或第二层底板。

- 顶栏和两侧边距复用 `--workspace-band`、`--workspace-edge` 与 `--workspace-tools`。密集列表和表单给控件留出空间。图谱使用 `graphUnderRail` 跨越导航轨道，开合导航时保持画布尺寸。
- 论文工具行按工作区宽度布局。详情栏从工具行下方开始，开合时只改变下方的分栏。列表和详情无法并排时，详情浮在列表右侧，保留左边的选行区域。空间再缩小时将操作组排到窗控下方，给详情栏同步留出高度。
- 收起主导航后，上方导航和底部设置分别悬浮。两组之间的空白允许操作下层画布。包含固定定位拖拽预览的导航使用独立背景层承载模糊效果。
- 窗口拖动区避开所有操作组。检查会话栏开合、菜单展开、列表与分组切换、详情栏拖拽和图谱平移，确认实际点击位置与可见轮廓一致。

### 验证边界

提交前运行 `npm run typecheck` 与 `npm run lint`。后者包含主题检查，会核对两侧部件键、每个工具类的前缀和常见静态类名。静态检查无法覆盖任意字符串拼接、全局 CSS、SVG、Canvas、第三方样式和运行时测量。评审时检查新增选择器、内联值和跨主题引用，确认修改一套主题不需要调整另一套。

在已运行的应用中分别切换经典和玻璃，交叉检查明暗模式、窄窗口、键盘焦点和减少动效。关注弹层、Portal、独立窗口、拖拽预览、编辑器选区和 PDF 阅读位置。玻璃工具栏空白处应能点击正文，打开侧栏时工具栏位置应保持稳定。

## 深浅主题

设置项 `theme` 三态：浅色 / 深色 / 跟随系统（默认）。解析链路单一：设置值由
`themes/runtime.ts` 解析出 light/dark 写 `html[data-theme]`，`prefers-color-scheme`
只作系统档监听源；令牌变量随属性整表切换，utility 与组件层不写主题分支。
跨窗同步走 `theme-changed` 广播（主窗 / 阅读窗 / 全部阅读标签）。

PDF 页面恒为白纸，不随主题反相；图谱通过 `readGraphColors()` 读取 `muted`、`accent`、`chipborder`、`text`、`faint`，分别用于论文节点、标签节点、边、文字和弱化元素。

## 配色方案

设置项 `themeScheme` 选择四套内置 Radix 配对：Gray · Blue、Sand · Amber、
Slate · Indigo（默认）、Sage · Grass；与 `theme` 三态正交（方案管色彩，三态管明暗）。

四套方案都把 `@radix-ui/colors` 的 12 级色阶映射成应用令牌，覆盖中性色与强调色家族
（窗口底、面板与软底、边框与发丝线、文字三档、悬停/按下/选中、滚动条、强调色与图谱色）。
表面三档：浅色 panel=1 / soft=2 / win=3，深色 win=1 / soft=2 / panel=3；文字 11/12 取
Radix 文本档，弱文字由 11 与窗口底混合。危险红、想读黄、绿等语义色取自 Radix
red / amber / green 固定阶，跨方案不变；PDF 白纸与批注颜色不受方案影响。

令牌唯一来源 `src/shared/lib/themeSchemes.ts`：renderer 写 `html` 内联变量，preload 首帧
同源铺色，main 原生窗口底色取方案窗口底。默认方案的方案令牌由 `electron.vite.config.ts`
在构建/启动时生成为 `themes/shared/theme-default.generated.css`，同时充当 Tailwind `@theme`
基线与首帧兜底。跨窗同步走 `theme-scheme-changed`。组件只消费令牌 utility 与
`var(--color-*)`，不得读取方案 id 做样式分支。

自定义方案：下拉底部「新建自定义…」打开弹窗，任选 6 个 Radix 中性阶 × 25 个强调阶
组合并命名；可保存多套，存设备设置 `themeSchemeCustom`，`themeScheme` 以 `custom:<id>`
引用。读侧按不可信输入校验，失效引用回落默认方案；主按钮文字按 Radix 例外表自动定
（Sky / Mint / Lime / Yellow / Amber 用深色）。

## 方案令牌映射

默认方案 Slate · Indigo 的浅/深取值由 `themeSchemes.ts` 映射生成；下表是令牌与 Radix 阶的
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
| `graph-edge-hi`（白板默认连线） | neutral7 |

论文列表当前条目使用 `accent` 10% 浅底，并保留文字颜色。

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

令牌结构：`renderer/themes/shared/tokens.css` 的 `@theme` 与 `:root[data-theme="dark"]` 提供非方案
令牌（语义色、阴影、字号、字体等）；方案令牌由 `themes/shared/theme-default.generated.css` 提供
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
  `ui/Button`。variant 只有三档且只表达语义：`default`=主操作实底 / `ghost`=次级与图标钮 /
  `destructive`=危险确认；size：`default`/`sm`/`xs`/`lg` 与图标钮 `icon`(32)/`icon-sm`(28)/
  `icon-xs`(24)/`icon-2xs`(16)。图标钮写 `variant="ghost" size="icon*"` 并给 `aria-label` 与 `title`。
  形状差异通过主题部件传入 className，不登记为特例。className 禁止重绘
  底色 / 文字色 / 边框去模拟别的变体（需要实底就换 `default`，需要红底就换 `destructive`）。
  危险态图标钮、选中态等着色由主题部件提供。色板钮的内容色块跟随数据。size 档的 `[&_svg]:size-*` 会覆盖子图标的
  `size` 属性，图标不手写尺寸。
- **图标**：操作钮（工具栏 / 面板 / 行内 / 空态 / 重试 / 加载更多 / 设置页动作）首个子元素放
  lucide 图标。保持纯文字的只有三类：对话框取消 / 确认对（经 `DialogFooter`）、文字即数据的行
  选择钮（条目名、历史词、面包屑名）、没有贴切图标语义的态（录制按键、纯加载文案）。
  禁止用字符充当图标（`←` `−` `□` `×` `✕` 一律换 lucide）。
- **胶囊选择钮**：`ui/Chip`（`selected` / `dimmed` 表状态，`size="xs"` 为对话框内候选项）。
- **搜索框**：`ui/SearchField`——`size`: `field` 面板与浮层内 / `lg` 录入页 / `hero` 检索页主
  搜索条；`icon` 换前导图标（URL 录入用 Globe），`children` 放输入框后的行内控件。
- **条件类名一律 cn()**。JSX 的 `className` 和 `cn()` 参数中禁止用模板字符串或字符串加法生成类名，包括条件分支。静态类名用普通字符串，多个类名分别传入，如 `cn('flex', skin.label, active && skin.active)`。单个动态类名用完整类名映射，避免拆成多个参数。
  把 `Button` 经 `render` 交给第三方
  原语时，外观类写在 `Button` 的 className 上、不同时传给原语：原语按字符串拼接合并，不消解
  冲突，而样式表里 `.border-0` 排在 `.border` 之后会胜出。
- **菜单**：面板用 `themes/shared/menu.ts` 的 `MENU_PANEL_CLS`，条目用 `menuItemCls(active)`，
  分组线用 `MENU_SEPARATOR_CLS`；radix Content/Item 与手写浮层同源消费。
- **输入（禁裸 `<input>`/`<textarea>`/`<select>`，禁自造字段常量）**：文本字段一律
  `ui/Input` / `ui/Textarea`，`size` 六档——`field` 设置页与弹窗常规字段 / `lg` 新增论文弹窗系
  大字段 / `inline` 列表行与清单内就地编辑 / `prop` 属性卡值列（无边框）/ `bare` 容器自己承担
  边框时的内嵌输入 / `underline` 选择器与名称输入的下划线形态（仅下框线、无图标）。刻意设计的
  形态不算手搓漂移，只能收编定义、不能改变外观。`ui/Select` 触发器与 `SearchField` 外壳同源取
  `inputVariants({ size })`；需要外观类而不是组件时同样取 `inputVariants`。复选框 `ui/Checkbox`、
  滑杆 `ui/Slider`、下拉 `ui/Select`；数字 `ui/NumberInput` 的 `fieldClassName` 只传额外类。
- **分隔线**：`ui/Divider`（横/竖）；**空态**：`ui/EmptyHint`（卡片式提示块）。
- **模态**：`ui/ModalShell`（壳）+ `widget/DialogFooter`（底钮行：取消 / 确认对，左侧
  附加钮作 children 加 `mr-auto`）+ `widget/ConfirmDialog`（危险确认），z 走 `themes/shared/overlayZ.ts`。
  弹窗内不再手写底部按钮行；非模态的紧凑浮层直写 `<Button size="sm">`。
- **z 层级**：一律从 `themes/shared/overlayZ.ts` 取档，禁止裸写 `z-40/z-50`（菜单/浮层新档位先在阶梯登记）。

### 特例清单（允许手写的登记处）

| 位置 | 原因 |
| --- | --- |
| `ui/` 原语自身实现（Switch/Select/Segmented/PartialDateInput 等） | 组件即为原语本体，无再包装对象 |
| `features/markdown/components/MarkdownToolbar.tsx` 内 `BubbleButton` | 浮条工具栏 h-6 密度形态，属编辑器内部件（已改用 Button 包装，允许模块内私有） |
| `settings/components/AnnColors.tsx` Sketch 色卡 | 独立设计定稿：深色卡（14px 圆角、白描边、深阴影），不受面板令牌约束 |
| `features/latex/components/LatexDockviewPanels.tsx` 工作区页签（标题钮与关闭钮） | 未保存圆点与关闭符的切换、焦点样式由各主题 `editor.css` 的页签状态类承担，`Button` 形态不适配 |
| `<input type="file" className="hidden">` | 无视觉形态，由相邻的 `Button` 触发文件选择 |
| `features/pdf/components/toolbar/PenSlider.tsx` 笔宽滑条 `<input type="range" class="pen-range">` | 画笔工具自绘填充轨道（`--pb-fill`），与 `ui/Slider` 外观不同源 |
| 列表行网格 `pl-pane-label` / `pl-pane-attach` | 与 `ListPane.PANE_PAD_X` 数值契约耦合，见组件注释 |

### 检查命令（验收/自查用）

```bash
# 裸 <button>（应为 0；ui/ widget/ 原语自身实现与特例清单登记项除外）
grep -rn "<button" src/renderer --include="*.tsx" | grep -vE "components.(ui|widget).|LatexDockviewPanels" | wc -l
# 裸 input/textarea/select（逐条核对，只应剩特例清单登记项）
grep -rnE "<(input|textarea|select)" src/renderer --include="*.tsx" | grep -vE "components.(ui|widget)."
# Button 已删除的变体（应为 0）
grep -rnE "variant=\"(outline|link|secondary)\"" src/renderer --include="*.tsx" | wc -l
# 字段外观常量（应为 0：字段一律走 ui/Input 的 size 档）
grep -rnE "themes/shared/formField|FIELD_CLS|INLINE_INPUT_CLS|PROP_FIELD_CLS" src/renderer | wc -l
# className 手拼（应为 0）
grep -rnE "className=\{\"[^\"]*\" \+|className=\{\`" src/renderer --include="*.tsx" | grep -vE "components.(ui|widget)." | wc -l
# 任意值圆角/字号（应为 0）
grep -rE "rounded-\[[0-9.]+rem\]|text-\[[0-9.]+rem\]" src/renderer --include="*.tsx" | wc -l
```

图标政策无法用 grep 判定（需看 JSX 子元素），按「图标」条的三类豁免在评审时核对。


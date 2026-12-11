# 开发指南

本文件汇总技术栈、主要目录和渲染层约定，并索引专题文档。通用开发规则、代码风格与技术栈精简摘要见 `AGENTS.md`。

## 分册索引

| 分册 | 内容 |
| --- | --- |
| [ipc-contract.md](./ipc-contract.md) | IPC 契约（四处同步）、通道与错误契约、事件表 |
| [search-architecture.md](./search-architecture.md) | 搜索源架构（能力表 / 查询契约 / 各源映射 / 高级搜索 UI / 聚合规则） |
| [extract-pipeline.md](./extract-pipeline.md) | 后台提取管线（任务表即队列 / 数据流 / 抢占 / 进程池与恢复 / 文件） |
| [window-architecture.md](./window-architecture.md) | 双窗口与浏览器式阅读窗（窗壳 / WebContentsView / 拖出拖入 / 预览抽屉） |
| [known-boundaries.md](./known-boundaries.md) | 已知边界（数据层 / 图谱 / 图表·公式·导出 / 字体 / schema / 存储迁移） |
| [storage-model.md](./storage-model.md) | 存储模型（云端域/设备域两域判据与清单 / 三库形态 / 同步契约） |

## 技术栈

| 层 | 选型 |
| --- | --- |
| 前端 | React 19 + TypeScript（strict），electron-vite 构建 |
| 样式 | Tailwind CSS v4（`@theme` 令牌） |
| UI 状态 | Zustand；服务端数据 TanStack Query |
| 图标 | lucide-react（具名按需导入） |
| 文库图谱 | graphology 管理论文与标签的关系，Sigma 通过 WebGL 渲染，d3-force 驱动力导向布局。也可切换为环形布局 |
| 系统右键菜单 | electron-context-menu（ESM-only，主进程动态 import；中文 labels；BrowserWindow 全局挂 + WebContentsView 逐个挂，destroyed 自清理） |
| 输入遮罩 | react-imask（imask 模式 `0000{/}00{/}00`，出版日期单框遮罩 + react-day-picker 弹层） |
| 画布 | @excalidraw/excalidraw（.excalidraw 官方 JSON 作为附件类型；阅读窗 ReaderExcalidraw 分支，编辑器 dynamic import 懒加载 chunk；中文界面/主题跟随；自动保存防抖 800ms 同笔记） |
| 白板 | `.canvas` 附件采用 JSON Canvas 格式保存文本卡片、分组和连线，阅读窗支持自由布局编辑 |
| 图片预览 | react-zmage（Inspector 图表图集，命令式 `Zmage.browsing`；样式在 main 入口引入） |
| 后端 | Node/TS；SQLite 用 better-sqlite3@13（同步 API，N-API 预编译随 npm 包分发，无 @types 之外编译步骤） |
| PDF 显示 | pdf.js：每标签一个文档 Worker（Comlink RPC；解析/取文/光栅都在 Worker，主线程只做 DOM 与 bitmaprenderer） |
| 后台 PDF 处理 | `domains/extract/pipeline/worker.ts`（UtilityProcess：pdfium wasm 光栅/文本 + 8× 两段式裁剪）与 `pipeline/detectWorker.ts`（独立版面检测进程，PP-DocLayoutV3 onnxruntime-node，由 `detectPool.ts` 调度），版面检测和公式识别模型从设置页分别下载，任务由 `extract_tasks` 表驱动 |
| 日志 | electron-log（主进程 initialize 收敛渲染层；文件 `%APPDATA%/PaperBrain/logs/main.log`，1MB 轮转；新代码一律 `log.*` 带 scope，禁 `console.*`） |
| 数据目录 | 实际位置由 `userData/storage-location.json` 明确记录（库 / 附件 / 图表 / 字体）；`userData/storage` 是设置页可选的标准位置；日志与 Electron 缓存始终留在 userData 根 |

首次启动且没有存储配置或完成标记时，独立启动页提供“创建新库”和“打开已有库”入口；有效配置直接启动主窗。已有有效配置证明设置已完成，并补写缺失的完成标记。此后配置缺失进入独立恢复页，可定位原库、选择其他库，或明确在空目录新建。输入路径停顿 500ms 后检查；选库检查只读、不保存配置、不创建数据库或启动后端，检查通过后需明确确认使用已有库或新建数据库并启动。配置缺失、读取错误、格式无效、目录缺失、读写失败和数据库损坏分别提供恢复操作。目录选择使用系统文件夹选择器，位置定位使用系统文件管理器；启动页在存储确认前关闭时不初始化后端，没有窗口后应用退出。用户确认启动后，数据库结构补齐和启动修复按当前应用逻辑执行。

开发运行环境为 Electron，使用 `npm run dev` 启动。不写单元测试，新增依赖需有明确理由。开发规则与 Git 提交规范见 [AGENTS.md](../AGENTS.md)。

## 数据库版本与发包

开发期间可以反复修改 Drizzle 表定义和回填逻辑，用独立的开发库验证。各库的已登记结构版本沿用上一次发布的版本。

- **首次启用版本管理的发布包**以本次发包的最终结构确定三个库各自的 `v1.ts`，并运行 `npm run db:check`。
- **含结构变更的后续发布包**在发包前按库汇总自上次发布以来的表结构改动及数据回填。每个受影响的库只递增一次，例如把文库本轮改动合并进 `src/main/infra/db/migrations/server/v2.ts`，并在 `migrations/index.ts` 登记。其他库沿用已有版本。
- **纯应用更新**沿用三个库的结构版本。

新迁移登记后，发包前运行 `npm run db:check`，核对从 v1 经已登记步骤升级后的结构与本次新装库一致。已经随包发布的版本文件保持冻结，新的结构变更进入下一批迁移。

## 目录结构

```
src/
├── main/                        # 主进程（按域垂直分区）
│   ├── app/                     # 装配与生命周期：main.ts（Electron 入口）/ backend.ts（initBackend + 端口装配）/ ipc.ts（命令总表）/ welcome.ts（存储位置解析与旧副本回收）/ events.ts（广播+壳手势）/ protocol.ts（pbimg://）/ workflows/（跨域流程编排）
│   ├── windows/                 # mainWindow（外链守卫）/ preview（悬浮 WebContentsView）/ chatWindow（agent 独立聊天窗）/ theme / appIcon
│   ├── tabs/                    # 阅读窗壳管理：registry（四表+分屏+退出门控）/ shell（壳生命周期+view 几何）/ drag（拖出/拖入手势）/ index（标签 CRUD 与分屏门面）
│   ├── infra/                   # 基础设施
│   │   ├── core.ts              # Core（dataDir+handle）/ Emitter 公共 DI 类型
│   │   ├── paths.ts             # 附件磁盘路径唯一构造点（resolveFolder / attachmentPath 守卫）
│   │   ├── storageConfig.ts     # 存储位置配置（userData/storage-location.json 读写与解析）
│   │   ├── cache.ts             # 本机缓存（dataDir/cache.json，lowdb 原子写）
│   │   ├── proxy.ts             # 应用级代理（统一出口 session + appFetch）
│   │   ├── db/                  # SQLite 连接装配与 Drizzle 表定义，ddl.ts 生成新装库结构，migrations/ 管理三库版本迁移
│   │   └── merge/               # 文库记录三方合并（同步与 Zotero 迁入共用）
│   └── domains/                 # 业务域（每域 service+repo+commands.ts；跨域消费走域门面 index.ts）
│       ├── papers/              # 条目 CRUD/外部元数据入库/引用/标注/标签/分组（service.ts + repos/{papers,annotations,groups,venues,easyScholar,tagPrune} + easyScholar.ts 期刊等级查询调度 + markdown 导出 + commands.ts + index.ts 门面）
│       ├── attachments/         # 附件全生命周期：入库复制、清单与文件操作（改名/移动/删除/启动修复）、PDF 读取、笔记/画布、提取/翻译副作用编排（service.ts + repos.ts + commands.ts + index.ts 门面）
│       ├── download/            # PDF 下载（arXiv 定向/网页直链、进度与取消事件、附件行替换）（service.ts + types.ts + commands.ts + index.ts 门面）
│       ├── zotero/              # 本地库导入、Connector、网页题录与 BibTeX 转换器（migration.ts / connector.ts / translatorServer/ / commands.ts）
│       ├── storage/             # 存储位置迁移（service.ts=校验/冻结/复制/核对，commands.ts=查询·选择·探测·迁移·取消·重启）
│       ├── reader/              # 阅读进度（service.ts + commands.ts）
│       ├── extract/             # 统一提取引擎 service.ts + 图表 figures.ts + 公式 formulas.ts + 大纲 outline.ts + 正文 paperText.ts + 检测池 detectPool.ts + 标注 PDF annotatedPdf.ts + pipeline/{worker,grouping,png} + repos/{extractTasks,figures,formulas,references,layoutCache} + commands.ts + index.ts 门面
│       ├── agent/               # ACP 批注面板（index.ts 门面 + adapter 连接池 + mcpBridge/mcpServer + chatTools/canvasTools 工具面 + probe/registry 探测 + sessions + repos/chats.sqlite + commands）
│       ├── search/              # 检索大域（net / local 两子域，commands.ts 各子域一份）
│       │   ├── net/             # 网络论文检索（sources/ 六源（含 pubmedXml.ts XML 解析）+ registry.ts 注册表 + index.ts 门面 + run.ts 查询 + repos.ts 缓存 + http.ts 出站封装 + queryTerms.ts 条件组装 + commands.ts）
│       │   └── local/           # 本地文库全文检索（worker.ts 检索进程 + library.ts 编排 + schema/indexing/scanning/query 四件 + excerpt.ts 摘录 + typosuggest.ts 拼写候选 + client.ts 主进程 RPC 门面 + protocol.ts + commands.ts）
│       ├── translate/           # 翻译编排（service.ts + pipeline/{llm,engines,skipMerge,terms,backfill,blocks,formula} + semaphore 动态并发闸 + repos + commands.ts + index.ts 门面）
│       ├── canvas/              # 画布编排（service.ts + core/{normalize,expandElements,describe} + types + commands；agent 画图工具后端）
│       ├── fonts/               # 自定义字体（service.ts + commands.ts）
│       ├── rss/                 # RSS 订阅（service.ts + fetcher + filter + repos + commands）
│       ├── settings/            # 应用配置（service.ts=设置表读写（patch 合并语义）+ commands.ts）
│       ├── wordbook/            # 词句收藏（repos.ts + commands.ts）
│       ├── latex/               # LaTeX 工作区（Tectonic 安装/编译、文件树、临时 PDF 预览）
│       ├── cloudDocs/           # 云文档服务（feishu / googleDocs / tencentDocs）
│       ├── sync/                # 自备存储同步（service/engine + backends/{webdav,s3,r2} + commands）
│       └── updater/             # 应用更新（检查、下载与安装）
├── preload/
│   └── index.ts                 # contextBridge 暴露完整 window.api（方法表）
├── shared/
│   ├── api.d.ts                 # window.api 类型契约（main/preload/renderer 三方引用）
│   ├── types.ts                 # 领域类型唯一事实源（renderer 的 @shared/types）
│   ├── zotero.ts                # Zotero 专属跨进程接口与类型
│   ├── sync.ts                  # 自备存储同步类型与设置选项
│   ├── cloudDocs/               # 云文档服务类型与提供方标识
│   ├── arxiv/                   # arXiv 域知识（domain.ts 契约 + taxonomy.ts 分类）
│   ├── lib/                     # 跨进程纯逻辑（annColors 色板 / layoutModel 版面契约 / latexWorkspacePreview / pdfiumChars / sanitize / fmtBytes / userAgent / settingsMeta / themeSchemes）
│   └── search/                  # 检索契约（filters.ts 筛选契约单点；net/ 网络检索结果、来源能力、API Key 键名和来源 id；local/ 本地检索结果与索引进度）
└── renderer/                    # 渲染层（完整 Vite 项目，代码直接在 renderer/ 下；根级 lib/store/styles/hooks 默认跨域共享）
    ├── index.html / tabs.html / reader.html / agent.html # 主窗 / 阅读窗壳 / 文档视图 / 聊天窗
    ├── feishu-editor.html / ghost.html # 飞书编辑器 / 标签拖拽预览
    ├── shims.d.ts               # 环境类型声明（?url / ?worker）
    ├── public/                  # fonts/（预置字体目录即真相）vendor/ assets/
    ├── app/                     # 壳层域：窗口入口 main.tsx / tabs.tsx / reader.tsx / agent.tsx 留根
    │   ├── components/          # App / TabsApp / ChatApp / SearchPage / Rail / RailProgress / RailEmptyCard / TopBar / WindowControls / TagsSection / TitlebarControls
    │   └── hooks/               # useApp（组合上下文）
    ├── components/              # 全局公共层：ui/（单控件 26 个：Badge / Button / Checkbox / Chip / Divider / EmptyHint / FileIcon / InfoTip / Input / MarkdownInput / MathText / ModalShell / NumberInput / PartialDateInput / Radio / ScrollPane / SearchField / SectionCard / Segmented / Select / Slider / Spinner / Switch / Tabs / Textarea / Tooltip）+ widget/（组合件：CloudDocsActions / CodeBlock / ConfirmDialog / DialogFooter / ErrorBoundary / SearchSkeleton / file-tree）
    ├── features/                # add / agent / annotations / cloud-docs / extract / graph / groups / latex / papers / pdf / reader / rss / search / settings / tags / translate / wordbook / zotero
    │   │                        #   域内四层 components/ hooks/ store/ lib/；域内不嵌域（papers/inspector 为特例；search 按 net/local 功能分组）；annotations=批注域、pdf=PDF 文档引擎与页面渲染域
    │   │                        #   专有目录保持：agent/ai-elements/（消息流展示组件）、pdf/pdfWorker/（pdfDocWorker 入口 + pdfDocCtx/pdfDocCitation/pdfDocRender/pdfDocQuote/pdfAnchorMatch/pdfDocTypes/pdfDocApi + pdfClient RPC 客户端）
    │   │                        #   papers/store/{listColumns,figureJobs,attachments,windowRev}；settings/ui.tsx=设置域专属原语（SettingRow/GroupCaption）；reader/components/：ReaderMarkdown（md 笔记）/ ReaderExcalidraw+ExcalidrawEditor（画布，懒加载 chunk）
    ├── hooks/                   # 跨 feature 共享 hook（useGroupToggle）
    ├── lib/                     # 跨域共享逻辑与工具（ipc / logger / theme / toast / paper / paperPayload / pdfTheme / fonts / settings / mdShortcuts / mdToolbarPref / agentIcons / tagTree / cn / useSettledWidth / pageGeometry / useDismiss / mermaid / monaco）
    ├── store/                   # 跨域共享状态（store / downloads / pdfDownload / projectProgress）
    └── styles/                  # 样式单一事实源：index.css（@theme 令牌）+ menu.ts（MENU_PANEL_CLS / menuItemCls / MENU_SEPARATOR_CLS）+ overlayZ.ts（浮层 z 阶梯）+ cloudDocs.ts（云文档焦点环）
resources/                       # 应用资源
├── icons/                       # 应用图标（asar 外随包分发）
├── translator-server/           # Zotero 题录转换服务（asar 外随包分发）
└── models/                      # 本地模型文件（版面检测 PP-DocLayoutV3、公式识别 FormulaNet）
.tmp/                            # 临时脚本（用完即删）
out/                             # electron-vite 产物（可随时删）
```

版面检测与公式识别模型从设置页下载到设备上的模型目录，默认位置为 `userData/models`。安装包仅将 `icons/` 和 `translator-server/` 配置为 `extraResources`。

`package.json` 的 `dependencies` 仅存放无法随 `out/main` 内联的运行时外置依赖（原生模块、运行时从磁盘加载的 WASM/可执行文件、独立子进程脚本入口等），其余纯 JS 依赖均置于 `devDependencies`，由 `electron-vite` 编译内联并树摇，避免 `electron-builder` 将其 `node_modules` 打入安装包。

## 主进程域依赖

- 方向：`app/（backend/workflows）→ domains → infra/shared`；域之间不互相 import 实现，跨域读走域门面，跨域副作用走注入端口或 `app/workflows`。
- 别名：`@main/` = `src/main/`、`@shared/` = `src/shared/`、`@renderer/` = `src/renderer/`；跨目录导入一律走别名，禁 `..` 相对路径（ESLint `paperbrain/imports-boundary` 强制）。
- 域 index 门面：每个域（含 cloudDocs 的 feishu/googleDocs/tencentDocs 子域、search 的 net/local 子域）一个 `index.ts` 只做转出，跨域消费只经 `@main/domains/<域>`；域外深引门面内部模块由 ESLint 报错。域内自身用 `@main/domains/<域>/<模块>` 直引。例外：`zotero/connector.ts` 的附件域整体作为依赖注入值传递，保留命名空间导入（行级豁免注释）。
- `import *` 只允许第三方（radix/pdfjs 等命名空间惯用法），项目内一律具名导入。
- 端口：`extract` 用 `AttachmentFiles` 读附件行；`attachments` 用 `AttachmentUsage`/`AttachmentHooks` 做标签占用与提取/翻译副作用；`download` 用 `PaperLocator`/`AttachmentSink` 取论文与登记附件。端口类型住各自域 `types.ts`，实现统一在 `app/backend.ts` 组装。
- 单向依赖：`papers → attachments`；`attachments` 不 import `papers`/`extract`/`tabs` 实现。
- 命令层只做参数收敛与转发；跨域顺序（下载后补提取、删附件、删论文、入库后补提取、LaTeX/Zotero 导入后补提取）集中在 `app/workflows/`。

## 渲染层约定

- 单向依赖：`features/ → components/ + lib/store/styles/hooks`；`app/` 挂载 features 并提供组合上下文（hooks/useApp）；`@renderer/` = `src/renderer/`，`@shared/` = `src/shared/`
- 目录形态：代码直接在 `src/renderer/` 下（无嵌套 src），html 入口与 `public/` 留 renderer 根；根级 `lib/ store/ styles/ hooks/` 默认跨域共享
- feature 四层：域内一律 `components/ hooks/ store/ lib/`（状态一律叫 store；lib=纯逻辑非 React 模块），没有的层不建空目录；单文件 store 以 `store/index.ts` 为模块本体留域内
- 域内不嵌域：子目录不构成子域（特例明示：papers/inspector、pdf/pdfWorker 专有目录）
- 公共层双域上收：`components/` 只放被两个及以上域使用的组件，单域专用留域内 `components/`；`components/ui/` 放单控件（对外是一个输入/选择/开关/容器件），`components/widget/` 放多组件组合件（对话框等界面区块）；非组件 ts 常量归 `styles/`（menu.ts / overlayZ.ts / cloudDocs.ts）
- 组件优先与按钮/图标/条件类名/菜单/输入/模态/z 层级的具体硬约定见 [style-guide.md](./style-guide.md)「组件优先」（Button 三档变体、操作钮带图标、禁裸 `<button>` 与裸输入、条件类名一律 cn()、菜单三件套、ui/Input 五档、Chip/SearchField/DialogFooter、ModalShell/ConfirmDialog、OVERLAY_Z 阶梯）
- AI 对话类 UI 优先取用 [shadcn AI Elements](https://ui.shadcn.com/docs/ai-elements) 组件：手动复制源码改造（radix 变体，不 npx），shadcn 令牌类改写为项目令牌；原子件入 `components/ui/`、组合件入 `components/widget/`（多域共用时），AI 消息域专用件留 `features/agent/components/ai/`；组件源码在 GitHub 仓库 `apps/v4/registry/bases/radix/ui`（文档页不含源码）
- 域间引用：渲染层不设域门面，跨 feature 直连具体文件（`@renderer/features/<域>/<文件>`），feature 内同层用 `./`
- 数据统一 `useApp()`；组件样式一律 Tailwind 工具类
- 无边框拖拽区：`data-drag-region` 属性（样式表全局规则转 `-webkit-app-region`），按钮区 `no-drag` 工具类
- 原生文件拖入：`@/lib/ipc` 的 `onDragDropEvent`（HTML5 合成 + `window.api.pathForFile`）

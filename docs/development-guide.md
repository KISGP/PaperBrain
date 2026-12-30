# 开发指南

本文件汇总技术栈、主要目录和渲染层约定，并索引专题文档。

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
| 画布 | @excalidraw/excalidraw（.excalidraw 官方 JSON 作为附件类型；阅读窗 ExcalidrawCanvas 分支，编辑器 dynamic import 懒加载 chunk；中文界面/主题跟随；自动保存防抖 800ms 同笔记） |
| 白板 | `.canvas` 附件采用 JSON Canvas 格式保存文本卡片、图片节点、分组和连线。在画布按 Ctrl+V 粘贴图片，原图存入论文的 `.assets`，`file` 节点保存相对路径。删除节点保留原图 |
| 图片预览 | react-zmage（Inspector 图表图集，命令式 `Zmage.browsing`；样式在 main 入口引入） |
| 后端 | Node/TS；SQLite 用 better-sqlite3@13（同步 API，N-API 预编译随 npm 包分发，无 @types 之外编译步骤） |
| PDF 显示 | pdf.js：每标签一个文档 Worker（Comlink RPC；解析/取文/光栅都在 Worker，主线程只做 DOM 与 bitmaprenderer） |
| 后台 PDF 处理 | `domains/extract/pipeline/worker.ts`（UtilityProcess：pdfium wasm 光栅/文本 + 8× 两段式裁剪）与 `pipeline/detectWorker.ts`（独立版面检测进程，PP-DocLayoutV3 onnxruntime-node，由 `detectPool.ts` 调度），版面检测和公式识别模型从设置页分别下载，任务由 `extract_tasks` 表驱动 |
| 日志 | electron-log（主进程 initialize 收敛渲染层；文件 `%APPDATA%/PaperBrain/logs/main.log`，1MB 轮转；新代码一律 `log.*` 带 scope，禁 `console.*`） |
| 数据目录 | 实际位置由 `userData/storage-location.json` 明确记录（库 / 附件 / 图表 / 字体）；`userData/storage` 是设置页可选的标准位置；日志与 Electron 缓存始终留在 userData 根 |

首次启动且没有存储配置或完成标记时，独立启动页提供“创建新库”和“打开已有库”入口；有效配置直接启动主窗。已有有效配置证明设置已完成，并补写缺失的完成标记。此后配置缺失进入独立恢复页，可定位原库、选择其他库，或明确在空目录新建。输入路径停顿 500ms 后检查；选库检查只读、不保存配置、不创建数据库或启动后端，检查通过后需明确确认使用已有库或新建数据库并启动。配置缺失、读取错误、格式无效、目录缺失、读写失败和数据库损坏分别提供恢复操作。目录选择使用系统文件夹选择器，位置定位使用系统文件管理器；启动页在存储确认前关闭时不初始化后端，没有窗口后应用退出。用户确认启动后，数据库结构补齐和启动修复按当前应用逻辑执行。

开发运行环境为 Electron，使用 `npm run dev` 启动。不写单元测试，新增依赖需有明确理由。开发规则与 Git 提交规范见 [AGENTS.md](../AGENTS.md)。

## 数据库版本与发包

**以上一次正式发包时各库实际发布的结构版本为基准。两次正式发包之间，每个库最多新增一个版本。** 开发分支上的提交、迁移登记、本地构建和开发库升级都不改变发包基准。

- **首次启用版本管理的发布包**以本次发包的最终结构确定三个库各自的 `v1.ts`，并运行 `npm run db:check`。
- **后续发布**分别核对 `server`、`local`、`chats` 三个库。上次发包为 vN 的库，若本轮需要迁移，唯一目标版本为 vN+1。将本轮全部结构变更和数据回填合并到该库的同一个迁移文件，在 `migrations/index.ts` 只登记一次。无需迁移的库沿用 vN。
- **开发期间**可以反复修改尚未发布的迁移。若开发库已经执行过该迁移，用上次发布版本的独立测试库重新验证完整升级路径，禁止为适配开发中间状态追加版本。
- **全文索引格式**由 `INDEX_FORMAT_VERSION` 独立管理。以上一次正式发包的索引格式为基准，只有需要重建已发布索引时才递增，同一发布周期最多递增一次。

例如，上次正式发包的主库为 v1，本轮已在 `server/v2.ts` 添加论文最后阅读时间。发包前又新增检索队列表，也写入同一个 `server/v2.ts`。只有 v2 正式发包后，下一轮主库迁移才可使用 v3。

发包前运行 `npm run db:check`，核对从 v1 经已登记步骤升级后的结构与本次新装库一致。正式发包后冻结随包发布的迁移文件，并以本次发布版本作为下一轮基准。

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
│       ├── translate/           # 翻译编排（service.ts 批量查缓存与调度翻译，backfill.ts 串行调度 pipeline/backfillWorker.ts 工作线程生成译文 PDF，原子替换后登记附件）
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
└── renderer/                    # 渲染层（完整 Vite 项目，代码直接在 renderer/ 下；根级 lib/store/themes/hooks 默认跨域共享）
    ├── index.html / tabs.html / reader.html / agent.html # 主窗 / 阅读窗壳 / 文档视图 / 聊天窗
    ├── feishu-editor.html / ghost.html # 飞书编辑器 / 标签拖拽预览
    ├── shims.d.ts               # 环境类型声明（?url / ?worker）
    ├── public/                  # assets/ 静态资源
    ├── app/                     # 壳层域：窗口入口 main.tsx / tabs.tsx / reader.tsx / agent.tsx 留根
    │   ├── components/          # App / TabsApp / ReaderApp / ChatApp / SearchPage / Rail / RailProgress / RailEmptyCard / TopBar / WindowControls / TagsSection / TitlebarControls
    │   └── hooks/               # useApp（组合上下文）
    ├── components/              # ui/ 基础控件（Badge、Divider、Drawer、ModalShell 等），widget/ 组合组件（DialogFooter、file-tree/ 等）
    ├── features/                # add / agent / annotations / cloud-docs / excalidraw / extract / graph / groups / latex / markdown / papers / pdf / rss / search / settings / tags / translate / whiteboard / wordbook / zotero
    │   │                        #   域内四层 components/ hooks/ store/ lib/；域内不嵌域（papers/inspector 为特例；search 按 net/local 功能分组）；annotations=批注域、pdf=PDF 阅读器、文档引擎与页面渲染，markdown=笔记页面与可复用的 Markdown 输入组件
    │   │                        #   专有目录保持：markdown/tiptap/（编辑器扩展、快捷键和内容转换）、agent/ai-elements/（消息流展示组件）、pdf/pdfWorker/（pdfDocWorker 入口 + pdfDocCtx/pdfDocCitation/pdfDocRender/pdfDocQuote/pdfAnchorMatch/pdfDocTypes/pdfDocApi + pdfClient RPC 客户端）
    │   │                        #   papers/store/{listColumns,figureJobs,attachments,windowRev}；settings/ui.tsx=设置域专属原语（SettingRow/GroupCaption）
    │   │                        #   app/components/ReaderApp 按附件类型懒加载 pdf、markdown、excalidraw、whiteboard 和 latex 的入口。
    ├── hooks/                   # 跨 feature 共享 hook（useGroupToggle）
    ├── lib/                     # 跨域共享逻辑与工具（ipc / logger / toast / paperPayload / fonts / settings / cn / useSettledWidth / pageGeometry / penStroke / useDismiss / monaco）
    ├── store/                   # 跨域共享状态（store / downloads / pdfDownload / projectProgress）
    └── themes/                  # index.css 组装样式，runtime.ts 管理主题状态，layout.ts 提供布局策略
        ├── shared/              # 共享令牌、窗口与内容渲染约束、菜单结构与浮层层级
        ├── parts/               # 配对两套主题的同名部件
        ├── classic/             # 经典主题
        └── glass/               # 玻璃主题
resources/                       # 应用资源
├── icons/                       # 应用图标（asar 外随包分发）
└── translator-server/           # Zotero 题录转换服务（asar 外随包分发）
.tmp/                            # 临时脚本（用完即删）
out/                             # electron-vite 产物（可随时删）
```

设置页将 PP-DocLayoutV3 版面检测模型和 FormulaNet 公式识别模型下载到设备模型目录，默认路径为 `userData/models/<模型目录>-<revision前8位>/`。目录名、固定版本和文件校验信息由 `src/main/domains/extract/modelAssets.ts` 定义。安装包仅将 `icons/` 和 `translator-server/` 配置为 `extraResources`。

`package.json` 的 `dependencies` 仅存放无法随 `out/main` 内联的运行时外置依赖（原生模块、运行时从磁盘加载的 WASM/可执行文件、独立子进程脚本入口等），其余纯 JS 依赖均置于 `devDependencies`，由 `electron-vite` 编译内联并树摇，避免 `electron-builder` 将其 `node_modules` 打入安装包。

## 主进程域依赖

- 方向：`app/（backend/workflows）→ domains → infra/shared`；域之间不互相 import 实现，跨域读走域门面，跨域副作用走注入端口或 `app/workflows`。
- 域门面由 index.ts 集中转出。域内直接引用实现，跨域副作用由端口或工作流协调。
- 端口：`extract` 用 `AttachmentFiles` 读附件行；`attachments` 用 `AttachmentUsage`/`AttachmentHooks` 做标签占用与提取/翻译副作用；`download` 用 `PaperLocator`/`AttachmentSink` 取论文与登记附件。端口类型住各自域 `types.ts`，实现统一在 `app/backend.ts` 组装。
- 单向依赖：`papers → attachments`；`attachments` 不 import `papers`/`extract`/`tabs` 实现。
- 命令层只做参数收敛与转发；跨域顺序（下载后补提取、删附件、删论文、入库后补提取、LaTeX/Zotero 导入后补提取）集中在 `app/workflows/`。

## 本地附件一致性

- `attachments/reconcile.ts` 负责启动、访问、聚焦和文件监听的条目级核对。外部删除保留登记。先按物理身份匹配移动，再用唯一的非空内容摘要辅助判断。原路径仍对应原物理文件时保留原身份。跨论文移动不迁移关联。
- `attachments/snapshot.ts` 在发布时记录初始身份，供下次扫描识别连续移动。设备库的 `attachment-snapshot:<item>` 只描述本机最近观察，跨设备同步仍使用自己的共同基线。
- `infra/files/` 提供路径逐段检查、文件版本、稳定签名、流式摘要和排他发布。硬链接不可用时使用排他句柄分块复制。外部进程仍可能在检查后修改路径，无法确认归属时保留恢复文件。
- `attachments/mutations.ts` 处理改名、移动、删除、明确同名新建、内容更新和 PDF 下载替换。在本机库的 `attachment-mutation:<item>` 保存未完成操作。删除前固定原 ID 集合并隔离磁盘对象。回收期间同一条目的冲突写入会失败，调用方应刷新后重试。
- `attachments/cleanup.ts` 在清除恢复记录前持久化已删除身份的本机清理任务。提取数据和图表目录清理可重复执行，失败任务在下次启动或后续删除时重试。
- `attachments/naming.ts` 负责新建编号和编辑恢复。长任务在准备前通过 `captureAttachmentTarget` 记录目标 ID 和版本，完成后通过 `commitAttachmentDraft` 按创建、恢复、更新或替换语义提交。提交入口清理接管的暂存文件，任务在移交前失败时自行清理。编辑保存使用 `saveAttachmentText` 比较原文。
- 普通同步在设备库的 `sync-path-recovery` 保存路径操作计划，在文库事务中写入提交标记。恢复时核对两侧签名后清理。冲突裁决使用独立计划和同事务标记，无法确认时保留文件并阻止冲突写入。Overleaf 保留自己的远端裁决和基线。
- `infra/documentFiles.ts` 按已登记附件 ID 管理编辑归属，路径索引用于磁盘操作和临时会话。批量移动先确认各个来源，再更新归属。编译入口、工作区配置与文档内引用仍按路径解释。
- 回归时使用独立库和临时目录，核对实际内容、附件 ID、主附件和批注。覆盖原路径复用、路径交换、重复内容、回收失败、登记事务失败、启动恢复、过期下载和双窗口草稿。不要用生产资料库做故障注入。

## 渲染层约定

- 单向依赖：`features/ → components/ + lib/store/themes/hooks`；`app/` 挂载 features 并提供组合上下文（hooks/useApp）；`@renderer/` = `src/renderer/`，`@shared/` = `src/shared/`
- 应用主题由 `themes/runtime.ts` 将设备上的选择写入根节点 `data-ui-style`。`themes/index.css` 负责组装共享样式并并列引入 `themes/classic/index.css` 与 `themes/glass/index.css`。两套主题只在自己的作用域内生效，互不引用。设置页预览按卡片的 `data-preview` 独立展示两种风格。
- 视觉样式归属和新增控件流程见[双主题开发与审计](./style-guide.md#双主题开发与审计)。单独调整玻璃阅读器控件时先查 `themes/glass/parts/pdf.ts`，容器布局见 `themes/glass/pdf.css`。涉及组件挂载或尺寸计算时，通过 `themes/layout.ts` 的 `ThemeLayout` 契约和各自的 `layout.ts` 提供策略。工作区通过 `useThemeLayout()` 读取策略，共用业务状态和操作逻辑。
- 目录形态：代码直接在 `src/renderer/` 下（无嵌套 src），html 入口与 `public/` 留 renderer 根；根级 `lib/ store/ themes/ hooks/` 默认跨域共享
- feature 四层：域内一律 `components/ hooks/ store/ lib/`（状态一律叫 store；lib=纯逻辑非 React 模块），没有的层不建空目录；单文件 store 以 `store/index.ts` 为模块本体留域内
- 域内不嵌域：子目录不构成子域（特例明示：papers/inspector、pdf/pdfWorker 专有目录）
- 公共层双域上收：`components/` 只放被两个及以上域使用的组件，单域专用留域内 `components/`；`components/ui/` 放单控件（对外是一个输入/选择/开关/容器件），`components/widget/` 放多组件组合件（对话框等界面区块）。跨域菜单结构和浮层层级归 `themes/shared/menu.ts` 与 `themes/shared/overlayZ.ts`。云文档布局归 `features/cloud-docs/components/layout.ts`。
- 组件优先与按钮/图标/条件类名/菜单/输入/模态/z 层级的具体硬约定见 [style-guide.md](./style-guide.md)「组件优先」（Button 三档变体、操作钮带图标、禁裸 `<button>` 与裸输入、条件类名一律 cn()、菜单三件套、ui/Input 五档、Chip/SearchField/DialogFooter、ModalShell/ConfirmDialog、OVERLAY_Z 阶梯）
- AI 对话类 UI 优先取用 [shadcn AI Elements](https://ui.shadcn.com/docs/ai-elements) 组件：手动复制源码改造（radix 变体，不 npx），shadcn 令牌类改写为项目令牌；原子件入 `components/ui/`、组合件入 `components/widget/`（多域共用时），AI 消息域专用件留 `features/agent/components/ai/`；组件源码在 GitHub 仓库 `apps/v4/registry/bases/radix/ui`（文档页不含源码）
- 域间引用：渲染层不设域门面，跨 feature 直连具体文件（`@renderer/features/<域>/<文件>`），feature 内同层用 `./`
- 数据统一使用 `useApp()`。业务组件只保留结构、功能约束和状态选择。视觉类从 `themes/parts/<域>` 具名导入，使用 `cn()` 合并。涉及界面的变更还需按审查清单复核动态样式。
- `paperbrain/no-classname-concat` 禁止在 JSX 的 `className` 和 `cn()` 参数中用模板字符串或字符串加法生成类名。用 `cn('flex', skin.label, className)` 分别传入完整类名。原生 DOM 赋值不在此规则范围内。
- `npm run lint` 先执行 `npm run lint:eslint`，通过后执行 `npm run lint:themes`。两项可单独运行。项目自定义 ESLint 规则放在 `tools/`，由 `eslint.config.mjs` 注册。跨文件主题检查由 `tools/check-themes.mjs` 执行。
- 无边框拖拽区：`data-drag-region` 属性（样式表全局规则转 `-webkit-app-region`），按钮区 `no-drag` 工具类
- 原生文件拖入：`@/lib/ipc` 的 `onDragDropEvent`（HTML5 合成 + `window.api.pathForFile`）

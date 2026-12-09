# 已知边界

> 返回 [development-guide.md](./development-guide.md)（技术栈 / 目录树 / 渲染层约定）。

- 数据层：item 为条目抽象（items/papers 双表共享 nanoid 主键），pdf 只是附件之一（attachments 1:N，类型即扩展名）；标签是字典（tags + item_tags 联接）；FK ON 守门 + 显式级联删除；两域三库布局与软引用规则见 [storage-model.md](./storage-model.md)（drizzle.ts 是唯一事实源）
- 文库图谱已支持论文与标签的二维网络，以标签挂接关系连边。力导向和环形布局在渲染层计算，视图支持节点拖拽、缩放和标签聚焦。独立的 `recompute_graph` 命令仍返回功能暂未提供的错误。
- 文库取数走窗口分页：字典（标签/分组/来源/分组计数/标签子树计数）随 `dict_load` 下发，论文行由 `papers_query` 按区段取（筛选与全库排序在主进程完成，排序 id 序按「查询键 + 数据版本」缓存）；渲染层滚动条按全库总数撑开，未加载区段渲染等高空骨架，可视区变化时补页。检索页提供本地文库全文检索，覆盖论文元数据、标签、分组、批注、提取结果及支持的附件文字；列表保留列排序与分组/标签视图，加成员弹层的候选搜索走同一窗口查询的题名/作者子串。
- 图表提取：pdfium wasm（`@hyzyla/pdfium` raw module）光栅 + FPDFText 行框 + PP-DocLayoutV3（onnxruntime-node，设置页下载）+ 阅读序分组（`extract/grouping.ts`），检测到的图/表全部提取（caption 尽力附加），裁剪 8× 两段式；失败即终态不自动重试（attempts/last_error 只记录）；SegMoTE 类“题注检测框分数弱”的表格题注挂接不保证
- 公式提取：阅读窗点选先按需检测当前页，命中展示公式后只识别该区域并保存 LaTeX 与位置；Markdown 导出复用已保存位置结果，并经同一队列与 UtilityProcess 补齐整份附件缺项。已保存的公式位置可从版面缓存还原；MCP `list_formulas` 返回主 PDF 的展示公式。
- Markdown 导出：附件行右键将任意 PDF 转成同目录 Markdown；缺失的图表、参考文献与公式结果通过提取任务引擎补齐，正文按 V3 文本框归属与分栏，PDF.js 文本坐标只用于框内匹配和排序；图表引用 PDF 旁 `.figure/<attachmentId>` / `.table/<attachmentId>` 裁剪目录。
- 阅读页由 pdf.js 绘制（每标签文档 Worker，ImageBitmap 回主线程上屏），与后台提取的 pdfium 引擎相互独立；后台提取工作进程崩溃/被杀只影响当前任务（遗留 running 行由启动修复回收）。
- pdf.js 渲染失败不回退其他引擎：页面显示错误态（可用系统程序打开原文件）
- 预置字体 = Google Fonts css2 分片直链（仅 Noto Serif SC 可变字重，源回退链 fonts.googleapis.cn → fonts.font.im → fonts.googleapis.com）；无本地字体资产，三源均不可达时静默回落系统栈，已用分片由 Chromium 磁盘缓存跨启动复用
- 三库（server/local/chats）各自维护 `PRAGMA user_version`，结构版本在发包前按受影响的库递增。应用在升级前备份，从库的当前版本逐级执行，最后一步在事务内核对表、列、索引和视图后提交。表重建步骤在提交前执行 `foreign_key_check`。版本高于本机或已有业务表且版本为 0 时，启动引导页显示错误。`npm run db:check` 用各库 `v1.ts` 的冻结建库 SQL 建立迁移起点，与新装库比较结构，也覆盖备份、回滚和重启续跑。检索域 `library_search_*` FTS 表由 `index_format` 自管重建。见 [数据库版本与发包](./development-guide.md#数据库版本与发包)。
- 存储根可在设置页迁移：「更改位置」先开应用内弹窗（弹窗内选存放文件夹 → 预填「上级文件夹/PaperBrain」，最终路径可编辑并实时校验可写性与空间）→ 关阅读标签/结束 agent 进程/停提取 → WAL checkpoint → 复制并核对文件数与字节 → 写配置 → 重启；迁移期间 IPC 写命令被写锁拒绝，成功后旧副本在新进程启动时移入回收站。存储未就绪时主窗带 `?boot=welcome` 参数进引导页（不初始化后端、不显示主界面），引导期间关窗即退出。设置页通用分类「打开引导」可在运行中换库（不迁移数据、原库保留原位），确认后主进程延时自动重启生效。

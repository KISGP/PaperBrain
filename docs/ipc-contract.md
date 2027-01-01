# IPC 契约（唯一通道）

论文标题翻译使用 `translate_paper_title`，传入 `paperId`、原题 `title` 和旧译文 `previous`。传入 `value` 时保存手动编辑，否则使用当前句子引擎。列表批量任务由 `title_batch` 控制，操作为 `missing/all/retry/cancel/status`。启动时必须传入当前列表的 `filter`，全库显式传 `null`，分组和标签沿用列表全选范围。重试沿用原批次失败项。写入后广播 `paper-title-translated`，批次进度通过 `title-batch-progress` 广播。

> 返回 [development-guide.md](./development-guide.md)（技术栈 / 目录树 / 渲染层约定）。

`renderer → window.api.*（preload 方法表）→ ipcRenderer.invoke("invoke", cmd, args) → src/main/app/ipc.ts 命令总表 → 各域 commands.ts`

搜索预览的 `open_preview` 等待 `WebContentsView` 完成网页导航后返回；导航失败以 invoke reject 传回渲染层，供预览面板显示错误并重试。

`sync-progress` 广播当前阶段、项目计数、项目名称和本轮收发字节。设置页通过 `syncGetConfiguration()` 读取当前快照，通过 `syncGetHistory()` 查询本机最近 50 次同步记录，并通过 `syncSetEnabled()` 和 `syncSetMode()` 管理同步开关与方向。`syncGetConfiguration()` 的 `schemaGate` 返回远端文库结构版本过旧的挂起状态（`remoteSchemaVersion` / `localSchemaVersion`）。此时自动与手动同步暂停，设置页可通过 `syncRebuildRemote()` 以本机文库覆盖远端、重置共同基准并清空冲突。同步进行中提交覆盖升级会返回忙碌错误。远端指针发布后若本机收尾中断，下一次同步会核实并补完。

**新增/改名命令四处同步**：

1. `src/main/app/ipc.ts` 命令总表（handler 实现在所属域 `commands.ts`）
2. `src/preload/index.ts` 方法表
3. `src/shared/api.d.ts` 类型
4. renderer 调用方

`latex-shortcuts-changed` 在 LaTeX 快捷键设置保存成功后广播，载荷为归一化后的 `{ shortcuts }`。已打开的源码编辑器据此更新键位。

阅读窗笔记的 `@` 候选调用 `papers_query` 时传入 `referenceSearch: true` 和 `sort: null`，匹配标题时忽略空白和大小写。作者匹配和普通列表查询规则不变。

侧栏最近访问调用 `papers_recent(limit)`（`papers_recent`），按论文最后阅读时间倒序返回最近访问行；`limit` 必须是 1–50 的整数，设置默认值为 5。

阅读窗笔记通过 `paperReferenceInfo(id)`（`paper_reference_info`）读取论文标题、作者、年份、期刊或会议名称和当前可用的 PDF 附件路径。没有可用 PDF 时路径为 `null`。卡片通过 `showPaperInLibrary(id)`（`show_paper_in_library`）聚焦主窗，主窗收到定向的 `paper-library-reveal` 事件后选中并滚动到该条目。

Markdown 通过 `linkIcon(url)`（`link_icon`）按站点获取徽标，通过 `linkPreview(url, cover)`（`link_preview`）获取标题、摘要及可选封面。主进程仅请求公开 HTTP(S) 地址，图片以数据地址返回；站点图标无法直取且域名解析到公网地址时，会向 DuckDuckGo 请求对应域名的图标。网页信息获取失败返回 `null`，封面缺失时仍返回文字信息。

`change_venue_tag` 以 `venueId` 和 `change` 新增或解除用户绑定。新增传 `{ action: 'add', path }`，按 `a/b` 路径逐级复用或创建标签，并在同一事务中绑定末级标签。解除传 `{ action: 'remove', tagId }`。返回 `{ changed }`，有写入时广播 `paper-tags-changed`。`easy_scholar_venue_status` 返回有效标签 ID（`tagIds`）及其中的手动关联 ID（`manualTagIds`）。

`update_paper` 的 patch 另支持 `tagChange: { tagId, action: 'add' | 'remove' }` 增删单条用户挂载，优先于 `tags` 整体替换；字典外的 `tagId` 丢弃并告警。`Paper.tagIds` 是用户挂载与出处继承标签的并集，`PaperDetail.editableTagIds` 才是可移除的用户挂载。`dict_load` 的 `inheritedTagIds` 列出仍由出处指标自动关联的标签，改名、移动或并入这些标签会把相关论文转为手动挂载并停止继承。

`reveal_attachment` 在资源管理器中选中附件文件或打开指定附件目录，目录的空相对路径表示论文附件目录；阅读标签右键菜单经 `tab-reveal-request` 事件请求壳渲染层调用该命令，载荷为 `{ paperId, name, target }`。

Zotero 域统一注册 `zotero_default_directory`（查询标准本地目录）、`zotero_pick_directory`（选择本地数据目录）、`zotero_scan`（只读扫描并生成导入令牌）、`zotero_import`（按选择写入论文与附件）、`connector_set_enabled`（切换服务）以及 `fetch_web_metadata`（获取网页题录）。跨进程类型位于 `src/shared/zotero.ts`。

飞书域注册 `feishu_status`、`feishu_cancel_connect`、`feishu_disconnect`、`feishu_list`、`feishu_create`、`feishu_folder_create`、`feishu_search`、`feishu_markdown_import`、`feishu_file_action`、`feishu_wiki_spaces`、`feishu_wiki_nodes`、`feishu_open_editor`。连接状态中的 `canImportMarkdown` 表示用户是否已授权写入新版文档；导入在新建文档前检查该权限。浏览器授权回调使用 PKCE，并仅监听本机 `127.0.0.1` 地址。文档组件鉴权签名由主进程生成；云空间和知识库入口位于同一 Rail 页面。

设置页通过 `feishu_register` 绑定或创建飞书应用并完成设备授权，传入 `useBrowser: true` 时使用本机应用发起浏览器授权。设置页通过 `feishu_registration_status` 获取当前步骤和用户确认链接，通过 `feishu_open_registration` 在浏览器打开确认页。应用凭证和用户令牌经 Electron safeStorage 加密后写入设备库。`feishu_disconnect` 关闭飞书编辑标签、清除其独立分区的站点数据并删除用户令牌。退出后可继续使用扫码绑定的应用，传入 `forgetApplication: true` 可同时清除本机应用凭证。

Google Docs 域注册 `google_docs_status`、`google_docs_set_client_id`、`google_docs_connect`、`google_docs_cancel`、`google_docs_disconnect`、`google_docs_list`、`google_docs_open`。`google_docs_set_client_id` 接收 `clientId` 和可选的 `clientSecret`。密钥为空字符串时清除，省略时仅在 Client ID 不变的情况下保留；状态只返回是否已保存密钥。OAuth 使用系统浏览器、本机 loopback 回调和 PKCE；客户端密钥和 Drive 令牌经 Electron safeStorage 加密后写入设备库。文件列表读取 Drive 元数据，覆盖 My Drive、共享给我的文件及共享云端硬盘。连接中的 `canUpload` 表示是否获得 `drive.file` 权限，用于从 Markdown 附件创建文档。`google_docs_disconnect` 返回 `{ revoked }`：无本机连接记录或 Google 成功确认撤销时为 `true`；撤销失败时为 `false`，但本机连接记录仍会删除，设置页提示用户在 Google 账号设置中确认撤销授权。打开文档时交由系统浏览器处理。

腾讯文档域注册 `tencent_docs_status`、`tencent_docs_authorize`、`tencent_docs_finish_authorization`、`tencent_docs_disconnect`、`tencent_docs_list`、`tencent_docs_create`、`tencent_docs_is_smart_document`、`tencent_docs_append`、`tencent_docs_open`、`tencent_docs_open_editor`。MCP 授权通过腾讯文档个人 Token 完成。云文档页可按文件夹分页浏览和打开文档，也可创建智能文档并向其追加正文。`tencent_docs_open_editor` 在阅读标签中加载腾讯文档官方网页，独立保存网页登录状态。`tencent_docs_open` 通过系统浏览器打开。断开 MCP 会关闭腾讯文档编辑标签并清除其网页登录状态。

主窗订阅 `zotero-connector-bind-failure` 后通过 `emit` 发送 `zotero-connector-ready`，主进程向主窗补发当前的监听失败状态。服务初次监听失败或停止重试时定向发送错误码、地址、端口和重试状态；恢复监听或关闭服务时以 `null` 清除提示。

附件命令由 `src/main/domains/attachments/commands.ts` 注册：`attach_file`、`copy_attachment`、`save_pasted_image`、`cancel_attachment_copy`、`list_attachments`、`default_attachment`、`resolve_attachment_drag`、`read_pdf`、`read_text`、`upload_attachment_to_cloud_docs`、`write_text`、`create_text_attachment`、`open_attachment`、`rename_attachment`、`move_attachment`、`rename_attachment_folder`、`delete_attachment_folder`、`delete_attachment`、`reveal_attachment`、`set_main_attachment`；下载命令由 `src/main/domains/download/commands.ts` 注册：`download_pdf`、`download_pdf_from_url`、`cancel_download`。

`default_attachment` 优先查询已登记的主附件或最早的 PDF，找不到时才扫描目录。`cover_cache_read` 接收论文标识，一次返回默认 PDF 元数据、匹配的 WebP 字节和清除代次。无 PDF 或磁盘不可用时，字节和代次均为 null。`cover_cache_write` 接收相同标识、版本、清除代次和 WebP 字节，过期写入直接跳过。`cover_cache_size` 返回本地封面缓存字节数。`cover_cache_clear` 清空缓存并广播 `cover-cache-cleared`（载荷 null），各窗口释放内存位图。缓存位于 `userData/thumbnails`，不参与同步或论文库迁移。

`create_text_attachment` 接收 `{ id, kind }`，其中 `kind` 为 `note`、`canvas` 或 `whiteboard`。主进程校验类型后按模板创建并登记附件，成功时直接返回去重后的文件名字符串。

`start_attachment_drag` 由主进程使用 `webContents.startDrag` 启动已登记附件的原生文件拖动，预览图由渲染层生成；`resolve_attachment_drag` 将应用内收到的文件路径还原为登记的论文附件，非附件路径返回 `null`。

`upload_attachment_to_cloud_docs` 接收 `{ id, name, provider }`，读取已登记的 Markdown 附件，在选定服务的个人根目录创建文档。返回新文档标识、标题、本地图片省略标记，以及可选的网页地址或正文未完整写入原因。

`attach_file` 接收 `{ sources: Array<{ sourcePath, relativePath }>, directories: string[] }`；路径均为附件目录内的正斜杠相对路径，文件夹拖入时保留目录名、内部层级及空目录；返回值有文件待复制时还包含 `batchId`。导入 Markdown 或 JSON Canvas 时，会把文档实际引用且符合 `.assets/image-<UUID>` 格式的本地图片复制到论文 `.assets` 并重写引用；缺失图片会保留引用并通过 `attach-copy-failed` 提示。`cancel_attachment_copy` 接收 `{ batchId }`，中止当前文件流并跳过该批次剩余文件；已完成文件与目录保留。普通文件不限制扩展名；阅读窗不支持的类型通过系统默认程序打开。`list_attachments` 返回文件清单和附件目录下的可见子目录清单，不含 `.assets` 内部的粘贴图片。

`copy_attachment` 接收 `{ sourcePaperId, sourceName, targetPaperId, targetFolderName }`，把已登记附件复制到其他条目的根目录或指定文件夹；复制任务使用 `attach-copy-*` 事件和 `cancel_attachment_copy`，Markdown 与 JSON Canvas 引用的 `.assets/image-<UUID>` 图片会一并复制并重写路径。

`save_pasted_image` 接收 `{ id, mimeType, data }`，仅保存 32 MB 以内的受支持栅格图片字节到论文附件目录的 `.assets` 子目录，文件名为 `image-<UUID>.<扩展名>`；登记附件后返回 `{ fileName: '.assets/image-<UUID>.<扩展名>' }` 并广播带该 `fileNames` 的 `attachments-changed`。

`write_text` 接收 `{ id, name, content, expectedContent? }`；Markdown 自动保存传入最近读取或保存的 `expectedContent`，若磁盘内容已变化则返回 `{ ok: false, stale: true, latestContent }` 且不写入，其他文本附件沿用直接写入。

`find_unreferenced_pasted_images` 只读扫描全库已保存的 Markdown 笔记与 JSON Canvas 白板，返回 `.assets/image-<UUID>.<扩展名>` 中没有被这些内容引用的粘贴图片附件候选，供 Markdown 设置页人工选择清理；存在打开中的笔记或白板时整篇论文跳过。`delete_attachment` 删除粘贴图片前会拒绝「仍在编辑的文档所在论文」与「仍被笔记或白板引用」的图片。

PDF 下载由当前文库的下载服务管理。两个下载入口均检查 PDF 文件头，同一篇论文同时只允许一个任务。`pdf-download-progress` 更新进度，`pdf-download-done` 通知各窗口刷新附件。发起窗口按原下载请求的返回值或异常结算任务。`cancel_download` 仅发出取消请求，原请求在写流关闭、临时文件清理后结束。

`attach-copy-started/progress/failed/done/batch-done/batch-cancelled` 广播附件复制进度。附件批次事件带 `batchId`；LaTeX 单文件复制事件带独立 `taskId`，避免与 PDF 下载或附件批次共享状态。

PDF 翻译命令 `translate_attachment` 接收附件 id 和可选页码范围（如 `1-3,5`），并返回本次翻译的 `runId`。范围为空时翻译整册，未选页面在完整译文 PDF 中保持原样。主进程通过 `translate-started` 登记任务，后续进度和终态事件携带同一个 `runId`。

`cancel_translation` 接收 `{ attachmentId, runId }`，等待指定任务释放占用后返回 `{ ok: true }`。任务已结束或任务 id 不匹配时返回 `{ ok: false }`。取消完成后广播 `translate-cancelled`，同一附件可以重新提交翻译。

应用更新由 `src/main/domains/updater/commands.ts` 注册：`updater_status`（当前状态快照与应用版本号）、`updater_check`（手动检查，失败抛错）、`updater_install`（退出应用并静默安装已下载的更新，装完自动重启）。托管源为 GitHub Releases；每次启动约 30 秒后自动检查一次（仅打包版生效），发现新版即后台自动下载。状态经 `updater-state` 事件推送（载荷 `UpdaterSnapshot`，类型位于 `src/shared/updater.ts`）：阶段 `checking → downloading → downloaded`，下载失败回落 `idle` 并携带 `error`。开发模式下自动检查不调度；手动检查需项目根存在 `dev-app-update.yml`（缺失时报「开发模式不支持自动更新」，存在则按其 provider 实查 GitHub，供预览完整更新链）；已有检查/下载/待装任务时 `updater_check` 直接返回当前快照不重查。

阅读面板通过 `chat_session_ensure` 自动初始化会话，载荷为 `{ paperId, fileName, agentId? }`。主进程在同一事务中复用文件最近活跃的会话，或按默认 Agent 创建首条会话。无历史且缺少可用的默认 Agent 时返回 `null`。手动新建会话调用 `chat_session_create`。

`chat_recovery_list` 读取会话中未关闭的历史恢复提示。`chat_recovery_dismiss` 接收 `{ chatId, beforeSeq }`，保存关闭状态。提示变化通过 `chat-recovery-changed` 广播，载荷为 `{ chatId }`。关闭提示不会改变历史注入状态。

批注卡片排布由 `list_annotation_card_layouts` 按 PDF 附件读取。`save_annotation_card_layout` 原子提交一页的两栏 ID 顺序，请求携带读取时的排布用于并发检查，提交 `null` 时恢复自动排布。保存后通过 `annotation-card-layout-changed` 通知阅读窗重读，载荷为 `{ paperId, fileName }`；同步结束时阅读窗也重新读取批注和卡片排布。

提取模型命令包含 `extract_models_status`、`extract_models_pick_directory`、`extract_model_download` 和 `extract_model_cancel_download`。下载和取消按 `layout` 或 `formula` 指定模型，`extract-model-download` 按组广播下载进度及结束状态。

引导命令由 `src/main/app/welcome.ts` 实现：`welcome_get`（读取首次设置或启动恢复状态）、`welcome_inspect_dir`（只读检查候选存储目录）、`welcome_pick_dir`（系统目录选择器）、`welcome_use_dir`（校验并保存存储位置，就绪时主进程就地启动后端并返回 starting）、`welcome_reveal`（在文件管理器中定位配置或数据库文件）。存储未就绪或后端启动失败时，主窗带 `?boot=welcome` 查询参数加载，渲染层根部据此挂引导向导，完成后就地切回主界面。设置页通用分类的「打开引导」以弹窗复用同一向导换库：`welcome_use_dir` 在后端已装配时只写配置并由主进程延时自动重启（数据不复制，原库保留原位），返回 starting 由弹窗展示重启态。向导为三步（选择 → 存储目录 → 外观）：选库成功后进入外观步骤，主题/配色/字号选卡即写库内设置并实时预览，完成才进主界面；设置页入口可「保持当前库」跳过换库直达外观步骤。

主进程错误契约：普通错误为 `{ invokeError: message }`；云文档授权被用户取消时返回 `{ invokeError: { message, code: 'CANCELLED' } }`。preload 将主动取消作为结构化结果传给渲染层，渲染层按错误码识别取消。通道：`invoke` / `emit` / `win` / `isMaximized`（无应用前缀）。`saveConfig` 为 patch 合并语义（渲染层只传变更键，主进程合并写，双窗并发互不覆盖）。提取工作进程与主进程之间用 UtilityProcess 的 `postMessage` 直连（`{type:"run",taskId,...}` 下发、`{taskId,type:...}` 回报），不经 IPC 广播。右键菜单：应用自有窗口用 renderer 全局自定义菜单（`@/lib/appContextMenu`，各入口 `installAppContextMenu()`，领域菜单以 preventDefault 优先，工具经 `registerContextMenuItems` 追加项）；阅读窗标签右键菜单使用主进程原生菜单，避免被 PDF `WebContentsView` 遮挡；仅预览子视图（外部网页无 preload）保留 electron-context-menu 原生菜单。

事件（主进程 → 渲染层广播）：`event` 信封包裹 `{ event, payload }`；渲染层经 `@/lib/ipc` 的 `listen()/emit()`。事件载荷类型表定义于 `src/shared/events.ts`：业务事件查 `BackendEventPayload`，壳/窗口导航与投递事件查 `ShellEventPayload`（`listen()` 不显式给泛型时按事件名推断）。事件名：`pdf-download-*`、`attach-copy-*`、`attachments-changed`（附件目录变化后按论文刷新附件清单；磁盘变化事件可携带附件相对路径 `fileNames`；命令产生的变化同样携带精确 `fileNames`）、`zotero-import-progress`（Zotero 导入进度）、`sync-progress`（当前同步阶段和逐项传输进度）、`layout-pdf-ready/failed`（版面 PDF 生成终态）、`latex-compile-output`（LaTeX 编译日志与终态）、`chat-attach-deliver`（「添加到聊天」投递到独立聊天窗）、`chat-attach-ready`（聊天窗监听就绪，主进程补发暂存投递）、`agent-permission-request/resolved`（ACP 权限请求与结算）、`figures-progress/extracted/failed/idle`、`figures-removed`、`formulas-progress/extracted/failed/idle`、`outline-extract-progress`（PDF 大纲逐页检测进度）、`extract-stats`（提取抢占统计增量）、`updater-state`（应用更新状态机快照）、`storage-migration-progress`（存储迁移进度：copy/verify/done）、`server-changed`（库级字典变更：标签/分组/venues，触发字典重取与论文窗口重置）、`tag-dictionary-changed`（创建标签字典项，空载荷：重取字典）、`paper-tags-changed`（论文用户标签、出处标签绑定或期刊指标变化，载荷 `{ paperIds }`：重取字典与图谱、失效受影响论文详情、后台刷新论文窗口）、`paper-tags-updated`（期刊指标批量刷新中单个出处已写入，载荷 `{ paperIds }`：只失效受影响论文详情；字典、图谱与论文窗口等批次结束由 `paper-tags-changed` 刷新）、`rss-updated`（订阅源拉取完成，feedId=null 表示全部源汇总）、`rss-import-progress`（订阅源导入/刷新进度，200ms 合并）、`reading-progress-changed`（阅读进度增量）、`reading-last-read-changed`（论文最后阅读时间变更，载荷 `{ paperId, lastReadAt }`）、`translate-started/progress/done/failed/cancelled`（翻译管线）、`ui-style-changed`（本机应用主题跨窗，载荷 `{ style: 'classic' | 'glass' }`）、`pdf-theme-changed`（PDF 页面主题跨窗）、`agent-update`（ACP 流式过程）、`agent-annotate-request/update`（agent 批注执行请求/笔记更新）、`agent-chat-snapshot/dock-request/return`（聊天窗快照迁移）、`agent-presets-changed`、`canvas-changed`（画布文件已写回）、`canvas-render-request`（画布截图往返）、`ui-font-changed`、`ui-font-size-changed`、`ann-colors-changed`、`annotation-card-default-changed`（默认批注卡设置跨窗，载荷 `{ enabled }`）、`md-image-paste-mode-changed`（Markdown 图片粘贴设置跨窗，载荷 `{ mode }`）、`latex-overleaf-progress`（Overleaf 同步进度，载荷 `OverleafSyncProgress`）、`latex-overleaf-autosync-changed`（Overleaf 自动同步设置跨窗，载荷 `{ enabled, minutes }`）、`theme-changed`、`theme-transition-changed`（明暗切换效果跨窗，载荷 `{ setting }`）、`theme-scheme-changed`（配色方案跨窗，载荷 `{ scheme, pair }`）、`maximized`；阅读窗壳相关：`tabs-changed`、`tab-attach-preview`、`tab-drag-finish`、`split-changed`（分屏状态），壳 → 主进程手势事件 `tab-focus/close/reorder`、`tab-split-enter/exit/swap/focus/ratio/close/picker`、`tab-context-menu`（标签右键菜单请求，载荷 `{ tabId, selectionText, screenX, screenY }`）、`tab-drag-start/move/end`、`shell-ready`（emit 通道，app/events 拦截）、`open-settings`（emit 通道，阅读窗请求打开主窗设置，主进程聚焦主窗后定向转发，载荷 `{ section }`）、`theme-changed`（emit 通道，app/events 拦截并同步原生窗口底色）、`theme-scheme-changed`（emit 通道，载荷携带新引用与自定义配对，app/events 拦截并同步原生窗口底色）、`theme_boot`（preload 开机 sendSync，返回已解析明暗模式、应用主题与配色方案 `{ theme, uiStyle, scheme, pair }`).

`tabs-changed` 由主进程定向发送到对应阅读窗，载荷为 `TabsChangedPayload`。普通标签与分屏两侧使用同一图标协议：附件图标携带 `{ kind: 'file', fileName }`，外部编辑器图标携带 `{ kind: 'external', id }`。`loading` 表示外部编辑器正在初始化，窗壳在其所在槽显示加载指示。字段类型和外部图标标识定义于 `src/shared/readerTabs.ts`。

`theme-changed` 经现有 preload 的 emit/on 通道传递 `{ setting, animated }`。主进程在动画广播时为阅读窗壳、标签层和文档视图分别附加 `frame: { startAt, width, height, bounds }`。startAt 为共用的 Unix 毫秒时间戳，宽高和视图边界均以窗口内容区的 DIP 为单位。发起光带切换的视图也按回播启动。

`theme-transition-changed` 使用 `{ setting: 'off' | 'liquid-glass' }` 同步明暗主题切换效果到所有 renderer；主进程按通用事件广播转发。

LaTeX 工作区关闭确认先通过 `latex-workspace-ready` 标记关闭监听器就绪，再使用定向 `latex-close-request`（含请求 id）和 `latex-close-response` 事件；保存或丢弃后允许关闭，取消则中止标签、窗口或应用退出。

笔记与白板通过 `doc-close-ready` 标记关闭前的保存监听器就绪。关闭时主进程发出定向 `doc-close-request`（含请求 id），编辑器把待保存内容写入附件后返回 `doc-close-response`；笔记存在未解决的磁盘冲突时返回未保存并保留标签。保存失败时保留标签和内存中的编辑内容。

本地文库全文检索由 `src/main/domains/search/local/commands.ts` 注册，执行体是独立检索 worker 进程（主进程侧 `client.ts` 为 RPC 门面）。`search_library` 查询本地 FTS 索引，`search_library_refresh` 请求后台刷新或重试，只有显式传入 `{ rebuild: true }` 才重建全部派生索引。`searchLibrary(query, cursor, limit)` 返回论文分组结果、命中摘录与索引进度，`library-search-index-progress` 广播后台扫描进度。`open_reader` 可选接受 PDF `page` 参数。阅读器通过 `reader-page-ready` 确认可定位后接收 `reader-page-jump`。

网络检索由 `src/main/domains/search/net/commands.ts` 注册。`search_papers` 查询单个网络来源，`search_cache_count` 和 `search_cache_clear` 管理网络响应缓存。

论文域的 `bulk_add` 接收 `{ payloads }`，按输入顺序返回 `BulkAddResult[]`，逐行标记新增、重复或失败。`bulk_delete` 统一确认关闭阅读标签，按 `{ spec }` 删除并返回 `{ deleted }`。单篇及批量增删在主库提交且有实际变化后广播一次 `papers-changed`，载荷为 `{ added, deleted, venueChanged }`。渲染层按删除标识移除详情、刷新相关订阅条目，统一刷新字典、图谱及可视页。

`bulk_delete`、`bulk_add_group` 和 `bulk_add_tag` 共用 `BulkPaperSpec`。逐行选择传 `{ scope: 'ids', ids }`，空数组选中零篇。全选传 `{ scope: 'filter', filter, excludeIds }`，主进程按当前文库查询结果扣除排除项。全库选择须显式传 `filter: null`，没有排除项时传 `excludeIds: []`。缺少选择范围或排除列表时，全选请求会被拒绝。

论文域注册 `easy_scholar_status`、`easy_scholar_get_key`、`easy_scholar_set_key`、`easy_scholar_venue_status` 和 `easy_scholar_refresh`。密钥只保存于设备库，空字符串移除密钥；`easy_scholar_get_key` 返回密钥明文，供设置页回填输入框。刷新命令把指定出处加入后台队列，省略出处标识时加入文库引用的全部出处。保存 `easyScholarMetrics` 后立即撤下未选中指标的标签，并为缺少新增指标值的出处排队补查。标签变化分两档广播：单个出处写入后立即发 `paper-tags-updated`（载荷为受影响的 `paperIds`），只失效论文详情；请求循环不再前进时（队列排空、退避等待或同步期间）把本批累积的论文合成一次 `paper-tags-changed`，刷新文库标签、图谱、论文窗口与本地索引。

LaTeX 环境命令由 `src/main/domains/latex/commands.ts` 注册：`latex_engine_status`、`latex_engine_install`、`latex_engine_cancel`、`latex_project_create`、`latex_workspace_files`、`latex_workspace_create`、`latex_workspace_rename`、`latex_workspace_batch`、`latex_workspace_import`、`latex_workspace_asset_read` 等；`latex_workspace_batch` 接受 `copy`、`move`、`delete` 操作并逐项返回结果，单项失败不会中止后续条目；`latex_workspace_asset_read` 只读取当前工作区内受支持的图片或 PDF，并拒绝越界路径与软链接；`latex_compile` 的 `skipImages` 控制普通图片占位预览，PDF 页面导入仍正常编译，引擎或引擎/宏包目录未配置时返回 `needsSetup` 由渲染层引导到 设置 → LaTeX；工作区文件操作限制在当前工作区，拒绝软链接，系统拖入的普通文件和文件夹会复制到工作区并保留目录结构，目标同名文件先返回冲突清单，再由渲染层选择统一覆盖或跳过，同名文件夹会合并；内部拖动会移动当前选中条目组；`attach-copy-*` 复用附件复制进度事件，删除会永久清理磁盘文件和附件记录；`latex-engine-progress` 广播安装开始、下载字节数及完成、失败或取消状态。

`latex_preview_synctex_view` 根据当前编译入口、工作区相对源文件路径和一基行号查询 PDF 位置。跳图编译时仅调整入口文件的行号。优先匹配同一行，否则取同文件中行号最近的记录。返回一基页码和相对页面左上角的 PDF bp 坐标，缺少同步数据或匹配记录时返回 `null`。查询不触发编译。

`latex_compile` 发布新预览时返回 `pdfName`。若有可恢复错误且已有完整预览，保留原 PDF 和 SyncTeX，仅返回失败及日志。没有完整预览时允许发布带错误的 PDF，同时返回 `ok: false`。非零退出时仅清理本次临时产物。

`latex_preview_synctex_edit` 反查预览 PDF 上的一个点（页面左上原点 PDF bp 坐标）对应的源码位置。编译带 `--synctex`，发布新 PDF 时一并更新同步数据，保留旧 PDF 时保留原同步数据。返回 `ok` 命中（工作区相对源文件路径 + 一基行列号）、`missing`（同步数据缺失或已过期）或 `unmapped`（该区域无源码记录，如 `\includepdf` 导入页）。跳图编译在入口文件注入 preamble，命中入口文件时行号按注入点回移。渲染层预览页叠加 TextLayer，双击命中文字才发起反查，命中后经 `navigationTarget` 跳转源码。

Overleaf 账号命令由 `src/main/domains/latex/commands.ts` 注册：`latex_overleaf_status`、`latex_overleaf_connect`、`latex_overleaf_disconnect`、项目绑定、项目列表、新建项目及同步计划/执行/日志查询。`latex_overleaf_bindings_list` 汇总本机绑定和文库论文标题，供设置页查看 Overleaf 项目关联；设置页可解除本机绑定，不会删除远端项目。`latex_overleaf_connect` 接收用户粘贴的官方 Cookie；主进程固定连接 `https://www.overleaf.com`，验证会话后通过安全设置加密保存，渲染层不记录凭据。Cookie 可为裸值（默认 `overleaf_session2`）、`overleaf_session2` 名称和值或包含该名称的完整 Cookie 请求头。`latex_overleaf_bind` 与 `latex_overleaf_project_import` 共用同一项目引用校验：`projectId` 须匹配 `^[\w-]{1,128}$`，`projectName` 非空且不超过 512 字符。会话过期在构造客户端及其后任意一次远端调用上都以稳定消息 `OVERLEAF_SESSION_EXPIRED_MESSAGE`（定义于 `src/shared/overleaf.ts`）抛出，渲染层按该消息识别；错误契约只透传 message，不传错误名。

论文右键菜单使用 `latex_overleaf_project_import`（`paperId`、`projectId`、`projectName`）将远端项目导入新的本机工作区。成功后登记 LaTeX 入口附件和绑定基线，广播 `attachments-changed`，返回相对于论文附件目录的 `{ directory, fileName }`。远端新建使用单独的 `latex_overleaf_project_create`，本机导入失败时可用已创建的 `projectId` 重试。

同步确认弹窗使用只读命令 `latex_overleaf_plan_file_read`（`paperId`、`workspaceRoot`、`planId`、`path`）。命令仅返回当前计划中的上传、下载、删除或冲突项目的本地与远端预览；远端使用计划快照，每侧文本上限为 512 KiB。`latex_overleaf_sync_execute` 接收确认时的 `dirtyPaths`，并在首次写入前复查全部待执行路径的两侧内容：任一路径与计划快照不一致或存在未保存缓冲即整体拒绝，不落同步日志。同步执行期间换绑时，本轮基线不写回新绑定。确认弹窗中的删除项默认全部勾选，取消勾选的删除按跳过记账；冲突中选择已删除的一侧会将删除同步到另一侧。

`open_reader` 的可选布尔参数 `restoreLatexSelection` 用于从论文默认附件进入 LaTeX 工作区。传入 `true` 时保留工作区选中项，省略时优先显示指定源码。两种入口均恢复本机保存的标签顺序。

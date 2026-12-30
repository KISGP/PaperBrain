/**
 * @description window.api 全局类型：preload（contextBridge）暴露面的唯一契约。
 * main / preload / renderer 三方共同引用；实现表在 src/preload/index.ts，
 * 命令路由在 src/main/app/ipc.ts（handler 实现在各域 commands.ts）——四处新增/改名须同步。
 */

import { type AuthorizationReply } from '@shared/cancelledError'
import { type FeishuConnection, type FeishuFile, type FeishuFileAction, type FeishuFileActionResult, type FeishuFilePage, type FeishuRegistrationStatus, type FeishuSearchPage, type FeishuWikiNodePage, type FeishuWikiSpacePage } from '@shared/cloudDocs/feishu'
import { type GoogleDocsConnection, type GoogleDocsDisconnectResult, type GoogleDocsFilePage, type GoogleDocsStatus } from '@shared/cloudDocs/googleDocs'
import { type TencentDocsEntry, type TencentDocsPage, type TencentDocsStatus } from '@shared/cloudDocs/tencentDocs'
import { type EasyScholarStatus, type EasyScholarVenueStatus, type VenueTagChange } from '@shared/easyScholar'
import { type ExtractModelId, type ExtractModelsStatus } from '@shared/extractModels'
import { type TextAttachmentKind } from '@shared/lib/attachmentKinds'
import { type OverleafAccountStatus, type OverleafBindingInfo, type OverleafExecuteDecision, type OverleafPlanFilePreview, type OverleafProjectImportResult, type OverleafProjectSummary, type OverleafSyncExecuteResult, type OverleafSyncPlan, type OverleafSyncRunSummary, type OverleafWorkspaceBinding } from '@shared/overleaf'
import { type ReaderTabEventPayload } from '@shared/readerTabs'
import { type SearchFilters } from '@shared/search/filters'
import {
  type LibrarySearchProgress,
  type LibrarySearchResult,
} from '@shared/search/local/types'
import { type SearchResult } from '@shared/search/net/types'
import {
  type R2ConnectionInput,
  type R2TargetSummary,
  type S3ConnectionInput,
  type S3TargetSummary,
  type SyncConfiguration,
  type SyncConflictResolution,
  type SyncHistoryEntry,
  type SyncMode,
  type SyncRunResult,
  type WebDavConnectionInput,
  type WebDavTargetSummary,
} from '@shared/sync'
import {
  type AgentModeState,
  type AgentPermissionRequest,
  type Annotation,
  type AnnotationCardOrder,
  type AnnotationSegment,
  type AttachmentCopyResult,
  type AttachmentFile,
  type AttachmentResult,
  type AttachmentRevealTarget,
  type AttachmentSource,
  type AttachRegion,
  type BulkAddResult,
  type BulkPaperSpec,
  type ChatMessage,
  type ChatRecoveryMarker,
  type ChatSession,
  type DictPayload,
  type Feed,
  type FeedItem,
  type FigureItem,
  type FontEntry,
  type FormulaItem,
  type GraphPayload,
  type Group,
  type LatexCompileResult,
  type LatexEngineStatus,
  type LatexImportEntry,
  type LatexImportResolution,
  type LatexImportResult,
  type LatexSynctexEditResult,
  type LatexSynctexPoint,
  type LatexWorkspaceBatchOperation,
  type LatexWorkspaceBatchResult,
  type LatexWorkspaceEntry,
  type Paper,
  type PaperDetail,
  type PaperLocateQuery,
  type PaperPage,
  type PaperPatch,
  type PaperQuery,
  type PdfDownloadOutcome,
  type PdfOutlineNode,
  type PromptPart,
  type Settings,
  type Tag,
  type TextWriteResult,
  type TitleBatchAction,
  type TitleBatchStatus,
  type UnreferencedPastedImageCandidate,
  type WelcomeStatus,
  type WordbookEntry,
} from '@shared/types'
import { type UpdaterSnapshot } from '@shared/updater'
import { type ZoteroApi } from '@shared/zotero'
import { type CloudDocsProvider, type CloudDocsUploadResult } from './cloudDocs/provider'

export interface Api extends ZoteroApi {
  /**
   * @description 读取设备上已授权的飞书连接。
   */
  feishuStatus: () => Promise<FeishuConnection | null>
  /**
   * @description 绑定或创建飞书应用，也可用本机应用发起浏览器授权。
   */
  feishuRegister: (useBrowser?: boolean) => Promise<AuthorizationReply<FeishuConnection>>
  /**
   * @description 查询飞书扫码连接的确认步骤。
   */
  feishuRegistrationStatus: () => Promise<FeishuRegistrationStatus>
  /**
   * @description 在系统浏览器打开当前飞书确认页。
   */
  feishuOpenRegistration: () => Promise<void>
  /**
   * @description 取消尚未完成的本机授权。
   */
  feishuCancelConnect: () => Promise<void>
  /**
   * @description 退出飞书账号，可同时清除本机应用凭证。
   * @returns 本机是否还保存着扫码绑定的应用凭证。
   */
  feishuDisconnect: (forgetApplication?: boolean) => Promise<boolean>
  /**
   * @description 读取根目录或指定文件夹的一页文件。
   */
  feishuList: (folder?: string, page?: string) => Promise<FeishuFilePage>
  /**
   * @description 在当前文件夹新建空白文档。
   */
  feishuCreate: (title: string, folder?: string) => Promise<FeishuFile>
  /**
   * @description 在当前文件夹新建文件夹。
   */
  feishuCreateFolder: (name: string, folder?: string) => Promise<FeishuFile>
  /**
   * @description 搜索当前用户可见的飞书文档。
   */
  feishuSearch: (query: string) => Promise<FeishuSearchPage>
  /**
   * @description 将 Markdown 内容导入为飞书文档。
   */
  feishuImportMarkdown: (title: string, markdown: string, folder?: string) => Promise<FeishuFile>
  /**
   * @description 重命名、复制、移动或删除云空间文件。
   */
  feishuFileAction: (token: string, type: string, input: FeishuFileAction) => Promise<FeishuFileActionResult>
  /**
   * @description 查询知识空间。
   */
  feishuWikiSpaces: (page?: string) => Promise<FeishuWikiSpacePage>
  /**
   * @description 查询知识空间或节点的子节点。
   */
  feishuWikiNodes: (spaceId: string, parentNodeToken?: string, page?: string) => Promise<FeishuWikiNodePage>
  /**
   * @description 使用官方组件在阅读窗口打开云文档。
   * @param token 飞书文档标识。
   * @param title 阅读标签标题。
   * @param type 飞书文档类型。
   */
  feishuOpenEditor: (token: string, title: string, type: 'doc' | 'docx') => Promise<void>
  /**
   * @description 查询 Google Docs OAuth 配置与本机账号连接。
   */
  googleDocsStatus: () => Promise<GoogleDocsStatus>
  /**
   * @description 保存 Google 桌面端 OAuth 配置；密钥为空字符串时清除，省略时仅在 Client ID 不变的情况下保留。
   */
  googleDocsSetClientId: (clientId: string, clientSecret?: string) => Promise<GoogleDocsStatus>
  /**
   * @description 使用系统浏览器连接 Google 账号。
   */
  googleDocsConnect: () => Promise<AuthorizationReply<GoogleDocsConnection>>
  /**
   * @description 取消正在进行的 Google OAuth 授权。
   */
  googleDocsCancel: () => Promise<void>
  /**
   * @description 撤销 Google 授权并清除本机连接。
   */
  googleDocsDisconnect: () => Promise<GoogleDocsDisconnectResult>
  /**
   * @description 读取当前账号可访问的 Google Docs 一页。
   */
  googleDocsList: (pageToken?: string) => Promise<GoogleDocsFilePage>
  /**
   * @description 在系统浏览器打开指定 Google Docs 文档。
   */
  googleDocsOpen: (fileId: string) => Promise<void>
  /**
   * @description 查询本机腾讯文档授权状态。
   */
  tencentDocsStatus: () => Promise<TencentDocsStatus>
  /**
   * @description 在系统浏览器发起腾讯文档个人账号授权。
   */
  tencentDocsAuthorize: () => Promise<void>
  /**
   * @description 获取已确认的授权并在本机加密保存。
   */
  tencentDocsFinishAuthorization: () => Promise<AuthorizationReply<void>>
  /**
   * @description 清除本机腾讯文档连接和待确认的授权。
   */
  tencentDocsDisconnect: () => Promise<void>
  /**
   * @description 读取个人根目录或指定文件夹中的一页节点。
   */
  tencentDocsList: (folderId?: string, start?: number) => Promise<TencentDocsPage>
  /**
   * @description 在当前目录创建空白腾讯智能文档。
   */
  tencentDocsCreate: (title: string, folderId?: string) => Promise<TencentDocsEntry>
  /**
   * @description 查询指定文件是否为腾讯智能文档。
   */
  tencentDocsIsSmartDocument: (fileId: string) => Promise<boolean>
  /**
   * @description 在腾讯智能文档末尾追加正文。
   */
  tencentDocsAppend: (fileId: string, content: string) => Promise<void>
  /**
   * @description 在系统浏览器打开腾讯文档网页编辑器。
   */
  tencentDocsOpen: (url: string) => Promise<void>
  /**
   * @description 在阅读窗口打开腾讯文档网页编辑器。
   */
  tencentDocsOpenEditor: (fileId: string, url: string, title: string) => Promise<void>
  /** 字典载荷（标签树 / 分组 / 来源 / 分组与标签计数；论文行按窗口另取） */
  dictLoad: () => Promise<DictPayload>
  /** 图谱全库载荷：论文 id/标题/挂接标签 id（节点与边由 renderer 组装） */
  graphLoad: () => Promise<GraphPayload>
  /** 论文窗口查询：筛选 + 排序后的区段行与总数（全库排序在主进程完成） */
  papersQuery: (query: PaperQuery) => Promise<PaperPage>
  /** 按最后阅读时间倒序读取最近访问的论文。 */
  papersRecent: (limit: number) => Promise<Paper[]>
  /** 论文定位：求论文在窗口查询排序下的全局行号；不在筛选结果内时为 null */
  papersLocate: (query: PaperLocateQuery) => Promise<number | null>
  /**
   * @description 扫描全库已保存的 Markdown 笔记与白板，列出未被引用的粘贴图片附件。
   * @returns 按论文归属的候选清单。
   */
  findUnreferencedPastedImages: () => Promise<UnreferencedPastedImageCandidate[]>
  /** 单篇论文完整行（摘要+附件）：详情面板按需取 */
  paperGet: (id: string) => Promise<PaperDetail>
  /** 读取论文引用卡片及可用 PDF 信息。 */
  paperReferenceInfo: (id: string) => Promise<import('@shared/lib/paperReference').PaperReferenceInfo>
  /** 批量写入题录，按输入顺序返回逐行结果。 */
  bulkAdd: (payloads: Record<string, unknown>[]) => Promise<BulkAddResult[]>
  /** 单篇入库，成功时返回完整详情。 */
  addPaper: (
    payload: Record<string, unknown>,
  ) => Promise<{ paper?: PaperDetail, error?: string, duplicate?: boolean, paperId?: string }>
  /** 触发该论文的 PDF 下载（arXiv 直链）；进度与完成经事件广播，取消由请求返回 */
  downloadPdf: (
    id: string,
  ) => Promise<PdfDownloadOutcome>
  /**
   * @description 按直链下载论文 PDF（网页入库自动下载用）：校验 PDF 魔数后入附件链路；进度与完成经事件广播，取消由请求返回。
   */
  downloadPdfFromUrl: (
    id: string,
    url: string,
  ) => Promise<PdfDownloadOutcome>
  /**
   * @description 取消该论文进行中的 PDF 下载；任务不存在（已完成/未开始）为 no-op，仍返回 ok。
   */
  cancelDownload: (id: string) => Promise<{ ok: boolean }>
  /**
   * @description 取消指定附件复制批次；已完成文件保留，尚未复制的文件跳过。
   * @param batchId 附件复制批次标识。
   * @returns 取消请求结果；批次已结束时不产生副作用。
   */
  cancelAttachmentCopy: (batchId: string) => Promise<{ ok: boolean, cancelled?: boolean }>
  /**
   * @description 把外部文件和目录复制到该论文附件文件夹；文件流式复制，进度随 attach-copy-* 事件。
   * @param id 论文 id。
   * @param sources 外部文件与附件目录内的目标相对路径。
   * @param directories 附件目录内的目标相对目录路径。
   * @returns 排队文件数、新建目录数、跳过项、附件目录与复制批次标识。
   */
  attachFile: (
    id: string,
    sources: AttachmentSource[],
    directories?: string[],
  ) => Promise<AttachmentCopyResult>
  /**
   * @description 将拖动的附件复制到其他条目的附件目录。
   * @param sourcePaperId 源条目 id。
   * @param sourceName 源附件相对路径。
   * @param targetPaperId 目标条目 id。
   * @param targetFolderName 目标附件目录相对路径，空串表示根目录。
   * @returns 复制排队结果及可选的批次标识。
   */
  copyAttachment: (
    sourcePaperId: string,
    sourceName: string,
    targetPaperId: string,
    targetFolderName: string,
  ) => Promise<AttachmentCopyResult>
  /**
   * @description 将剪贴板栅格图片保存并登记到论文附件目录的 `.assets` 子目录。
   * @param id 论文 id。
   * @param mimeType 剪贴板图片 MIME 类型。
   * @param data 图片字节。
   * @returns `.assets` 内的附件相对路径。
   */
  savePastedImage: (
    id: string,
    mimeType: string,
    data: Uint8Array,
  ) => Promise<{ fileName: string }>
  /**
   * @description 重命名附件（保持所在目录，不覆盖同名；同步表行）。
   */
  renameAttachment: (
    id: string,
    oldName: string,
    newName: string,
  ) => Promise<{ ok?: boolean, name?: string, error?: string }>
  /**
   * @description 把附件移动到该论文的子文件夹并保留附件记录。
   * @param id 论文 id。
   * @param oldName 附件根目录内的相对路径。
   * @param folderName 目标子文件夹相对路径，空串表示附件根目录。
   * @returns 新附件相对路径；目标冲突或移动失败时返回 error。
   * @remarks 目标路径已存在时返回 error；附件在阅读窗打开时拒绝移动。
   */
  moveAttachment: (
    id: string,
    oldName: string,
    folderName: string,
  ) => Promise<{
    ok?: boolean
    name?: string
    warning?: string
    error?: string
  }>
  /** 重命名附件子文件夹并同步更新其后代附件相对路径。 */
  renameAttachmentFolder: (
    id: string,
    folderName: string,
    newName: string,
  ) => Promise<{
    ok?: boolean
    name?: string
    error?: string
    warning?: string
  }>
  /**
   * @description 将附件子文件夹递归移入系统回收站并清理关联记录。
   * @param id 论文 id。
   * @param folderName 附件夹内的目录相对路径。
   * @returns 成功结果；阅读中的附件、路径或回收站操作失败时返回 error。
   */
  deleteAttachmentFolder: (
    id: string,
    folderName: string,
  ) => Promise<{ ok?: boolean, error?: string }>
  /**
   * @description 删除附件文件（进系统回收站）并删表行。
   */
  deleteAttachment: (
    id: string,
    name: string,
  ) => Promise<{ ok?: boolean, error?: string }>
  /**
   * @description 把该论文的某个附件设为主文件（切换主：清旧主产物、新主按设置重提取，返回最新附件列表）。
   */
  setMainAttachment: (
    id: string,
    attachmentId: string,
  ) => Promise<AttachmentResult>
  /**
   * @description 在系统资源管理器中定位附件文件或打开附件目录。
   * @param id 论文 id。
   * @param name 附件相对路径；目录目标为空串时表示该论文附件目录。
   * @param target 文件定位或目录打开方式，缺省为文件。
   * @returns 成功结果；路径无效、目标不存在或目录无法打开时返回 error。
   */
  revealAttachment: (
    id: string,
    name: string,
    target?: AttachmentRevealTarget,
  ) => Promise<{ ok?: boolean, error?: string }>
  /**
   * @description 该论文已提取的图表列表（自动截取的 Figure/Table PNG）。
   */
  listFigures: (paperId: string) => Promise<{ figures: FigureItem[] }>
  /**
   * @description 取「添加到聊天」区域截图（页码 + pt 矩形现场裁剪）。
   */
  chatAttachImage: (
    paperId: string,
    fileName: string,
    page: number,
    rect: { x1: number, y1: number, x2: number, y2: number },
  ) => Promise<{ data: string, mimeType: string }>
  /**
   * @description 单页「添加到聊天」候选区域（页缓存检测框同族合并；缺缓存返回空数组，不触发检测）。
   */
  pageRegions: (
    paperId: string,
    fileName: string,
    page: number,
  ) => Promise<{ regions: AttachRegion[] }>
  /** 手动触发该论文图表提取（入统一提取队列） */
  extractFigures: (
    paperId: string,
  ) => Promise<{ ok?: boolean, queued?: number }>
  /**
   * @description 读取该论文主 PDF 中已保存的独立公式识别结果。
   */
  listFormulas: (paperId: string) => Promise<{ formulas: FormulaItem[] }>
  /**
   * @description 按阅读窗点击位置识别并保存单条展示公式。
   * @param paperId 论文 id。
   * @param fileName 主 PDF 附件文件名。
   * @param page 页码。
   * @param x 点击位置的页面横向比例，范围为 0 到 1。
   * @param y 点击位置的页面纵向比例，范围为 0 到 1。
   * @param pageWidth 页面宽度（PDF 点）。
   * @param pageHeight 页面高度（PDF 点）。
   * @returns 命中的公式；点击位置没有展示公式时返回 null。
   */
  extractFormulaAt: (
    paperId: string,
    fileName: string,
    page: number,
    x: number,
    y: number,
    pageWidth: number,
    pageHeight: number,
  ) => Promise<FormulaItem | null>
  /** 全部可用字体条目（预置 + 自定义） */
  fonts_list: () => Promise<{ fonts: FontEntry[] }>
  /** 打开字体文件选择对话框并导入所选字体 */
  fonts_add: () => Promise<{
    ok?: boolean
    cancelled?: boolean
    fonts?: FontEntry[]
  }>
  /** 删除自定义字体；resetToSystem=正使用该字体、需回退系统字体 */
  fonts_delete: (
    id: string,
  ) => Promise<{ ok?: boolean, resetToSystem?: boolean }>
  /** 读取字体文件原始字节（@font-face 字节注册用） */
  fonts_read: (id: string) => Promise<ArrayBuffer>
  /**
   * @description 标签字典：新增（同父下同名幂等返回既有行；parentId=null 建顶级，父不存在外键报错）/ 改名（同父唯一名冲突报错）/ 删除（级联清引用，存在子标签时外键报错）。
   */
  addTag: (name: string, parentId?: string | null) => Promise<Tag>
  /** 标签改名（同父下唯一，冲突报错） */
  /** 删除标签（级联清条目引用；存在子标签时报错） */
  /**
   * @description 按传入 id 顺序持久化同一父下兄弟标签排序（rail 拖拽；parentId=null 为顶级）。
   */
  reorderTags: (
    parentId: string | null,
    ids: string[],
  ) => Promise<{ ok: boolean }>
  /** 标签改名：目标名支持 a/b 路径——路径指向已有标签则跨级并入（引用重指、子标签递归并入同名子级并删源行），末段不存在则移动+改名；裸名在原父下改名或并入同名兄弟；返回是否并入与受影响论文数 */
  renameTag: (id: string, name: string) => Promise<{ merged: boolean, moved: number }>
  /** 批量删除标签（摘除式）：连同各自子树删除并从所有引用论文摘除（论文不动）；返回删除标签数与受影响论文数 */
  deleteTags: (ids: string[]) => Promise<{ removed: number, affected: number }>
  /** 标签设显式色（HEX）；非法格式或标签不存在报错，无清除入口（展示派生色不落库） */
  setTagColor: (id: string, color: string) => Promise<{ ok: boolean }>
  /**
   * @description 分组（名义集合）：新增 / 改名（唯一名冲突报错）/ 删除（级联清成员关系，条目不受影响）。
   */
  addGroup: (name: string) => Promise<Group>
  /** 分组改名（唯一名冲突报错） */
  renameGroup: (id: string, name: string) => Promise<Group>
  /** 删除分组（级联清成员关系，论文条目不动） */
  deleteGroup: (id: string) => Promise<boolean>
  /**
   * @description 批量把条目加入分组（已在内的跳过）；移出单条。
   */
  addToGroup: (groupId: string, itemIds: string[]) => Promise<{ ok: boolean }>
  /** 把单个条目移出分组 */
  removeFromGroup: (
    groupId: string,
    itemId: string,
  ) => Promise<{ ok: boolean }>
  /**
   * @description 按传入 id 顺序持久化分组排序（rail 拖拽）。
   */
  reorderGroups: (ids: string[]) => Promise<{ ok: boolean }>
  /** 打开预览子视图并等待网页导航完成；加载失败时 Promise 拒绝。 */
  openPreview: (
    url: string,
    x: number,
    y: number,
    w: number,
    h: number,
  ) => Promise<void>
  /** 更新预览子视图位置与尺寸 */
  resizePreview: (
    x: number,
    y: number,
    w: number,
    h: number,
  ) => Promise<unknown>
  /** 关闭预览子视图 */
  closePreview: () => Promise<unknown>
  /** 更新论文字段（patch 合并，文本字段 null 落库置 NULL）并返回最新完整行（含摘要/附件；列表缓存由调用方投影瘦身） */
  updatePaper: (id: string, patch: PaperPatch) => Promise<PaperDetail>
  /** 删除论文条目（标注随外键级联，附件文件夹整目录移除） */
  deletePaper: (id: string) => Promise<unknown>
  /** 按筛选范围批量删除论文（排除 id 生效）；返回实际删除条数 */
  bulkDelete: (spec: BulkPaperSpec) => Promise<{ deleted: number }>
  /** 按筛选范围批量加入分组（已在内的跳过）；返回新加入条数 */
  bulkAddGroup: (
    groupId: string,
    spec: BulkPaperSpec,
  ) => Promise<{ added: number }>
  /** 按筛选范围批量套用标签（已带的跳过）；返回新挂载条数 */
  bulkAddTag: (
    tagId: string,
    spec: BulkPaperSpec,
  ) => Promise<{ added: number }>
  /** 出处改名：目标名已存在则并入（引用重指并删源条目），否则仅改名；返回是否并入与受影响论文数 */
  renameVenue: (id: string, name: string) => Promise<{ merged: boolean, moved: number }>
  /** 删除零引用出处条目；仍被引用时报错 */
  deleteVenue: (id: string) => Promise<{ ok: boolean }>
  /** 新建出处：名字折大小写幂等（已存在返回现有行） */
  addVenue: (name: string) => Promise<{ id: string, name: string }>
  /** 新增或移除出处的手动标签绑定，新增时按路径复用同名标签。 */
  changeVenueTag: (venueId: string, change: VenueTagChange) => Promise<{ changed: boolean }>
  /**
   * @description 取论文 BibTeX：库内已有直接返回；否则按 arXiv ID/DOI 经本地转换器联网获取并落库。reason=no-id 表示无标识符无法获取，error 表示联网/解析失败。
   */
  fetchPaperBibtex: (
    id: string,
  ) => Promise<{
    bibtex: string | null
    reason?: 'no-id' | 'error'
    error?: string
  }>
  /** 获取网页标题和摘要，可选加载封面。 */
  linkPreview: (url: string, cover: boolean) => Promise<import('@shared/types').LinkPreview | null>
  /** 获取站点徽标的数据地址。 */
  linkIcon: (url: string) => Promise<string | null>
  /** 用系统默认浏览器打开外链 */
  openExternal: (url: string) => Promise<unknown>
  /**
   * @description 在系统资源管理器中打开日志文件夹（userData/logs）。
   */
  openLogs: () => Promise<unknown>
  /** 该论文附件登记列表 */
  listAttachments: (id: string) => Promise<AttachmentResult>
  /** 查询主附件或最早登记的 PDF。 */
  defaultAttachment: (id: string) => Promise<AttachmentFile | null>
  /** 一次读取默认 PDF 元数据及匹配的磁盘封面。 */
  readCoverCache: (id: string) => Promise<{ pdf: AttachmentFile | null, epoch: number | null, bytes: Uint8Array | null }>
  /** 写入仍与源文件匹配的 WebP 封面。 */
  writeCoverCache: (id: string, version: string, epoch: number, bytes: Uint8Array) => Promise<void>
  /** 本地封面占用字节数。 */
  coverCacheSize: () => Promise<number>
  /** 清空本地封面。 */
  clearCoverCache: () => Promise<void>
  /** 用系统默认程序打开附件相对路径 */
  openAttachment: (id: string, name: string) => Promise<unknown>
  /**
   * @description 把已登记附件作为系统文件拖动项启动。
   * @param paperId 附件所属论文 id。
   * @param fileName 附件根目录内的相对路径。
   * @param previewDataUrl 附件拖动卡片的 PNG 数据地址。
   */
  startAttachmentDrag: (paperId: string, fileName: string, previewDataUrl: string) => Promise<void>
  /**
   * @description 判断系统拖入的文件是否来自 PaperBrain 附件目录。
   * @param path 系统文件拖放提供的绝对路径。
   * @returns 已登记附件来源；其它文件返回 null。
   */
  resolveAttachmentDrag: (path: string) => Promise<{ paperId: string, fileName: string } | null>
  /**
   * @description 论文检索：filters 为结构化筛选，各源按共享能力表消费（不支持的维度不执行并在 UI 标明）；query 与筛选至少其一生效；cursor 为上次响应的 next（null=第一页）。
   */
  searchPapers: (
    query: string,
    source: string,
    cursor: string | null,
    limit: number,
    filters?: SearchFilters,
  ) => Promise<SearchResult>
  /**
   * @description 检索本机论文库的题录、附件与已保存文字，并返回索引进度。
   * @param query 空白分隔的检索词；每个词都须在同一篇论文中命中。
   * @param cursor 上一页响应中的偏移游标；首屏传 null。
   * @param limit 每页最多返回论文数。
   */
  searchLibrary: (
    query: string,
    cursor: string | null,
    limit: number,
  ) => Promise<LibrarySearchResult>
  /**
   * @description 请求刷新本机论文库的全文索引。
   * @param rebuild 主动重建时传入 true，重新提取附件文字。
   * @returns 当前索引进度。
   */
  refreshLibrarySearch: (rebuild?: boolean) => Promise<LibrarySearchProgress>
  /** 搜索缓存条数（设置页清理区展示）。 */
  searchCacheCount: () => Promise<number>
  /** 清空搜索缓存（设置页清理按钮）。 */
  searchCacheClear: () => Promise<{ ok: boolean }>
  /**
   * @description 读取 EasyScholar 本机配置与刷新进度。
   */
  easyScholarStatus: () => Promise<EasyScholarStatus>
  /**
   * @description 读取供设置页编辑的本机 EasyScholar 密钥。
   */
  easyScholarGetKey: () => Promise<string>
  /**
   * @description 保存或移除 EasyScholar 密钥，只返回配置状态和刷新进度。
   */
  easyScholarSetKey: (secretKey: string) => Promise<EasyScholarStatus>
  /**
   * @description 读取指定出处的绑定标签、期刊指标和查询状态。
   */
  easyScholarVenueStatus: (venueId: string) => Promise<EasyScholarVenueStatus>
  /**
   * @description 排队刷新指定出处，省略标识时刷新文库中引用的出处。
   */
  easyScholarRefresh: (venueId?: string) => Promise<void>
  /**
   * @description 摘要检测：统一提取引擎对本地 PDF 首页做版面推理，返回摘要文本（null = 未检出/失败）。
   */
  extractAbstract: (path: string) => Promise<{ abstract: string | null }>

  /**
   * @description 生成检测标注 PDF：按当前所选版面模型逐页取框（缺页经检测池补检），
   *  画类别色框与英文标签后写 `<原名>.layout.pdf` 并复用/插入非主附件行；本调用后台触发
   *  （重复触发/校验失败抛错），完成与失败经 layout-pdf-ready/layout-pdf-failed 事件。
   */
  generateLayoutPdf: (
    paperId: string,
    attachmentId: string,
  ) => Promise<{ ok: boolean }>

  /* 翻译管线：检测进提取引擎、翻译编排+回填在 translate 域；进度经 translate-progress 事件 */
  /**
   * @description 启动该 PDF 附件的英文翻译任务；可用页码范围限制翻译页面。生成的译文 PDF 会自动添加到同一论文，同名时覆盖。
   * @param attachmentId PDF 附件 id。
   * @param pageRange 英文逗号分隔的单页或闭区间，如 1-3,5；空白表示整册。
   * @returns 用于关联事件和取消请求的本次任务 id。
   * @remarks 页码从 1 起算且仅接受半角阿拉伯数字组成的正整数；区间含首尾，起始页不得大于结束页。
   *   空格可出现在分隔符两侧；PDF 页数上限由检测阶段校验。
   */
  translateAttachment: (
    attachmentId: string,
    pageRange?: string,
  ) => Promise<{ ok: boolean, runId: string }>
  /**
   * @description 取消指定翻译并等待任务收尾，任务已结束或不匹配时返回 ok 为 false。
   */
  cancelTranslation: (attachmentId: string, runId: string) => Promise<{ ok: boolean }>
  /**
   * @description 连接测试：发送一条最短 chat 请求，实际消耗个位数 token；cfg 使用模型管理页当前编辑的端点配置逐项测试。
   */
  translateTest: (cfg?: {
    baseUrl?: string
    key?: string
    model?: string
  }) => Promise<{ ok: boolean, elapsedMs?: number, error?: string }>
  /**
   * @description 商业翻译引擎连接测试：以凭证卡当前编辑值发一次最小试译（消耗极少量额度）；失败带人话错误。
   * @param engine 商业引擎值（deepl/azure/google-cloud/aliyun/tencent/volcano/youdao-zhiyun）。
   * @param config 该引擎的凭证字段包（当前编辑草稿，未落盘也生效）。
   */
  translateEngineTest: (
    engine: string,
    config: unknown,
  ) => Promise<{ ok: boolean, elapsedMs?: number, error?: string }>
  /**
   * @description 划词翻译：对选中文本即时翻译（临时不落库）；引擎取「划词引擎」设置（内置免费引擎/凭证齐备的商业引擎/模型档案）。
   */
  translateSelection: (
    text: string,
  ) => Promise<{ ok: boolean, text?: string, error?: string }>
  /** 未提供译文时使用当前句子引擎，否则保存手动编辑结果。 */
  translatePaperTitle: (paperId: string, title: string, previous: string, value?: string) => Promise<void>
  /** 启动时显式指定列表范围，重试沿用原批次。 */
  titleBatch: (action: TitleBatchAction, filter?: PaperQuery['filter']) => Promise<TitleBatchStatus>
  /**
   * @description 清理区统计（缓存条数 / 有术语表的论文数）；实时增量订阅 translate-* 事件。
   */
  translateStats: () => Promise<{ cacheCount: number, glossaryPapers: number }>
  /**
   * @description 清空块级翻译缓存（术语表不动）。
   */
  translateClearCache: () => Promise<{ ok: boolean }>
  /**
   * @description 清空全部术语表（重翻会重新挖掘）。
   */
  translateClearGlossary: () => Promise<{ ok: boolean }>

  /**
   * @description 提取引擎抢占统计（会话累计，重启归零）；实时增量订阅 extract-stats 事件。
   */
  extractStats: () => Promise<{ count: number, wastedMs: number }>
  /**
   * @description 查询模型目录、安装状态和下载进度。
   */
  extractModelsStatus: () => Promise<ExtractModelsStatus>
  /**
   * @description 打开系统目录选择器并保存所选模型目录。
   */
  extractModelsPickDirectory: () => Promise<{ canceled: boolean }>
  /**
   * @description 下载指定提取模型组。
   */
  extractModelDownload: (id: ExtractModelId) => Promise<{ cancelled: boolean }>
  /**
   * @description 取消指定提取模型组的下载。
   */
  extractModelCancelDownload: (id: ExtractModelId) => Promise<{ ok: boolean }>

  /**
   * @description 提取记录（设置页）：最近的提取任务行，新 → 旧。
   */
  extractTasks: () => Promise<{
    tasks: Array<{
      id: string
      kind: string
      state: string
      title: string | null
      pdfPath: string
      resultCount: number | null
      lastError: string | null
      createdAt: string | null
      finishedAt: string | null
    }>
  }>

  /**
   * @description 引用条目原文（正文引用点气泡）：按论文 + 附件文件名 + 编号回查已提取的参考文献条目。
   */
  getReference: (
    paperId: string,
    fileName: string,
    num: string,
  ) => Promise<{ raw: string } | null>

  /**
   * @description 词句收藏：列出全部（最新在前）。
   */
  wordbookList: () => Promise<{ entries: WordbookEntry[] }>
  /**
   * @description 收藏一条词/短语（trim + 忽略大小写去重；已存在返回 exists 供提示）。
   */
  wordbookAdd: (
    text: string,
    meaning: string,
  ) => Promise<{ ok: boolean, exists?: boolean, error?: string }>
  /**
   * @description 更新某条释义。
   */
  wordbookUpdate: (
    id: string,
    meaning: string,
  ) => Promise<{ ok: boolean, error?: string }>
  /**
   * @description 删除某条。
   */
  wordbookDelete: (id: string) => Promise<{ ok: boolean, error?: string }>

  /**
   * @description 代理连通性测试：用给定代理值临时探测，返回是否可用 + 状态/耗时或错误。
   */
  proxyTest: (
    value: string,
  ) => Promise<{ ok: boolean, status?: number, ms?: number, error?: string }>

  /**
   * @description 显示/聚焦阅读窗；带论文与附件时打开对应阅读标签，并可指定 PDF 页码。
   */
  openReader: (
    paperId?: string,
    fileName?: string,
    page?: number,
    restoreLatexSelection?: boolean,
  ) => Promise<unknown>
  /** 在主窗口的论文列表中定位条目。 */
  showPaperInLibrary: (paperId: string) => Promise<unknown>
  /**
   * @description 读取附件原始字节（ArrayBuffer），供阅读窗 pdf.js 使用；name 为附件夹内相对路径。
   */
  readPdf: (id: string, name: string) => Promise<ArrayBuffer>
  /**
   * @description 核对附件版本。空串表示缺失，null 表示已通知阅读窗口迁移路径。
   */
  attachmentVersion: (id: string, name: string) => Promise<string | null>
  /**
   * @description 打开目录选择器，设置 Tectonic 引擎或宏包缓存位置。
   * @returns 用户取消状态与所选目录路径。
   */
  latexPickDirectory: () => Promise<{ canceled: boolean, path: string }>
  /**
   * @description 查询 Tectonic 安装状态与当前目录配置。
   * @returns 引擎版本、引擎目录和宏包缓存目录。
   */
  latexEngineStatus: () => Promise<LatexEngineStatus>
  /**
   * @description 下载并安装或升级 Windows x64 Tectonic。
   * @returns 安装后的引擎版本；用户取消时标记 cancelled。
   */
  latexEngineInstall: () => Promise<{ version: string, cancelled: boolean }>
  /**
   * @description 取消正在进行的 Tectonic 引擎安装。
   * @returns 是否有安装任务收到取消请求。
   */
  latexEngineCancel: () => Promise<{ ok: true, cancelled: boolean }>
  /**
   * @description 为条目创建默认 LaTeX 项目并登记 `main.tex`。
   * @param paperId 论文条目 id。
   * @returns 自动生成的项目目录与主文件附件路径。
   */
  latexProjectCreate: (
    paperId: string,
  ) => Promise<{ directory: string, fileName: string }>
  /**
   * @description 列出指定 LaTeX 工作区的文件树。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @returns 工作区中的文件与目录条目。
   */
  latexWorkspaceFiles: (
    paperId: string,
    workspaceRoot: string,
  ) => Promise<LatexWorkspaceEntry[]>
  /**
   * @description 在系统资源管理器中定位工作区条目或打开所在目录。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @param entryPath 工作区内的条目相对路径；文件定位所在文件夹并选中，文件夹直接打开，空串表示打开工作区根目录。
   * @returns 成功结果；路径无效或目录无法打开时返回 error。
   */
  latexWorkspaceReveal: (
    paperId: string,
    workspaceRoot: string,
    entryPath: string,
  ) => Promise<{ ok: true } | { error: string }>
  /**
   * @description 在 LaTeX 工作区中新建文件或文件夹。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @param targetDirectory 新条目所在的工作区相对目录，空串表示工作区根目录。
   * @param kind 新建类型。
   * @param name 单个文件或文件夹名称。
   * @returns 新条目的工作区相对路径。
   */
  latexWorkspaceCreate: (
    paperId: string,
    workspaceRoot: string,
    targetDirectory: string,
    kind: 'file' | 'directory',
    name: string,
  ) => Promise<{ path: string }>
  /**
   * @description 重命名 LaTeX 工作区内的文件或文件夹。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @param entryPath 工作区内的条目相对路径。
   * @param newName 新名称。
   * @returns 新条目的工作区相对路径或错误信息。
   */
  latexWorkspaceRename: (
    paperId: string,
    workspaceRoot: string,
    entryPath: string,
    newName: string,
  ) => Promise<{ path: string, warning?: string } | { error: string }>
  /**
   * @description 对 LaTeX 工作区内的文件和文件夹逐项执行批量操作。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @param operation 复制、移动或永久删除。
   * @param paths 工作区内的源条目相对路径清单。
   * @param targetDirectory 复制或移动的目标目录；空串表示工作区根目录。
   * @returns 每个源路径对应的成功结果或失败原因。
   * @remarks 单项失败不会中止后续条目。
   */
  latexWorkspaceBatch: (
    paperId: string,
    workspaceRoot: string,
    operation: LatexWorkspaceBatchOperation,
    paths: string[],
    targetDirectory?: string,
  ) => Promise<LatexWorkspaceBatchResult>
  /**
   * @description 将系统文件管理器拖入的文件和文件夹复制到 LaTeX 工作区。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @param targetDirectory 目标目录，空串表示工作区根目录。
   * @param entries 拖入的文件和目录清单。
   * @param resolution 已确认时应用于本次全部冲突的处理方式。
   * @returns 导入结果；首次发现冲突时只返回清单，不写入文件。
   */
  latexWorkspaceImport: (
    paperId: string,
    workspaceRoot: string,
    targetDirectory: string,
    entries: LatexImportEntry[],
    resolution?: LatexImportResolution,
  ) => Promise<LatexImportResult>
  /** 排他重建已删除的文件或另存副本。 */
  recoverDocument: (paperId: string, fileName: string, content: string, copy: boolean) => Promise<string>
  /** 申请、更新或释放附件编辑归属。 */
  documentState: (paperId: string, fileName: string, state: 'clean' | 'dirty' | 'release') => Promise<boolean>
  /**
   * @description 读取 LaTeX 工作区中的文本文件。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @param fileName 工作区内的文本相对路径。
   * @returns UTF-8 文本内容。
   */
  latexSourceRead: (
    paperId: string,
    workspaceRoot: string,
    fileName: string,
  ) => Promise<string>
  /**
   * @description 读取 LaTeX 工作区中允许预览的图片或 PDF。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @param fileName 工作区内的图片或 PDF 相对路径。
   * @returns 文件原始字节。
   */
  latexWorkspaceAssetRead: (
    paperId: string,
    workspaceRoot: string,
    fileName: string,
  ) => Promise<ArrayBuffer>
  /**
   * @description 保存 LaTeX 工作区中的文本文件。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @param fileName 工作区内的文本相对路径。
   * @param content 完整 UTF-8 文本内容。
   * @param expectedContent 写入前文本，内容变化时拒绝保存。
   * @returns 保存结果。
   */
  latexSourceSave: (
    paperId: string,
    workspaceRoot: string,
    fileName: string,
    content: string,
    expectedContent: string,
  ) => Promise<{ ok: boolean }>
  /**
   * @description 编译 LaTeX 源码并返回状态与临时 PDF 文件名。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @param entryFile 工作区内的 `.tex` 编译入口。
   * @param skipImages 是否以占位框跳过普通图片编译。
   * @returns 编译结果与日志；可恢复的编译错误可与预览 PDF 文件名同时返回。
   */
  latexCompile: (
    paperId: string,
    workspaceRoot: string,
    entryFile: string,
    skipImages: boolean,
  ) => Promise<LatexCompileResult>
  /**
   * @description 取消工作区正在运行的编译。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @returns 是否取消了运行中的任务。
   */
  latexCompileCancel: (
    paperId: string,
    workspaceRoot: string,
  ) => Promise<{ cancelled: boolean }>
  /**
   * @description 读取当前编译入口对应的临时 PDF 字节。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @param entryFile 工作区内的 `.tex` 编译入口。
   * @returns PDF 文件字节。
   */
  latexPreviewRead: (
    paperId: string,
    workspaceRoot: string,
    entryFile: string,
  ) => Promise<ArrayBuffer>
  /**
   * @description 反查预览 PDF 上的一个点对应的源码位置。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @param entryFile 工作区内的 `.tex` 编译入口。
   * @param pageNumber 一基页码。
   * @param x 页面左上原点的横坐标（PDF bp）。
   * @param y 页面左上原点的纵坐标（PDF bp）。
   * @returns 命中源码位置；缺少同步数据或该区域无源码记录时返回对应失败状态。
   */
  latexPreviewSynctexEdit: (
    paperId: string,
    workspaceRoot: string,
    entryFile: string,
    pageNumber: number,
    x: number,
    y: number,
  ) => Promise<LatexSynctexEditResult>
  /** @description 查询同一源文件内最接近指定行的 PDF 位置。 */
  latexPreviewSynctexView: (
    paperId: string,
    workspaceRoot: string,
    entryFile: string,
    fileName: string,
    lineNumber: number,
  ) => Promise<LatexSynctexPoint | null>
  /**
   * @description 将临时 PDF 保存到附件目录并登记为附件。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @param entryFile 工作区内的 `.tex` 编译入口。
   * @returns 已登记 PDF 的附件相对路径。
   */
  latexPreviewSave: (
    paperId: string,
    workspaceRoot: string,
    entryFile: string,
  ) => Promise<{ fileName: string }>
  /**
   * @description 打开系统保存对话框，将编译预览另存为 PDF。
   * @returns 保存后的文件名，取消时返回 null。
   */
  latexPreviewSaveAs: (paperId: string, workspaceRoot: string, entryFile: string) => Promise<string | null>
  /**
   * @description 查询 Overleaf 账号连接状态。
   */
  latexOverleafStatus: () => Promise<OverleafAccountStatus>
  /**
   * @description 使用粘贴的 Cookie 连接 Overleaf 账号。
   * @param cookie 官方站 Cookie 值、名称和值或 Cookie 请求头。
   * @returns 验证成功时返回账号邮箱。
   */
  latexOverleafConnect: (cookie: string) => Promise<{ email?: string }>
  /**
   * @description 断开 Overleaf 账号并清除本机凭据（绑定与同步日志保留）。
   */
  latexOverleafDisconnect: () => Promise<{ ok: true }>
  /**
   * @description 查询工作区的 Overleaf 项目绑定。
   */
  latexOverleafBindingGet: (
    paperId: string,
    workspaceRoot: string,
  ) => Promise<OverleafBindingInfo>
  /**
   * @description 列出本机所有 LaTeX 工作区的 Overleaf 绑定。
   */
  latexOverleafBindingsList: () => Promise<OverleafWorkspaceBinding[]>
  /**
   * @description 列出账号可见的 Overleaf 项目。
   */
  latexOverleafProjects: () => Promise<OverleafProjectSummary[]>
  /**
   * @description 在 Overleaf 新建空白项目。
   * @param name 项目名。
   */
  latexOverleafProjectCreate: (name: string) => Promise<OverleafProjectSummary>
  /**
   * @description 把远端项目下载并绑定到指定论文的新工作区。
   */
  latexOverleafProjectImport: (paperId: string, projectId: string, projectName: string) => Promise<OverleafProjectImportResult>
  /**
   * @description 绑定工作区与 Overleaf 项目；已有基线保留。
   */
  latexOverleafBind: (
    paperId: string,
    workspaceRoot: string,
    projectId: string,
    projectName: string,
  ) => Promise<{ ok: true }>
  /**
   * @description 解除工作区的 Overleaf 绑定（同步日志保留）。
   */
  latexOverleafUnbind: (
    paperId: string,
    workspaceRoot: string,
  ) => Promise<{ ok: true }>
  /**
   * @description 计算一次双向同步的执行计划（不写入任何一侧）。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @param dirtyPaths 编辑器有未保存缓冲的工作区相对路径，命中文件整条跳过。
   */
  latexOverleafSyncPlan: (
    paperId: string,
    workspaceRoot: string,
    dirtyPaths: string[],
    automatic: boolean,
  ) => Promise<OverleafSyncPlan | import('@shared/overleaf').OverleafSyncPause>
  /** 释放尚未执行的 Overleaf 同步计划及其临时文件。 */
  latexOverleafPlanDiscard: (paperId: string, workspaceRoot: string, planId: string) => Promise<{ ok: true }>
  /**
   * @description 读取指定同步计划中单个项目的两侧预览。
   */
  latexOverleafPlanFileRead: (paperId: string, workspaceRoot: string, planId: string, path: string) => Promise<OverleafPlanFilePreview>
  /**
   * @description 执行已确认的同步计划。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @param decision 冲突裁决与已确认的删除清单。
   */
  latexOverleafSyncExecute: (
    paperId: string,
    workspaceRoot: string,
    decision: OverleafExecuteDecision,
  ) => Promise<OverleafSyncExecuteResult | import('@shared/overleaf').OverleafSyncPause>
  /** 从指定同步记录恢复独立副本，返回新目录或取消。 */
  latexOverleafRecoverCopies: (paperId: string, workspaceRoot: string, runId: number) => Promise<string | null>
  /**
   * @description 读取工作区最近的 Overleaf 同步日志（新在前，含文件明细）。
   */
  latexOverleafLogList: (
    paperId: string,
    workspaceRoot: string,
  ) => Promise<OverleafSyncRunSummary[]>
  /** 将指定 PDF 附件导出为 Markdown，并保存在同一论文附件目录。 */
  exportPdfToMarkdown: (
    paperId: string,
    attachmentId: string,
  ) => Promise<{ fileName: string }>
  /**
   * @description 读取 PDF 附件已保存的生成大纲；没有结果时返回 null。
   */
  getAttachmentOutline: (
    paperId: string,
    fileName: string,
  ) => Promise<PdfOutlineNode[] | null>
  /**
   * @description 手动扫描 PDF 全文并保存 `paragraph_title` 检测结果。
   */
  extractOutline: (
    paperId: string,
    fileName: string,
  ) => Promise<PdfOutlineNode[]>
  /**
   * @description 读取笔记、画布或 React Flow 图表附件的完整 UTF-8 内容。
   */
  readText: (id: string, name: string) => Promise<string>
  /** 使用本地 Markdown 附件创建云文档。 */
  uploadAttachmentToCloudDocs: (id: string, name: string, provider: CloudDocsProvider) => Promise<CloudDocsUploadResult>
  /**
   * @description 文本附件自动保存：把编辑器内容写回附件文件。
   * @param id 论文 id。
   * @param name 附件相对路径。
   * @param content 编辑器产出的文本。
   * @param expectedContent 编辑器最近读取或保存的内容；磁盘内容变化时阻止旧版本写入。
   * @returns 写入结果；基准不匹配时包含磁盘最新内容。
   */
  writeText: (
    id: string,
    name: string,
    content: string,
    expectedContent: string,
  ) => Promise<TextWriteResult>
  /**
   * @description 按模板新建文本附件。
   * @param id 论文 ID。
   * @param kind 文本附件类型。
   * @returns 去重后的文件名。
   */
  createTextAttachment: (id: string, kind: TextAttachmentKind) => Promise<string>
  /**
   * @description 画布截图渲染应答：阅读窗把 canvas-render-request 的渲染结果回填主进程（callId 结算等待）。
   */
  canvasRenderResolve: (args: {
    callId: string
    ok: boolean
    image?: { data: string, mimeType: string }
    reason?: string
  }) => Promise<unknown>
  /**
   * @description 标注按附件文件取出：paperId + 附件夹内相对路径（同一论文多 PDF 互不共享）。
   */
  listAnnotations: (paperId: string, fileName: string) => Promise<Annotation[]>
  /**
   * @description 读取附件各页的手动批注卡片顺序，以页码为键。
   */
  listAnnotationCardLayouts: (
    paperId: string,
    fileName: string,
  ) => Promise<Record<number, AnnotationCardOrder>>
  /**
   * @description 当该页排布仍等于读取值时，提交两栏顺序或恢复自动排布。
   * @param paperId 论文条目 id。
   * @param fileName 附件夹内的 PDF 文件名。
   * @param page 页码。
   * @param expected 操作开始时读取的手动顺序，自动排布时为 null。
   * @param order 提交的两栏顺序，null 表示恢复自动排布。
   */
  saveAnnotationCardLayout: (
    paperId: string,
    fileName: string,
    page: number,
    expected: AnnotationCardOrder | null,
    order: AnnotationCardOrder | null,
  ) => Promise<void>
  /** 新建标注行并返回 */
  addAnnotation: (payload: Record<string, unknown>) => Promise<Annotation>
  /** 原子合并同一附件的高亮和下划线批注。 */
  mergeAnnotations: (paperId: string, fileName: string, ids: string[]) => Promise<Annotation>
  /** 更新标注字段（仅 patch 指定键）并返回最新行 */
  updateAnnotation: (
    id: string,
    patch: {
      comment?: string
      color?: string
      kind?: string
      style?: string | null
      segments?: AnnotationSegment[]
    },
  ) => Promise<Annotation>
  /** 删除标注行 */
  deleteAnnotation: (id: string) => Promise<boolean>

  /**
   * @description 上报阅读证据增量（主进程按「活跃阅读」门控后合并 trace 并重算自动进度；手动值不受影响）。
   */
  reportReading: (
    paperId: string,
    delta: {
      doc?: { totalPages: number, pageChars: number[] }
      /** 聚焦阅读时长（秒），每个心跳仅计一次。 */
      activeSeconds?: number
      dwell?: Record<string, number>
    },
  ) => Promise<{
    accepted: boolean
    progress?: number
    progressSource?: string
  }>
  /**
   * @description 弃用手动值：从持久化 trace 重算自动进度并写回（progress_source='auto'）。
   */
  resetReadingProgress: (paperId: string) => Promise<Paper>

  /* ACP agent（阅读窗面板/独立聊天窗/全局聊天页共用；流式经 agent-update 事件，标注定位请求经 agent-annotate-request 事件） */
  /**
   * @description 已知 agent 清单与引擎可用性（deep=true 的探测结果落本机缓存 cache.json 跨重启复用；refresh=true 忽略缓存强制重探；enabled 读 settings.agentConfig）。
   */
  agentList: (
    deep?: boolean,
    refresh?: boolean,
  ) => Promise<
    Array<{
      id: string
      name: string
      available: boolean
      enabled: boolean
      /** 引擎文件在但 --version 跑不出（装了却跑不起来；仅 deep=true 判定） */
      broken?: boolean
      source?: string
      reason?: string
      engineVersion?: string
      /** 探测到的引擎可执行文件路径 */
      enginePath?: string
      /** 手动选择引擎目录时展示的目录与入口说明。 */
      engineDirHint?: string
    }>
  >
  /**
   * @description 连接测试：spawn 适配器 → initialize 握手 → 立即结束适配器进程；全程无模型调用零 token。
   */
  agentTest: (
    agentId: string,
  ) => Promise<{
    ok: boolean
    elapsedMs: number
    engineVersion?: string
    error?: string
  }>
  /**
   * @description 弹出目录选择对话框（agent 引擎目录手动指定）。
   */
  agentPickEngineDir: () => Promise<{ canceled: boolean, filePaths: string[] }>
  /**
   * @description 手动引擎目录落库前验证：按目标 Agent 的已知布局定位入口并检查可运行性；失败不落库。
   */
  agentVerifyEngineDir: (
    dir: string,
    agentId: string,
  ) => Promise<{
    ok: boolean
    enginePath?: string
    engineVersion?: string
    error?: string
  }>
  /**
   * @description 更新会话配置选项（模型选择等；select 传选项 value，boolean 传 true/false）；返回更新后的完整选项状态。
   */
  agentSetConfigOption: (
    sessionId: string,
    configId: string,
    value: string | boolean,
  ) => Promise<{ configOptions: unknown[] }>
  /**
   * @description 切换 ACP v1 Agent 会话模式。
   * @param sessionId ACP 会话标识。
   * @param modeId Agent 提供的模式标识。
   * @returns 当前模式状态；切换完成由 agent-update 通知确认。
   */
  agentSetMode: (
    sessionId: string,
    modeId: string,
  ) => Promise<{ modes: AgentModeState | null }>
  /**
   * @description 回传 Agent 单次操作权限选择。
   * @param requestId PaperBrain 内部权限请求标识。
   * @param optionId Agent 提供的选项标识；null 表示取消。
   * @returns 请求是否仍有效并已回传。
   */
  agentPermissionResolve: (
    requestId: string,
    optionId: string | null,
  ) => Promise<{ ok: boolean }>
  /**
   * @description 发送用户消息（内容块数组：文本与 base64 图片；图片按引擎能力直读或降级剔除）。
   * 流式更新走 agent-update 事件，返回即本轮回合结束。
   */
  agentPrompt: (
    sessionId: string,
    parts: PromptPart[],
  ) => Promise<{ ok: boolean }>
  /**
   * @description 取消在途回合。
   */
  agentCancel: (sessionId: string) => Promise<{ ok: boolean }>
  /**
   * @description 标注应答：阅读窗按 anchorId+keyword 定位 quads 落库后回填（agent-annotate-request 的 callId）。
   */
  agentAnnotateResolve: (args: {
    callId: string
    ok: boolean
    annotationId?: string
    reason?: string
  }) => Promise<{ ok: boolean }>

  /* agent 独立聊天窗（停靠面板 ↔ 独立窗；快照在活跃承载方间迁移，弹出窗拉取接管快照，收回走 agent-chat-dock-request / agent-chat-return） */
  /**
   * @description 弹出聊天窗：按 docKey 建窗（已有则聚焦），快照挂起待弹出窗拉取。
   */
  agentChatUndock: (args: {
    docKey: string
    title: string
    snapshot: unknown
  }) => Promise<null>
  /**
   * @description 请求收回：向该文档的聊天窗发收回请求，由聊天窗出快照走 return 流程。
   */
  agentChatDock: (docKey: string) => Promise<boolean>
  /**
   * @description 收回完成：快照转发给承载该文档的阅读标签并关闭聊天窗（聊天窗调用）。
   */
  agentChatReturn: (args: {
    docKey: string
    id: string
    snapshot: unknown
  }) => Promise<null>
  /**
   * @description 快照回传失败时恢复独立窗的事件投递。
   */
  agentChatReturnFailed: (docKey: string, id: string) => Promise<null>
  /**
   * @description 查询该文档聊天是否弹在独立窗（阅读窗重载/切标签后校准用）。
   */
  agentChatState: (docKey: string) => Promise<{ undocked: boolean }>
  /**
   * @description 拉取该文档的待接管快照（弹出聊天窗挂载时调用；无挂起快照返回 null）。
   */
  agentChatSnapshotGet: (docKey: string) => Promise<unknown>
  /**
   * @description 「添加到聊天」op 路由：undocked 转发独立窗（routed=true），否则生产端本地应用。
   */
  chatAttachRoute: (args: {
    docKey: string
    op: unknown
  }) => Promise<{ routed: boolean }>

  /* 聊天会话（chats.sqlite 持久化；全局页与阅读窗面板共用；流式复用 agent-update 事件与 agent_prompt/agent_cancel/agent_set_config_option） */
  /**
   * @description 新建聊天会话（agent 须已启用）；cwd 记当前存储根；paperId/fileName 带值为论文绑定会话（全局页不传）。
   */
  chatSessionCreate: (
    agentId: string,
    paperId?: string,
    fileName?: string,
  ) => Promise<ChatSession>
  /**
   * @description 为阅读面板复用文件最近活跃的会话，缺少历史时按默认 agent 创建。
   * @returns 无历史且缺少可用默认 agent 时返回 null。
   */
  chatSessionEnsure: (paperId: string, fileName: string, agentId?: string) => Promise<ChatSession | null>
  /**
   * @description 全部聊天会话（updatedAt 降序 = 最近活跃在前）。
   */
  chatSessionList: () => Promise<ChatSession[]>
  /**
   * @description 会话改名；不存在抛错。
   */
  chatSessionRename: (id: string, title: string) => Promise<ChatSession>
  /**
   * @description 空会话原地换绑 agent（一条消息未发时才允许）；同时弃置内存中的 ACP 会话映射。
   * @throws 会话不存在、已开始或 agent 停用时抛错。
   */
  chatSessionSetAgent: (id: string, agentId: string) => Promise<ChatSession>
  /**
   * @description 删除会话（消息级联清除，并弃置内存中的 ACP 会话映射）。
   */
  chatSessionDelete: (id: string) => Promise<{ ok: boolean }>
  /**
   * @description 会话消息（seq 升序）。
   */
  chatMessagesList: (sessionId: string) => Promise<ChatMessage[]>
  /**
   * @description 读取会话中尚未关闭的历史恢复提示。
   */
  chatRecoveryList: (chatId: string) => Promise<ChatRecoveryMarker[]>
  /**
   * @description 关闭指定消息边界的历史恢复提示。
   */
  chatRecoveryDismiss: (chatId: string, beforeSeq: number) => Promise<{ ok: boolean }>
  /**
   * @description 持久化一条新用户消息，图片文件随消息一起保存。
   */
  chatMessageAppend: (sessionId: string, message: ChatMessage) => Promise<{ seq: number }>
  /**
   * @description 增量更新一条流式消息。
   */
  chatMessageUpsert: (sessionId: string, message: ChatMessage) => Promise<{ ok: boolean }>
  /**
   * @description 在本轮完整消息写入后清除会话恢复待办。
   * @param sessionId 本地会话标识。
   * @param userSeq 本轮用户消息顺序号。
   */
  chatMessagesCompleteTurn: (sessionId: string, userSeq: number) => Promise<{ ok: boolean }>
  /**
   * @description 打开聊天会话：按 initialize 能力协商原生恢复（resume 优先、load 兜底，load 回放被抑制），
   *   全部失败或无原生会话时新建；resumed=false 表示原生上下文重建（界面提示上下文已重建）。
   * @param agentId Agent 标识。
   * @param chatId 聊天会话标识。
   * @param pages 论文绑定会话的锚点页文本（懒取；批注定位与 get_page_text 依赖）；全局会话不传。
   * @param seedBeforeSeq 已追加的用户消息顺序号，供历史恢复提示定位。
   */
  agentChatOpen: (
    agentId: string,
    chatId: string,
    pages?: string[],
    seedBeforeSeq?: number,
  ) => Promise<{
    sessionId: string
    configOptions: unknown[]
    modes: AgentModeState | null
    pendingPermissions: AgentPermissionRequest[]
    resumed: boolean
    contextSeedPending: boolean
  }>
  /**
   * @description 离开聊天页时弃置该会话的内存 ACP 映射（库内持久化不受影响）。
   */
  agentChatClose: (chatId: string) => Promise<{ ok: boolean }>

  /* RSS 订阅：源管理 / 拉取 / 条目 / 入库 */
  /**
   * @description 订阅源列表（含各源未读数）。
   */
  rssListFeeds: () => Promise<{ feeds: Feed[] }>
  /**
   * @description 添加自定义 feed（先拉取校验并取标题，成功即回填条目）；existed=该地址此前已在订阅列表；url 非 http(s) 或解析失败返回 error。
   */
  rssAddFeed: (
    url: string,
    title?: string,
  ) => Promise<{ feed?: Feed, existed?: boolean, error?: string }>
  /**
   * @description 更新源：启停 / 改名 / 改址（改址先试拉校验，成功后单事务换址重拉并按 guid 保留旧条目状态）。
   */
  rssUpdateFeed: (
    id: string,
    patch: { enabled?: boolean, title?: string, url?: string },
  ) => Promise<{ feed?: Feed, error?: string }>
  /**
   * @description 删除源（连带其条目）。
   */
  rssDeleteFeed: (id: string) => Promise<{ ok: boolean }>
  /**
   * @description 手动刷新单个源。
   */
  rssRefreshFeed: (id: string) => Promise<{ added: number, error?: string }>
  /**
   * @description 刷新全部启用源。
   */
  rssRefreshAll: () => Promise<{
    added: number
    errors: number
    feeds: number
  }>
  /**
   * @description 条目分页列表（feedId 为空=全部启用源；按发布时间倒序；offset/limit 分页，unreadOnly 仅未读）。
   */
  rssListItems: (
    feedId?: string | null,
    opts?: { offset?: number, limit?: number, unreadOnly?: boolean },
  ) => Promise<{ items: FeedItem[], total: number }>
  /**
   * @description 标记单条已读。
   */
  rssMarkRead: (itemId: string) => Promise<{ ok: boolean }>
  /**
   * @description 标记全部已读（feedId 为空=全部启用源）。
   */
  rssMarkAllRead: (feedId?: string | null) => Promise<{ ok: boolean }>
  /**
   * @description 条目入库为论文（复用 addPaper 判重；命中重复返回 duplicate 并标记已入库）。
   */
  rssImportItem: (
    itemId: string,
  ) => Promise<{ paper?: Paper, error?: string, duplicate?: boolean, paperId?: string }>
  /**
   * @description 翻译条目摘要（复用全局翻译缓存；成功返回译文，失败返回 error）。
   */
  rssTranslateItem: (
    itemId: string,
  ) => Promise<{ ok: boolean, text?: string, error?: string }>

  /** 读设置键值包 */
  getConfig: () => Promise<Settings>
  /**
   * @description 保存设置（patch 合并语义）：只传变更键，主进程合并写（双窗并发写不同键互不覆盖）。
   */
  saveConfig: (patch: Partial<Settings>) => Promise<void>

  /**
   * @description 查询当前同步目标设置，返回用于预填密码框的已保存密码。
   * @returns 当前同步目标、启用状态和自动同步状态。
   */
  syncGetConfiguration: () => Promise<SyncConfiguration>
  /**
   * @description 查询本机保存的最近 50 次同步历史。
   * @returns 按完成时间从新到旧排列的同步记录。
   */
  syncGetHistory: () => Promise<SyncHistoryEntry[]>
  /**
   * @description 检查 WebDAV 服务器和目标目录可访问后保存同步目标并返回其密码。
   * @param connection WebDAV 地址、目录与凭据。
   * @returns 已保存的目标摘要。
   */
  syncConfigureWebDav: (
    connection: WebDavConnectionInput,
  ) => Promise<WebDavTargetSummary>
  /**
   * @description 检查 S3 桶可访问后保存同步目标。
   * @param connection S3 区域、桶、前缀和凭据。
   * @returns 已保存的 S3 目标摘要。
   */
  syncConfigureS3: (connection: S3ConnectionInput) => Promise<S3TargetSummary>
  /**
   * @description 检查 R2 桶可访问后保存同步目标。
   * @param connection R2 账号或端点、桶、前缀和凭据。
   * @returns 已保存的 R2 目标摘要。
   */
  syncConfigureR2: (connection: R2ConnectionInput) => Promise<R2TargetSummary>
  /**
   * @description 开启或关闭本机自备存储同步并返回更新后的设置。
   * @param enabled 是否启用同步。
   * @returns 更新后的同步设置。
   */
  syncSetEnabled: (enabled: boolean) => Promise<SyncConfiguration>
  /**
   * @description 手动执行一轮按本机方向配置的自备存储同步。
   * @returns 本轮记录、附件传输量和冲突数。
   */
  syncRun: () => Promise<SyncRunResult>
  /**
   * @description 保存本机的自备存储同步方向。
   * @param mode 双向、只推送或只拉取模式。
   * @returns 更新后的同步设置。
   */
  syncSetMode: (mode: SyncMode) => Promise<SyncConfiguration>
  /**
   * @description 保存自动同步间隔并从当前时间重新计时。
   * @param intervalMinutes 1 至 10080 分钟的整数间隔。
   * @returns 更新后的同步设置。
   */
  syncSetInterval: (intervalMinutes: number) => Promise<SyncConfiguration>
  /**
   * @description 应用用户选择的冲突值并重新执行同步。
   * @param resolutions 用户针对冲突标识提交的选择。
   * @returns 冲突裁决后的同步结果。
   */
  syncResolveConflicts: (
    resolutions: SyncConflictResolution[],
  ) => Promise<SyncRunResult>
  /**
   * @description 以本机文库覆盖升级远端清单（远端结构版本过旧时的恢复动作）。
   * @returns 覆盖升级的传输摘要。
   */
  syncRebuildRemote: () => Promise<SyncRunResult>

  /* 存储位置（迁移 = 复制到新目录 → 核对 → 写配置 → 重启） */
  /**
   * @description 当前存储根、默认位置与是否处于默认位置。
   */
  storageGet: () => Promise<{
    dataDir: string
    defaultDir: string
    isDefault: boolean
  }>
  /**
   * @description 在系统资源管理器中打开当前存储根。
   */
  storageOpen: () => Promise<null>
  /**
   * @description 目录选择对话框（选上级文件夹）；取消时 path/suggested 为空串，suggested = 上级文件夹 + 预设子文件夹名。
   */
  storagePickDir: () => Promise<{
    canceled: boolean
    path: string
    suggested: string
  }>
  /**
   * @description 迁移前探测：校验目标并统计源文件数/体积/目标磁盘剩余空间。
   */
  storageProbe: (
    target: string,
  ) => Promise<{
    target: string
    files: number
    bytes: number
    freeBytes: number
  }>
  /**
   * @description 执行迁移（冻结写入 → 复制 → 文件数与字节核对 → 写配置）；成功后主进程自动重启。
   */
  storageMigrate: (target: string) => Promise<{ ok: true }>
  /**
   * @description 取消进行中的迁移（删除目标副本，留在原位置）。
   */
  storageMigrateCancel: () => Promise<null>

  /* 应用更新（GitHub Releases 托管；状态推送经 updater-state 事件） */
  /**
   * @description 查询当前更新状态与应用版本号。
   */
  updaterStatus: () => Promise<UpdaterSnapshot>
  /**
   * @description 手动检查更新；发现新版自动进入后台下载。
   * @remarks dev 无 dev-app-update.yml 或检查失败时抛错；已有检查/下载/待装任务时直接返回当前快照不重查。
   */
  updaterCheck: () => Promise<UpdaterSnapshot>
  /**
   * @description 退出应用并静默安装已下载的更新，装完自动重启。
   */
  updaterInstall: () => Promise<{ ok: boolean }>

  /**
   * @description 读取首次设置或启动存储恢复状态。
   */
  welcomeGet: () => Promise<WelcomeStatus>
  /**
   * @description 只读检查候选存储目录，不写配置、不创建数据库或启动应用。
   */
  welcomeInspectDir: (path: string) => Promise<WelcomeStatus>
  /**
   * @description 打开系统目录选择器选择现有存储目录。
   */
  welcomePickDir: () => Promise<{ canceled: boolean, path: string }>
  /**
   * @description 校验所选存储目录，并在用户确认时于空目录新建数据库。
   */
  welcomeUseDir: (
    path: string,
    createConfirmed?: boolean,
  ) => Promise<WelcomeStatus>
  /**
   * @description 在系统文件管理器中定位存储配置或数据库位置。
   */
  welcomeReveal: (path: string) => Promise<null>

  /** 最小化主窗 */
  winMinimize: () => void
  /** 最大化/还原主窗（切换） */
  winMaximize: () => void
  /** 关闭主窗 */
  winClose: () => void
  /**
   * @description 订阅最大化状态（首帧回当前值）；返回退订函数。
   */
  onMaximized: (cb: (max: boolean) => void) => () => void

  /**
   * @description 订阅主进程/其他窗口事件；cb 收到 { payload }，返回退订函数。
   */
  on: <Event extends string>(event: Event, cb: (e: { payload: ReaderTabEventPayload<NoInfer<Event>> }) => void) => () => void
  /**
   * @description 广播事件到全部窗口。
   */
  emit: (event: string, payload?: unknown) => void
  /**
   * @description HTML5 拖入的 File 对象 → 磁盘绝对路径（拖拽入库用）。
   */
  pathForFile: (file: File) => string
}

declare global {
  interface Window {
    api: Api
  }
}

export {}

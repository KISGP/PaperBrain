/**
 * @description preload：contextBridge 暴露完整 window.api（渲染层唯一后端入口）。
 * 方法与 src/main/app/ipc.ts 的命令总表一一对应（invoke 命令名 = 域 commands 键）；
 * 类型契约见 src/shared/api.d.ts ——四处新增/改名须同步。
 */

import { type Api } from '@shared/api.d'
import { type AuthorizationReply, CANCELLED_ERROR_CODE, CancelledError, isCancelledError } from '@shared/cancelledError'
import { CHAT_PART_SIZE, type ChatPart, ChatParts } from '@shared/chatSnapshot'
import { type FeishuFileAction } from '@shared/cloudDocs/feishu'
import { type CloudDocsProvider } from '@shared/cloudDocs/provider'
import { type VenueTagChange } from '@shared/easyScholar'
import { type ExtractModelId } from '@shared/extractModels'
import { type TextAttachmentKind } from '@shared/lib/attachmentKinds'
import { type ReadingDelta } from '@shared/lib/reading'
import { isUiStyle, UI_STYLE } from '@shared/lib/settingsMeta'
import {
  normalizeSchemePair,
  normalizeThemeSchemeRef,
  schemeCssVars,
} from '@shared/lib/themeSchemes'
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
} from '@shared/sync'
import { type AnnotationCardOrder, type AttachmentCopyResult, type AttachmentRevealTarget, type AttachmentSource, type BulkPaperSpec, type PaperLocateQuery, type PaperQuery, type PdfDownloadOutcome, type TextWriteResult } from '@shared/types'
import { type UpdaterSnapshot } from '@shared/updater'
import { type ZoteroSelection } from '@shared/zotero'
import { contextBridge, ipcRenderer, webUtils } from 'electron'

// 主题与配色方案开机同步：渲染层脚本执行前写入 html data-theme 与方案 CSS 变量，首帧即目标配色
// （异步读设置会在首帧闪默认色）。主进程已按 system 档解析成 light/dark。
// sandbox:false 下 preload 可触 DOM，但本包 tsconfig 无 DOM lib，经 globalThis 显式收窄。
try {
  const boot = ipcRenderer.sendSync('theme_boot') as unknown
  const doc = (
    globalThis as {
      document?: {
        documentElement: {
          dataset: Record<string, string>
          style: { setProperty: (name: string, value: string) => void }
        }
      }
    }
  ).document
  if (doc && boot && typeof boot === 'object') {
    const payload = boot as { theme?: unknown, uiStyle?: unknown, scheme?: unknown, pair?: unknown }
    const mode = payload.theme === 'dark'
      ? 'dark'
      : 'light'
    doc.documentElement.dataset.theme = mode
    doc.documentElement.dataset.uiStyle = isUiStyle(payload.uiStyle)
      ? payload.uiStyle
      : UI_STYLE.def
    const vars = schemeCssVars(
      normalizeThemeSchemeRef(payload.scheme),
      normalizeSchemePair(payload.pair),
      mode,
    )
    for (const [name, value] of Object.entries(vars)) {
      doc.documentElement.style.setProperty(name, value)
    }
  }
}
catch {
  /* 主进程未就绪等异常保持浅色与默认方案 */
}

/**
 * @description 调用主进程命令（命令名 = 域 commands 键）。
 * @param cmd 命令名。
 * @param args 参数包（缺省空包）。
 * @returns 主进程返回值。
 * @remarks 主进程返回的结构化取消在 preload 上下文中还原为 CancelledError。
 */
async function invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  const out = (await ipcRenderer.invoke('invoke', cmd, args ?? {})) as unknown
  if (out && typeof out === 'object' && 'invokeError' in (out as Record<string, unknown>)) {
    const invokeError = (out as Record<string, unknown>).invokeError
    if (invokeError && typeof invokeError === 'object') {
      const details = invokeError as { message?: unknown, code?: unknown }
      const message = typeof details.message === 'string'
        ? details.message
        : String(invokeError)
      if (details.code === CANCELLED_ERROR_CODE)
        throw new CancelledError(message)
      throw new Error(message)
    }
    throw new Error(String(invokeError))
  }
  return out
}

/**
 * @description 通过普通数据向渲染层传递授权结果及取消码。
 * @remarks contextBridge 复制错误时会丢弃错误的自定义字段。
 */
async function invokeAuthorization<T>(cmd: string, args?: Record<string, unknown>): Promise<AuthorizationReply<T>> {
  try {
    return { ok: true, value: await invoke(cmd, args) as T }
  }
  catch (error) {
    if (isCancelledError(error))
      return { ok: false, code: error.code, message: error.message }
    throw error
  }
}

/**
 * @description 二进制命令调用：主进程返回的 Buffer（structured clone 为 Uint8Array）还原为 ArrayBuffer。
 */
async function invokeBinary(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  const out = (await invoke(cmd, args))
  if (out instanceof ArrayBuffer)
    return out
  if (out instanceof Uint8Array)
    return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength)
  return out
}

/**
 * @description 事件订阅回调：主进程事件信封的载荷原样透传。
 */
type EventCallback = (e: { payload: unknown }) => void

/**
 * @description 事件通道订阅表：事件名 → 订阅记录。
 * @remarks 同一回调重复订阅保留多条记录，与逐监听器注册语义一致。
 */
const eventSubs = new Map<string, Set<{ cb: EventCallback }>>()

const returnedChats = new ChatParts()

/**
 * @description 保持窗口 API 的快照语义，限制单次跨进程克隆量。
 */
async function sendChatSnapshot(cmd: string, { snapshot, ...args }: { docKey: string, title?: string, id?: string, snapshot: unknown }): Promise<null> {
  const json = JSON.stringify(snapshot)
  if (!json)
    throw new Error('聊天快照为空')
  const id = crypto.randomUUID()
  let index = 0
  for (let start = 0; start < json.length;) {
    let end = Math.min(start + CHAT_PART_SIZE, json.length)
    if (end < json.length && json.charCodeAt(end - 1) >= 0xD800 && json.charCodeAt(end - 1) <= 0xDBFF)
      end--
    const part: ChatPart = {
      id,
      index,
      data: json.slice(start, end),
      last: end === json.length,
    }
    await invoke(cmd, { ...args, part })
    index++
    start = end
  }
  return null
}

/**
 * @description 顺序拉取同一文档的快照，缺片时拒绝接管。
 */
async function readChatSnapshot(docKey: string): Promise<unknown> {
  const parts: string[] = []
  for (;;) {
    const part = await invoke('agent_chat_snapshot_get', { docKey, index: parts.length }) as ChatPart | null
    if (!part && !parts.length)
      return null
    if (!part || part.id !== docKey || part.index !== parts.length)
      throw new Error('聊天快照传输中断')
    parts.push(part.data)
    if (part.last)
      return JSON.parse(parts.join(''))
  }
}

// 事件通道只保留一个监听器，业务订阅按事件名在表内分发；派发前快照，订阅增删不影响本轮。
ipcRenderer.on('event', (_e: unknown, m: unknown) => {
  const env = m as { event?: unknown, payload?: unknown } | null
  if (!env || typeof env.event !== 'string')
    return
  const set = eventSubs.get(env.event)
  if (!set || set.size === 0)
    return
  if (env.event === 'agent-chat-return') {
    const { docKey, part, openPanel } = env.payload as { docKey: string, part: ChatPart, openPanel: boolean }
    const parts = returnedChats.accept(part)
    if (!parts)
      return
    env.payload = {
      docKey,
      openPanel,
      snapshot: JSON.parse(parts.join('')) as unknown,
    }
  }
  for (const entry of [...set]) entry.cb({ payload: env.payload })
})

const api = {
  /**
   * @description 查询本机飞书连接。
   */
  feishuStatus: () => invoke('feishu_status'),
  /**
   * @description 绑定或创建飞书应用，也可用本机应用发起浏览器授权。
   */
  feishuRegister: ((useBrowser?: boolean) => invokeAuthorization('feishu_register', { useBrowser })) satisfies Api['feishuRegister'],
  /**
   * @description 查询飞书扫码连接的确认步骤。
   */
  feishuRegistrationStatus: () => invoke('feishu_registration_status'),
  /**
   * @description 在系统浏览器打开当前飞书确认页。
   */
  feishuOpenRegistration: () => invoke('feishu_open_registration'),
  /**
   * @description 取消正在进行的飞书授权。
   */
  feishuCancelConnect: () => invoke('feishu_cancel_connect'),
  /**
   * @description 退出飞书账号，可同时清除本机应用凭证。
   * @returns 本机是否还保存着扫码绑定的应用凭证。
   */
  feishuDisconnect: (forgetApplication?: boolean) => invoke('feishu_disconnect', { forgetApplication }),
  /**
   * @description 获取飞书文件夹的一页文件。
   */
  feishuList: (folder?: string, page?: string) => invoke('feishu_list', { folder, page }),
  /**
   * @description 在飞书文件夹中创建空白文档。
   */
  feishuCreate: (title: string, folder?: string) => invoke('feishu_create', { title, folder }),
  /**
   * @description 在当前文件夹创建飞书文件夹。
   */
  feishuCreateFolder: (name: string, folder?: string) => invoke('feishu_folder_create', { name, folder }),
  /**
   * @description 搜索当前用户可见的飞书文档。
   */
  feishuSearch: (query: string) => invoke('feishu_search', { query }),
  /**
   * @description 将 Markdown 文本创建为飞书文档。
   */
  feishuImportMarkdown: (title: string, markdown: string, folder?: string) =>
    invoke('feishu_markdown_import', { title, markdown, folder }),
  /**
   * @description 管理飞书云空间文件。
   */
  feishuFileAction: (token: string, type: string, input: FeishuFileAction) =>
    invoke('feishu_file_action', { token, type, ...input }),
  /**
   * @description 获取飞书知识空间。
   */
  feishuWikiSpaces: (page?: string) => invoke('feishu_wiki_spaces', { page }),
  /**
   * @description 获取飞书知识空间或节点的子节点。
   */
  feishuWikiNodes: (spaceId: string, parentNodeToken?: string, page?: string) =>
    invoke('feishu_wiki_nodes', { spaceId, parentNodeToken, page }),
  /**
   * @description 鉴权并在阅读窗口打开飞书文档组件。
   * @param token 飞书文档标识。
   * @param title 阅读标签标题。
   * @param type 飞书文档类型。
   */
  feishuOpenEditor: (token: string, title: string, type: 'doc' | 'docx') =>
    invoke('feishu_open_editor', { token, title, type }),

  /**
   * @description 查询 Google Docs OAuth 配置与本机账号连接。
   */
  googleDocsStatus: () => invoke('google_docs_status'),
  /**
   * @description 保存当前设备的 Google 桌面端 OAuth 客户端配置。
   * @param clientId Google Cloud 中创建的客户端标识。
   * @param clientSecret 新密钥；空字符串会清除密钥，省略时仅在客户端标识不变的情况下保留。
   */
  googleDocsSetClientId: (clientId: string, clientSecret?: string) => invoke('google_docs_set_client_id', { clientId, clientSecret }),
  /**
   * @description 使用系统浏览器连接 Google 账号。
   */
  googleDocsConnect: (() => invokeAuthorization('google_docs_connect')) satisfies Api['googleDocsConnect'],
  /**
   * @description 取消正在进行的 Google OAuth 授权。
   */
  googleDocsCancel: () => invoke('google_docs_cancel'),
  /**
   * @description 撤销 Google 授权并清除本机连接。
   */
  googleDocsDisconnect: () => invoke('google_docs_disconnect'),
  /**
   * @description 读取当前账号可访问的 Google Docs 一页。
   * @param pageToken Google Drive 分页标记。
   */
  googleDocsList: (pageToken?: string) => invoke('google_docs_list', { pageToken }),
  /**
   * @description 在系统浏览器打开指定 Google Docs 文档。
   * @param fileId Google Drive 文件标识。
   */
  googleDocsOpen: (fileId: string) => invoke('google_docs_open', { fileId }),
  /**
   * @description 查询本机腾讯文档授权状态。
   */
  tencentDocsStatus: () => invoke('tencent_docs_status'),
  /**
   * @description 在系统浏览器打开腾讯文档授权页。
   */
  tencentDocsAuthorize: () => invoke('tencent_docs_authorize'),
  /**
   * @description 获取用户在浏览器中确认的腾讯文档授权。
   */
  tencentDocsFinishAuthorization: () => invokeAuthorization<void>('tencent_docs_finish_authorization'),
  /**
   * @description 清除本机腾讯文档连接或待确认授权。
   */
  tencentDocsDisconnect: () => invoke('tencent_docs_disconnect'),
  /**
   * @description 获取个人根目录或指定文件夹中的一页节点。
   */
  tencentDocsList: (folderId?: string, start?: number) => invoke('tencent_docs_list', { folderId, start }),
  /**
   * @description 在当前目录创建空白腾讯智能文档。
   */
  tencentDocsCreate: (title: string, folderId?: string) => invoke('tencent_docs_create', { title, folderId }),
  /**
   * @description 查询指定文件是否为腾讯智能文档。
   */
  tencentDocsIsSmartDocument: (fileId: string) => invoke('tencent_docs_is_smart_document', { fileId }),
  /**
   * @description 在腾讯智能文档末尾追加正文。
   */
  tencentDocsAppend: (fileId: string, content: string) => invoke('tencent_docs_append', { fileId, content }),
  /**
   * @description 在系统浏览器打开腾讯文档网页编辑器。
   */
  tencentDocsOpen: (url: string) => invoke('tencent_docs_open', { url }),
  /**
   * @description 在阅读窗口打开腾讯文档网页编辑器。
   */
  tencentDocsOpenEditor: (fileId: string, url: string, title: string) =>
    invoke('tencent_docs_open_editor', { fileId, url, title }),
  /* Zotero */
  /**
   * @description 选择 Zotero 数据目录。
   * @returns 是否取消及选择的目录。
   */
  zoteroPickDirectory: () => invoke('zotero_pick_directory'),
  /**
   * @description 查询包含数据库的标准 Zotero 数据目录。
   */
  zoteroDefaultDirectory: () => invoke('zotero_default_directory'),
  /**
   * @description 读取已扫描文献的指定批次。
   * @param scanId 扫描令牌。
   * @param page 从零开始的批次号。
   * @returns 本批文献。
   */
  zoteroScanPage: (scanId: string, page: number) => invoke('zotero_scan_page', { scanId, page }),
  /**
   * @description 只读扫描 Zotero 数据目录。
   * @param directory Zotero 数据目录。
   * @returns 扫描令牌及文献、附件摘要。
   */
  zoteroScan: (directory: string) => invoke('zotero_scan', { directory }),
  /**
   * @description 导入已扫描的 Zotero 文献与选中附件。
   * @param scanId 扫描令牌。
   * @param selections 论文与附件选择及重复字段来源。
   * @returns 导入汇总。
   */
  zoteroImport: (scanId: string, selections: Array<ZoteroSelection>) =>
    invoke('zotero_import', { scanId, selections }),
  /**
   * @description 启用或停用 Zotero Connector 服务。
   * @param enabled 是否启用。
   * @returns 当前开关、监听状态及可能的绑定错误。
   */
  connectorSetEnabled: (enabled: boolean) => invoke('connector_set_enabled', { enabled }),
  /**
   * @description 抓取网页入库题录。
   * @param input 论文网页链接或 DOI。
   */
  fetchWebMetadata: (input: string) => invoke('fetch_web_metadata', { input }),
  /* 论文与图谱 */
  dictLoad: () => invoke('dict_load'),
  graphLoad: () => invoke('graph_load'),
  papersQuery: (query: PaperQuery) =>
    invoke('papers_query', { ...query }),
  papersRecent: (limit: number) => invoke('papers_recent', { limit }),
  papersLocate: (query: PaperLocateQuery) =>
    invoke('papers_locate', { ...query }),
  /**
   * @description 扫描全库已保存的笔记和白板内容，列出未引用的粘贴图片。
   * @returns 按论文归属的候选清单。
   */
  findUnreferencedPastedImages: () => invoke('find_unreferenced_pasted_images'),
  paperGet: (id: string) => invoke('paper_get', { id }),
  /**
   * @description 读取论文引用卡片及可用 PDF 信息。
   * @param id 目标论文标识。
   */
  paperReferenceInfo: (id: string) => invoke('paper_reference_info', { id }),
  bulkAdd: (payloads: Record<string, unknown>[]) => invoke('bulk_add', { payloads }),
  addPaper: (payload: Record<string, unknown>) => invoke('add_paper', { payload }),
  downloadPdf: (id: string) => invoke('download_pdf', { id }) as Promise<PdfDownloadOutcome>,
  downloadPdfFromUrl: (id: string, url: string) => invoke('download_pdf_from_url', { id, url }) as Promise<PdfDownloadOutcome>,
  cancelDownload: (id: string) => invoke('cancel_download', { id }),
  updatePaper: (id: string, patch: unknown) => invoke('update_paper', { id, patch }),
  deletePaper: (id: string) => invoke('delete_paper', { id }),
  bulkDelete: (spec: BulkPaperSpec) => invoke('bulk_delete', { spec }),
  bulkAddGroup: (groupId: string, spec: BulkPaperSpec) => invoke('bulk_add_group', { groupId, spec }),
  bulkAddTag: (tagId: string, spec: BulkPaperSpec) => invoke('bulk_add_tag', { tagId, spec }),
  renameVenue: (id: string, name: string) => invoke('rename_venue', { id, name }),
  deleteVenue: (id: string) => invoke('delete_venue', { id }),
  addVenue: (name: string) => invoke('add_venue', { name }),
  changeVenueTag: (venueId: string, change: VenueTagChange) => invoke('change_venue_tag', { venueId, change }),
  /** 取论文 BibTeX：库内已有直接返回，否则按 arXiv ID/DOI 联网获取并落库 */
  fetchPaperBibtex: (id: string) => invoke('fetch_paper_bibtex', { id }),

  /* 附件 */
  listAttachments: (id: string) => invoke('list_attachments', { id }),
  defaultAttachment: (id: string) => invoke('default_attachment', { id }),
  readCoverCache: (id: string) => invoke('cover_cache_read', { id }),
  writeCoverCache: (id: string, version: string, epoch: number, bytes: Uint8Array) =>
    invoke('cover_cache_write', { id, version, epoch, bytes }),
  coverCacheSize: () => invoke('cover_cache_size'),
  clearCoverCache: () => invoke('cover_cache_clear'),
  openAttachment: (id: string, name: string) => invoke('open_attachment', { id, name }),
  startAttachmentDrag: async (paperId: string, fileName: string, previewDataUrl: string) => {
    await invoke('start_attachment_drag', { paperId, fileName, previewDataUrl })
  },
  resolveAttachmentDrag: async (path: string) =>
    await invoke('resolve_attachment_drag', { path }) as { paperId: string, fileName: string } | null,
  /**
   * @description 把外部文件复制到论文附件目录，并保留给定的相对目录结构。
   * @param id 论文 id。
   * @param sources 外部文件路径与附件目标相对路径。
   * @param directories 附件目标相对目录路径。
   */
  attachFile: (id: string, sources: AttachmentSource[], directories: string[] = []) =>
    invoke('attach_file', { id, sources, directories }),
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
  ) =>
    invoke('copy_attachment', {
      sourcePaperId,
      sourceName,
      targetPaperId,
      targetFolderName,
    }) as Promise<AttachmentCopyResult>,
  /**
   * @description 保存并登记剪贴板图片。
   * @param id 论文 id。
   * @param mimeType 图片 MIME 类型。
   * @param data 图片字节。
   * @returns `.assets` 内的附件相对路径。
   */
  savePastedImage: (id: string, mimeType: string, data: Uint8Array) =>
    invoke('save_pasted_image', { id, mimeType, data }),
  /**
   * @description 取消指定附件复制批次。
   * @param batchId 附件复制批次标识。
   * @returns 取消请求结果。
   */
  cancelAttachmentCopy: (batchId: string) => invoke('cancel_attachment_copy', { batchId }),
  renameAttachment: (id: string, oldName: string, newName: string) =>
    invoke('rename_attachment', { id, oldName, newName }),
  /**
   * @description 把附件移动到该论文的子文件夹。
   * @param id 论文 id。
   * @param oldName 附件根目录内的相对路径。
   * @param folderName 目标子文件夹相对路径，空串表示附件根目录。
   */
  moveAttachment: (id: string, oldName: string, folderName: string) =>
    invoke('move_attachment', { id, oldName, folderName }),
  renameAttachmentFolder: (id: string, folderName: string, newName: string) =>
    invoke('rename_attachment_folder', { id, folderName, newName }),
  /**
   * @description 将附件子文件夹递归移入系统回收站。
   * @param id 论文 id。
   * @param folderName 附件夹内的目录相对路径。
   * @returns 成功结果；阅读中的附件、路径或回收站操作失败时返回 error。
   */
  deleteAttachmentFolder: (id: string, folderName: string) =>
    invoke('delete_attachment_folder', { id, folderName }),
  deleteAttachment: (id: string, name: string) => invoke('delete_attachment', { id, name }),
  setMainAttachment: (id: string, attachmentId: string) =>
    invoke('set_main_attachment', { id, attachmentId }),
  /**
   * @description 在系统资源管理器中定位附件文件或打开附件目录。
   * @param id 论文 id。
   * @param name 附件相对路径；目录目标为空串时表示该论文附件目录。
   * @param target 文件定位或目录打开方式，缺省为文件。
   * @returns 成功结果；路径无效、目标不存在或目录无法打开时返回 error。
   */
  revealAttachment: (id: string, name: string, target: AttachmentRevealTarget = 'file') =>
    invoke('reveal_attachment', { id, name, target }),
  readPdf: (id: string, name: string) => invokeBinary('read_pdf', { id, name }),
  /**
   * @description 聚焦时检查附件路径和文件版本。
   */
  attachmentVersion: (id: string, name: string) => invoke('attachment_version', { id, name }),
  latexPickDirectory: () => invoke('latex_pick_directory'),
  latexEngineStatus: () => invoke('latex_engine_status'),
  latexEngineInstall: () => invoke('latex_engine_install'),
  latexEngineCancel: () => invoke('latex_engine_cancel'),
  latexProjectCreate: (paperId: string) => invoke('latex_project_create', { paperId }),
  latexWorkspaceFiles: (paperId: string, workspaceRoot: string) =>
    invoke('latex_workspace_files', { paperId, workspaceRoot }),
  latexWorkspaceReveal: (paperId: string, workspaceRoot: string, entryPath: string) =>
    invoke('latex_workspace_reveal', { paperId, workspaceRoot, entryPath }),
  latexWorkspaceCreate: (
    paperId: string,
    workspaceRoot: string,
    targetDirectory: string,
    kind: 'file' | 'directory',
    name: string,
  ) => invoke('latex_workspace_create', {
    paperId,
    workspaceRoot,
    targetDirectory,
    kind,
    name,
  }),
  latexWorkspaceRename: (paperId: string, workspaceRoot: string, entryPath: string, newName: string) =>
    invoke('latex_workspace_rename', {
      paperId,
      workspaceRoot,
      entryPath,
      newName,
    }),
  /**
   * @description 对 LaTeX 工作区条目执行复制、移动或删除，并返回逐项结果。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @param operation 批量操作类型。
   * @param paths 工作区内的源条目相对路径清单。
   * @param targetDirectory 复制或移动的目标目录；空串表示工作区根目录。
   * @returns 每个源路径对应的操作结果。
   */
  latexWorkspaceBatch: (paperId: string, workspaceRoot: string, operation: import('@shared/types').LatexWorkspaceBatchOperation, paths: string[], targetDirectory?: string) =>
    invoke('latex_workspace_batch', {
      paperId,
      workspaceRoot,
      operation,
      paths,
      targetDirectory,
    }) as Promise<import('@shared/types').LatexWorkspaceBatchResult>,
  /**
   * @description 将系统文件管理器拖入的文件和文件夹复制到 LaTeX 工作区。
   * @param paperId 论文条目 id。
   * @param workspaceRoot 附件目录中的工作区相对路径。
   * @param targetDirectory 目标目录，空串表示工作区根目录。
   * @param entries 拖入的文件和目录清单。
   * @param resolution 已确认时应用于本次全部冲突的处理方式。
   * @returns 导入结果及可能需要确认的目标文件冲突。
   */
  latexWorkspaceImport: (
    paperId: string,
    workspaceRoot: string,
    targetDirectory: string,
    entries: import('@shared/types').LatexImportEntry[],
    resolution?: import('@shared/types').LatexImportResolution,
  ) => invoke('latex_workspace_import', {
    paperId,
    workspaceRoot,
    targetDirectory,
    entries,
    resolution,
  }) as Promise<import('@shared/types').LatexImportResult>,
  recoverDocument: (paperId: string, fileName: string, content: string, copy: boolean) =>
    invoke('recover_document', { paperId, fileName, content, copy }) as Promise<string>,
  documentState: (paperId: string, fileName: string, state: 'clean' | 'dirty' | 'release') =>
    invoke('document_state', { paperId, fileName, state }) as Promise<boolean>,
  latexSourceRead: (paperId: string, workspaceRoot: string, fileName: string) =>
    invoke('latex_source_read', { paperId, workspaceRoot, fileName }),
  latexWorkspaceAssetRead: (paperId: string, workspaceRoot: string, fileName: string) =>
    invokeBinary('latex_workspace_asset_read', { paperId, workspaceRoot, fileName }) as Promise<ArrayBuffer>,
  latexSourceSave: (paperId: string, workspaceRoot: string, fileName: string, content: string, expectedContent: string) =>
    invoke('latex_source_save', {
      paperId,
      workspaceRoot,
      fileName,
      content,
      expectedContent,
    }),
  latexCompile: (paperId: string, workspaceRoot: string, entryFile: string, skipImages: boolean) =>
    invoke('latex_compile', {
      paperId,
      workspaceRoot,
      entryFile,
      skipImages,
    }),
  latexCompileCancel: (paperId: string, workspaceRoot: string) =>
    invoke('latex_compile_cancel', { paperId, workspaceRoot }),
  latexPreviewRead: (paperId: string, workspaceRoot: string, entryFile: string) =>
    invokeBinary('latex_preview_read', { paperId, workspaceRoot, entryFile }),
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
  ) =>
    invoke('latex_preview_synctex_edit', {
      paperId,
      workspaceRoot,
      entryFile,
      pageNumber,
      x,
      y,
    }) as Promise<import('@shared/types').LatexSynctexEditResult>,
  latexPreviewSynctexView: (paperId: string, workspaceRoot: string, entryFile: string, fileName: string, lineNumber: number) =>
    invoke('latex_preview_synctex_view', {
      paperId,
      workspaceRoot,
      entryFile,
      fileName,
      lineNumber,
    }) as Promise<import('@shared/types').LatexSynctexPoint | null>,
  latexPreviewSaveAs: (paperId: string, workspaceRoot: string, entryFile: string) =>
    invoke('latex_preview_save_as', { paperId, workspaceRoot, entryFile }),
  latexPreviewSave: (paperId: string, workspaceRoot: string, entryFile: string) =>
    invoke('latex_preview_save', { paperId, workspaceRoot, entryFile }),
  latexOverleafStatus: () => invoke('latex_overleaf_status') as Promise<import('@shared/overleaf').OverleafAccountStatus>,
  latexOverleafConnect: (cookie: string) =>
    invoke('latex_overleaf_connect', { cookie }) as Promise<{ email?: string }>,
  latexOverleafDisconnect: () => invoke('latex_overleaf_disconnect') as Promise<{ ok: true }>,
  latexOverleafBindingGet: (paperId: string, workspaceRoot: string) =>
    invoke('latex_overleaf_binding_get', { paperId, workspaceRoot }) as Promise<import('@shared/overleaf').OverleafBindingInfo>,
  latexOverleafBindingsList: () => invoke('latex_overleaf_bindings_list') as Promise<import('@shared/overleaf').OverleafWorkspaceBinding[]>,
  latexOverleafProjects: () => invoke('latex_overleaf_projects') as Promise<import('@shared/overleaf').OverleafProjectSummary[]>,
  latexOverleafProjectCreate: (name: string) =>
    invoke('latex_overleaf_project_create', { name }) as Promise<import('@shared/overleaf').OverleafProjectSummary>,
  latexOverleafProjectImport: (paperId: string, projectId: string, projectName: string) =>
    invoke('latex_overleaf_project_import', {
      paperId,
      projectId,
      projectName,
    }) as Promise<import('@shared/overleaf').OverleafProjectImportResult>,
  latexOverleafBind: (paperId: string, workspaceRoot: string, projectId: string, projectName: string) =>
    invoke('latex_overleaf_bind', {
      paperId,
      workspaceRoot,
      projectId,
      projectName,
    }) as Promise<{ ok: true }>,
  latexOverleafUnbind: (paperId: string, workspaceRoot: string) =>
    invoke('latex_overleaf_unbind', { paperId, workspaceRoot }) as Promise<{ ok: true }>,
  latexOverleafSyncPlan: (paperId: string, workspaceRoot: string, dirtyPaths: string[], automatic: boolean) =>
    invoke('latex_overleaf_sync_plan', {
      paperId,
      workspaceRoot,
      dirtyPaths,
      automatic,
    }) as Promise<import('@shared/overleaf').OverleafSyncPlan | import('@shared/overleaf').OverleafSyncPause>,
  latexOverleafPlanDiscard: (paperId: string, workspaceRoot: string, planId: string) =>
    invoke('latex_overleaf_plan_discard', { paperId, workspaceRoot, planId }) as Promise<{ ok: true }>,
  latexOverleafPlanFileRead: (paperId: string, workspaceRoot: string, planId: string, path: string) =>
    invoke('latex_overleaf_plan_file_read', { paperId, workspaceRoot, planId, path }) as Promise<import('@shared/overleaf').OverleafPlanFilePreview>,
  latexOverleafSyncExecute: (paperId: string, workspaceRoot: string, decision: import('@shared/overleaf').OverleafExecuteDecision) =>
    invoke('latex_overleaf_sync_execute', { paperId, workspaceRoot, ...decision }) as Promise<import('@shared/overleaf').OverleafSyncExecuteResult | import('@shared/overleaf').OverleafSyncPause>,
  latexOverleafRecoverCopies: (paperId: string, workspaceRoot: string, runId: number) =>
    invoke('latex_overleaf_recover_copies', { paperId, workspaceRoot, runId }) as Promise<string | null>,
  latexOverleafLogList: (paperId: string, workspaceRoot: string) =>
    invoke('latex_overleaf_log_list', { paperId, workspaceRoot }) as Promise<import('@shared/overleaf').OverleafSyncRunSummary[]>,
  exportPdfToMarkdown: (paperId: string, attachmentId: string) =>
    invoke('export_pdf_markdown', { paperId, attachmentId }),
  getAttachmentOutline: (paperId: string, fileName: string) =>
    invoke('attachment_outline_get', { paperId, fileName }),
  extractOutline: (paperId: string, fileName: string) =>
    invoke('extract_outline', { paperId, fileName }),
  readText: (id: string, name: string) => invoke('read_text', { id, name }),
  uploadAttachmentToCloudDocs: (id: string, name: string, provider: CloudDocsProvider) => invoke('upload_attachment_to_cloud_docs', { id, name, provider }),
  writeText: (id: string, name: string, content: string, expectedContent: string) =>
    invoke('write_text', { id, name, content, expectedContent }) as Promise<TextWriteResult>,
  createTextAttachment: (id: string, kind: TextAttachmentKind) => invoke('create_text_attachment', { id, kind }),
  canvasRenderResolve: (args: { callId: string, ok: boolean, image?: { data: string, mimeType: string }, reason?: string }) =>
    invoke('canvas_render_resolve', args),

  /* 标注 */
  listAnnotations: (paperId: string, fileName: string) =>
    invoke('list_annotations', { paperId, fileName }),
  addAnnotation: (payload: Record<string, unknown>) => invoke('add_annotation', { payload }),
  updateAnnotation: (id: string, patch: unknown) => invoke('update_annotation', { id, patch }),
  mergeAnnotations: (paperId: string, fileName: string, ids: string[]) => invoke('merge_annotations', { paperId, fileName, ids }),
  deleteAnnotation: (id: string) => invoke('delete_annotation', { id }),
  /**
   * @description 读取指定附件的各页手动批注卡片顺序。
   */
  listAnnotationCardLayouts: (paperId: string, fileName: string) =>
    invoke('list_annotation_card_layouts', { paperId, fileName }),
  /**
   * @description 提交整页卡片顺序，附带读到的排布以检测并发修改。
   */
  saveAnnotationCardLayout: (
    paperId: string,
    fileName: string,
    page: number,
    expected: AnnotationCardOrder | null,
    order: AnnotationCardOrder | null,
  ) => invoke('save_annotation_card_layout', {
    paperId,
    fileName,
    page,
    expected,
    order,
  }),

  /* 阅读进度 */
  reportReading: (paperId: string, delta: ReadingDelta) => invoke('report_reading', { paperId, delta }),
  resetReadingProgress: (paperId: string) => invoke('reset_reading_progress', { paperId }),

  /* ACP agent（面板/独立聊天窗/全局聊天页共用） */
  agentList: (deep?: boolean, refresh?: boolean) => invoke('agent_list', { deep, refresh }),
  agentTest: (agentId: string) => invoke('agent_test', { agentId }),
  agentPickEngineDir: () => invoke('agent_pick_engine_dir'),
  agentVerifyEngineDir: (dir: string, agentId: string) => invoke('agent_verify_engine_dir', { dir, agentId }),
  agentSetConfigOption: (sessionId: string, configId: string, value: string | boolean) =>
    invoke('agent_set_config_option', { sessionId, configId, value }),
  agentSetMode: (sessionId: string, modeId: string) => invoke('agent_set_mode', { sessionId, modeId }),
  agentPermissionResolve: (requestId: string, optionId: string | null) =>
    invoke('agent_permission_resolve', { requestId, optionId }),
  agentPrompt: (sessionId: string, parts: Array<Record<string, unknown>>) =>
    invoke('agent_prompt', { sessionId, parts }),
  agentCancel: (sessionId: string) => invoke('agent_cancel', { sessionId }),
  agentAnnotateResolve: (args: { callId: string, ok: boolean, annotationId?: string, reason?: string }) =>
    invoke('agent_annotate_resolve', args),

  /* agent 独立聊天窗 */
  agentChatUndock: (args: { docKey: string, title: string, snapshot: unknown }) =>
    sendChatSnapshot('agent_chat_undock', args),
  agentChatDock: (docKey: string) => invoke('agent_chat_dock', { docKey }),
  agentChatReturn: (args: { docKey: string, id: string, snapshot: unknown }) =>
    sendChatSnapshot('agent_chat_return', args),
  agentChatReturnFailed: (docKey: string, id: string) => invoke('agent_chat_return_failed', { docKey, id }),
  agentChatState: (docKey: string) => invoke('agent_chat_state', { docKey }),
  agentChatSnapshotGet: readChatSnapshot,
  /* 「添加到聊天」op 路由：undocked 转发独立窗（routed=true），否则生产端本地应用 */
  chatAttachRoute: (args: { docKey: string, op: unknown }) =>
    invoke('chat_attach_route', args),

  /* 聊天会话（chats.sqlite 持久化；全局页与阅读窗面板共用；流式复用 agent-update 事件与 agent_prompt/agent_cancel） */
  chatSessionCreate: (agentId: string, paperId?: string, fileName?: string) =>
    invoke('chat_session_create', { agentId, paperId, fileName }),
  /**
   * @description 为阅读面板自动复用或创建文件会话。
   */
  chatSessionEnsure: (paperId: string, fileName: string, agentId?: string) =>
    invoke('chat_session_ensure', { paperId, fileName, agentId }),
  chatSessionList: () => invoke('chat_session_list'),
  chatSessionRename: (id: string, title: string) => invoke('chat_session_rename', { id, title }),
  chatSessionSetAgent: (id: string, agentId: string) => invoke('chat_session_set_agent', { id, agentId }),
  chatSessionDelete: (id: string) => invoke('chat_session_delete', { id }),
  chatMessagesList: (sessionId: string) => invoke('chat_messages_list', { sessionId }),
  chatRecoveryList: (chatId: string) => invoke('chat_recovery_list', { chatId }),
  chatRecoveryDismiss: (chatId: string, beforeSeq: number) => invoke('chat_recovery_dismiss', { chatId, beforeSeq }),
  chatMessageAppend: (sessionId: string, message: unknown) =>
    invoke('chat_messages_append', { sessionId, message }),
  chatMessageUpsert: (sessionId: string, message: unknown) =>
    invoke('chat_messages_upsert', { sessionId, message }),
  chatMessagesCompleteTurn: (sessionId: string, userSeq: number) =>
    invoke('chat_messages_complete_turn', { sessionId, userSeq }),
  agentChatOpen: (agentId: string, chatId: string, pages?: string[], seedBeforeSeq?: number) =>
    invoke('agent_chat_open', {
      agentId,
      chatId,
      pages,
      seedBeforeSeq,
    }),
  agentChatClose: (chatId: string) => invoke('agent_chat_close', { chatId }),

  /* RSS 订阅 */
  rssListFeeds: () => invoke('rss_list_feeds'),
  rssAddFeed: (url: string, title?: string) => invoke('rss_add_feed', { url, title }),
  rssUpdateFeed: (id: string, patch: { enabled?: boolean, title?: string, url?: string }) =>
    invoke('rss_update_feed', { id, patch }),
  rssDeleteFeed: (id: string) => invoke('rss_delete_feed', { id }),
  rssRefreshFeed: (id: string) => invoke('rss_refresh_feed', { id }),
  rssRefreshAll: () => invoke('rss_refresh_all'),
  rssListItems: (feedId?: string | null, opts?: { offset?: number, limit?: number, unreadOnly?: boolean }) =>
    invoke('rss_list_items', {
      feedId,
      ...(opts ?? {}),
    }),
  rssMarkRead: (id: string) => invoke('rss_mark_read', { id }),
  rssMarkAllRead: (feedId?: string | null) => invoke('rss_mark_all_read', { feedId }),
  rssImportItem: (id: string) => invoke('rss_import_item', { id }),
  rssTranslateItem: (id: string) => invoke('rss_translate_item', { id }),

  /* 设置 */
  getConfig: () => invoke('config_get'),
  saveConfig: (s: unknown) => invoke('config_save', { settings: s }),

  /* 同步 */
  /**
   * @description 查询当前同步目标设置，返回用于预填密码框的已保存密码。
   * @returns 当前同步目标、启用状态和自动同步状态。
   */
  syncGetConfiguration: () => invoke('sync_get_configuration'),
  /**
   * @description 查询本机保存的最近 50 次同步历史。
   * @returns 按完成时间从新到旧排列的同步记录。
   */
  syncGetHistory: () => invoke('sync_get_history') as Promise<SyncHistoryEntry[]>,
  /**
   * @description 检查 WebDAV 服务器和目标目录可访问后保存同步目标并返回其密码。
   * @param connection WebDAV 地址、目录与凭据。
   */
  syncConfigureWebDav: (connection: WebDavConnectionInput) =>
    invoke('sync_configure_webdav', { connection }),
  /**
   * @description 检查 S3 桶可访问后保存同步目标。
   * @param connection S3 区域、桶、前缀和凭据。
   * @returns 已保存的 S3 目标摘要。
   */
  syncConfigureS3: (connection: S3ConnectionInput) =>
    invoke('sync_configure_s3', { connection }) as Promise<S3TargetSummary>,
  /**
   * @description 检查 R2 桶可访问后保存同步目标。
   * @param connection R2 账号或端点、桶、前缀和凭据。
   * @returns 已保存的 R2 目标摘要。
   */
  syncConfigureR2: (connection: R2ConnectionInput) =>
    invoke('sync_configure_r2', { connection }) as Promise<R2TargetSummary>,
  /**
   * @description 开启或关闭本机自备存储同步并返回更新后的设置。
   * @param enabled 是否启用同步。
   * @returns 更新后的同步设置。
   */
  syncSetEnabled: (enabled: boolean) =>
    invoke('sync_set_enabled', { enabled }) as Promise<SyncConfiguration>,
  /**
   * @description 手动执行一轮按本机方向配置的自备存储同步。
   * @returns 本轮传输摘要和待处理冲突数。
   */
  syncRun: () => invoke('sync_run') as Promise<SyncRunResult>,
  /**
   * @description 保存本机的自备存储同步方向。
   * @param mode 双向、只推送或只拉取模式。
   * @returns 更新后的同步设置。
   */
  syncSetMode: (mode: SyncMode) =>
    invoke('sync_set_mode', { mode }) as Promise<SyncConfiguration>,
  /**
   * @description 保存自动同步间隔并返回当前同步设置。
   * @param intervalMinutes 自动同步间隔，单位为分钟。
   * @returns 更新后的同步设置。
   */
  syncSetInterval: (intervalMinutes: number) =>
    invoke('sync_set_interval', { intervalMinutes }) as Promise<SyncConfiguration>,
  /**
   * @description 应用用户选择的同步冲突值并重新同步。
   * @param resolutions 用户提交的冲突裁决。
   * @returns 裁决后同步的传输摘要。
   */
  syncResolveConflicts: (resolutions: SyncConflictResolution[]) =>
    invoke('sync_resolve_conflicts', { resolutions }) as Promise<SyncRunResult>,
  /**
   * @description 以本机文库覆盖升级远端清单（远端结构版本过旧时的恢复动作）。
   * @returns 覆盖升级的传输摘要。
   */
  syncRebuildRemote: () => invoke('sync_rebuild_remote') as Promise<SyncRunResult>,

  /* 存储位置 */
  storageGet: () => invoke('storage_get'),
  storageOpen: () => invoke('storage_open'),
  storagePickDir: () => invoke('storage_pick_dir'),
  storageProbe: (target: string) => invoke('storage_probe', { target }),
  storageMigrate: (target: string) => invoke('storage_migrate', { target }),
  storageMigrateCancel: () => invoke('storage_migrate_cancel'),

  /* 应用更新（发现新版后台自动下载，安装经 updaterInstall 静默完成；状态推送经 updater-state 事件） */
  updaterStatus: () => invoke('updater_status') as Promise<UpdaterSnapshot>,
  updaterCheck: () => invoke('updater_check') as Promise<UpdaterSnapshot>,
  updaterInstall: () => invoke('updater_install') as Promise<{ ok: boolean }>,
  welcomeGet: () => invoke('welcome_get'),
  welcomeInspectDir: (path: string) => invoke('welcome_inspect_dir', { path }),
  welcomePickDir: () => invoke('welcome_pick_dir'),
  welcomeUseDir: (path: string, createConfirmed?: boolean) =>
    invoke('welcome_use_dir', { path, createConfirmed }),
  welcomeReveal: (path: string) => invoke('welcome_reveal', { path }),

  /* 搜索 */
  searchPapers: (query: string, source: string, cursor: string | null, limit: number, filters?: unknown) =>
    invoke('search_papers', {
      query,
      source,
      cursor,
      limit,
      filters,
    }),
  /**
   * @description 检索本机论文库的全文索引。
   */
  searchLibrary: (query: string, cursor: string | null, limit: number) =>
    invoke('search_library', { query, cursor, limit }),
  /**
   * @description 请求刷新本机论文库全文索引。
   */
  refreshLibrarySearch: (rebuild = false) => invoke('search_library_refresh', { rebuild }),
  searchCacheCount: () => invoke('search_cache_count'),
  searchCacheClear: () => invoke('search_cache_clear'),
  /**
   * @description 读取 EasyScholar 本机配置与刷新进度。
   */
  easyScholarStatus: () => invoke('easy_scholar_status'),
  /**
   * @description 读取供设置页编辑的本机 EasyScholar 密钥。
   */
  easyScholarGetKey: () => invoke('easy_scholar_get_key'),
  /**
   * @description 保存 EasyScholar 密钥，空串移除本机密钥。
   */
  easyScholarSetKey: (secretKey: string) => invoke('easy_scholar_set_key', { secretKey }),
  /**
   * @description 读取指定出处的期刊指标和查询状态。
   */
  easyScholarVenueStatus: (venueId: string) => invoke('easy_scholar_venue_status', { venueId }),
  /**
   * @description 排队刷新指定出处，省略标识时刷新文库中引用的出处。
   */
  easyScholarRefresh: (venueId?: string) => invoke('easy_scholar_refresh', { venueId }),

  /* 摘要检测：统一提取引擎单页版面推理（Add 页预填用） */
  extractAbstract: (path: string) => invoke('extract_abstract', { path }),

  /* 生成检测标注 PDF（附件右键）：后台生成，完成/失败经 layout-pdf-ready/failed 事件 */
  generateLayoutPdf: (paperId: string, attachmentId: string) =>
    invoke('generate_layout_pdf', { paperId, attachmentId }),

  /**
   * @description 触发 PDF 附件英译中回填；pageRange 可指定页码，空白时翻译整册。
   * @param attachmentId PDF 附件 id。
   * @param pageRange 逗号分隔的页码或闭区间；空白表示整册。
   */
  translateAttachment: (attachmentId: string, pageRange?: string) =>
    invoke('translate_attachment', {
      attachmentId,
      ...(pageRange === undefined
        ? {}
        : { pageRange }),
    }),
  /**
   * @description 取消指定翻译并等待任务收尾。
   */
  cancelTranslation: (attachmentId: string, runId: string) =>
    invoke('cancel_translation', { attachmentId, runId }),
  translateTest: (cfg: { baseUrl?: string, key?: string, model?: string }) => invoke('translate_test', cfg ?? {}),
  translateEngineTest: (engine: string, config: unknown) => invoke('translate_engine_test', { engine, config }),
  translateSelection: (text: string) => invoke('translate_selection', { text }),
  translatePaperTitle: (paperId: string, title: string, previous: string, value?: string) => invoke('translate_paper_title', { paperId, title, previous, value }),
  titleBatch: (...[action, filter]: Parameters<Api['titleBatch']>) => invoke('title_batch', { action, filter }),
  translateStats: () => invoke('translate_stats'),
  translateClearCache: () => invoke('translate_clear_cache'),
  translateClearGlossary: () => invoke('translate_clear_glossary'),

  /* 提取引擎抢占统计（会话累计；实时增量经 extract-stats 事件） */
  extractStats: () => invoke('extract_stats'),

  extractModelsStatus: () => invoke('extract_models_status'),
  extractModelsPickDirectory: () => invoke('extract_models_pick_directory'),
  extractModelDownload: (id: ExtractModelId) => invoke('extract_model_download', { id }),
  extractModelCancelDownload: (id: ExtractModelId) => invoke('extract_model_cancel_download', { id }),

  /* 提取记录（设置页：最近任务行） */
  extractTasks: () => invoke('extract_tasks'),

  /* 引用条目原文（正文引用点气泡） */
  getReference: (paperId: string, fileName: string, num: string) =>
    invoke('reference_get', { paperId, fileName, num }),

  /* 词句收藏 */
  wordbookList: () => invoke('wordbook_list'),
  wordbookAdd: (text: string, meaning: string) => invoke('wordbook_add', { text, meaning }),
  wordbookUpdate: (id: string, meaning: string) => invoke('wordbook_update', { id, meaning }),
  wordbookDelete: (id: string) => invoke('wordbook_delete', { id }),

  /* 代理连通性测试 */
  proxyTest: (value: string) => invoke('proxy_test', { value }),

  /* 字体 */
  fonts_list: () => invoke('fonts_list'),
  fonts_add: () => invoke('fonts_add'),
  fonts_delete: (id: string) => invoke('fonts_delete', { id }),
  fonts_read: (id: string) => invokeBinary('fonts_read', { id }),

  /* 标签字典 */
  addTag: (name: string, parentId?: string | null) => invoke('add_tag', { name, parentId }),
  reorderTags: (parentId: string | null, ids: string[]) =>
    invoke('reorder_tags', { parentId, ids }),
  renameTag: (id: string, name: string) => invoke('rename_tag', { id, name }),
  deleteTags: (ids: string[]) => invoke('delete_tags', { ids }),
  setTagColor: (id: string, color: string) => invoke('set_tag_color', { id, color }),

  /* 分组（名义集合） */
  addGroup: (name: string) => invoke('add_group', { name }),
  renameGroup: (id: string, name: string) => invoke('rename_group', { id, name }),
  deleteGroup: (id: string) => invoke('delete_group', { id }),
  addToGroup: (groupId: string, itemIds: string[]) => invoke('add_to_group', { groupId, itemIds }),
  removeFromGroup: (groupId: string, itemId: string) =>
    invoke('remove_from_group', { groupId, itemId }),
  reorderGroups: (ids: string[]) => invoke('reorder_groups', { ids }),

  /* 图表 */
  listFigures: (paperId: string) => invoke('list_figures', { paperId }),
  /* 「添加到聊天」区域截图（页码 + pt 矩形现场裁剪）与单页检测框查询（页缓存直查） */
  chatAttachImage: (paperId: string, fileName: string, page: number, rect: unknown) =>
    invoke('chat_attach_image', { paperId, fileName, page, rect }),
  pageRegions: (paperId: string, fileName: string, page: number) =>
    invoke('page_regions', { paperId, fileName, page }),
  extractFigures: (paperId: string) => invoke('extract_figures', { paperId }),
  listFormulas: (paperId: string) => invoke('list_formulas', { paperId }),
  extractFormulaAt: (
    paperId: string,
    fileName: string,
    page: number,
    x: number,
    y: number,
    pageWidth: number,
    pageHeight: number,
  ) => invoke('extract_formula_at', {
    paperId,
    fileName,
    page,
    x,
    y,
    pageWidth,
    pageHeight,
  }),

  /* 预览子视图 / 阅读窗 / 外链（主进程就地处理） */
  openPreview: async (url: string, x: number, y: number, w: number, h: number) => {
    await invoke('open_preview', { url, x, y, w, h })
  },
  resizePreview: (x: number, y: number, w: number, h: number) =>
    invoke('resize_preview', { x, y, w, h }),
  closePreview: () => invoke('close_preview'),
  /**
   * @description 打开阅读标签，可选指定 PDF 页码。
   */
  openReader: (paperId?: string, fileName?: string, page?: number, restoreLatexSelection?: boolean) =>
    invoke('open_reader', {
      paperId,
      fileName,
      page,
      restoreLatexSelection,
    }),
  /**
   * @description 在主窗口的论文列表中定位条目。
   * @param paperId 目标论文标识。
   */
  showPaperInLibrary: (paperId: string) => invoke('show_paper_in_library', { paperId }),
  linkPreview: (url: string, cover: boolean) => invoke('link_preview', { url, cover }) as Promise<import('@shared/types').LinkPreview | null>,
  linkIcon: (url: string) => invoke('link_icon', { url }) as Promise<string | null>,
  openExternal: (url: string) => invoke('open_external', { url }),
  openLogs: () => invoke('open_logs'),

  /* 窗口控制 */
  winMinimize: () => ipcRenderer.send('win', 'minimize'),
  winMaximize: () => ipcRenderer.send('win', 'toggleMaximize'),
  winClose: () => ipcRenderer.send('win', 'close'),
  onMaximized: (cb: (max: boolean) => void) => {
    const h = (_e: unknown, v: unknown) => cb(!!v)
    ipcRenderer.on('maximized', h)
    void ipcRenderer.invoke('isMaximized').then(v => cb(!!v))
    return () => ipcRenderer.removeListener('maximized', h)
  },

  /* 事件：订阅（返回退订函数）与广播 */
  on: ((event, cb) => {
    const subs = eventSubs.get(event) ?? new Set<{ cb: EventCallback }>()
    eventSubs.set(event, subs)
    // 回调与载荷通过同一个事件名配对，订阅表只保存路由所需的形状。
    const entry = { cb: cb as EventCallback }
    subs.add(entry)
    return () => {
      subs.delete(entry)
      if (subs.size === 0)
        eventSubs.delete(event)
    }
  }) satisfies Api['on'],
  emit: (event: string, payload?: unknown) => ipcRenderer.send('emit', event, payload),

  /* 拖拽路径 */
  pathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file)
    }
    catch {
      return ''
    }
  },
}

contextBridge.exposeInMainWorld('api', api)

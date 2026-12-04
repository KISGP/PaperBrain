import type { AnnColor } from './lib/annColors'
import type { ThemeSchemeRef } from './lib/themeSchemes'
import type { LibrarySearchProgress } from './search/local/types'
import type { SyncProgress } from './sync'
import type { AgentModeState, AgentPermissionRequest, ThemeSetting, TranslateProgress, TranslateRun } from './types'
import type { UpdaterSnapshot } from './updater'
import type { ZoteroConnectorBindFailure } from './zotero'

/**
 * @description 事件载荷唯一类型表：`event` 通道的业务事件名 → 载荷（渲染层 api.on 的推断源）。
 * @remarks 事件名与 docs/ipc-contract.md 的事件清单保持一致；无载荷的信号事件写 null/undefined。
 */
export interface BackendEventPayload {
  // ---- 库与字典 ----
  'server-changed': null
  'attachments-changed': { paperId?: string }
  'wordbook-changed': null
  'library-search-index-progress': LibrarySearchProgress
  'extract-stats': ExtractStats

  // ---- 设置跨窗同步 ----
  'theme-changed': { setting: ThemeSetting, animated: boolean }
  'theme-scheme-changed': { scheme: ThemeSchemeRef, pair: unknown }
  'ui-font-changed': { value: string }
  'ui-font-size-changed': { value: number | null }
  'pdf-theme-changed': { value: string }
  'ann-colors-changed': { colors: AnnColor[] }

  // ---- 存储迁移 ----
  'storage-migration-progress': StorageMigrationProgress

  // ---- 下载与附件复制 ----
  'pdf-download-progress': { paperId: string, received: number, total: number }
  'pdf-download-done': { paperId: string, file: string, size: number }
  'pdf-download-error': { paperId: string, error: string }
  'pdf-download-cancelled': { paperId: string }
  'attach-copy-started': AttachCopyStarted
  'attach-copy-progress': AttachCopyProgress
  'attach-copy-done': AttachCopyDone
  'attach-copy-failed': AttachCopyFailed
  'attach-copy-batch-done': AttachCopyBatchDone
  'attach-copy-batch-cancelled': AttachCopyBatchDone

  // ---- 提取（图表/公式/大纲） ----
  'figures-progress': { paperId: string, pdfName: string, page: number, totalPages: number, figures: number }
  'figures-extracted': { paperId: string, pdfName: string, count: number }
  'figures-failed': { paperId: string, pdfName: string }
  'figures-idle': { paperId: string }
  'figures-removed': { paperId: string, fileName?: string }
  'formulas-progress': { paperId: string, pdfName: string, page: number, totalPages: number, formulas: number }
  'formulas-extracted': { paperId: string, pdfName: string, count: number }
  'formulas-failed': { paperId: string, pdfName: string, error?: string }
  'formulas-idle': { paperId: string }
  'outline-extract-progress': { paperId: string, fileName: string, page: number, totalPages: number }
  'layout-pdf-ready': { paperId: string, attachmentId: string, fileName: string }
  'layout-pdf-failed': { paperId: string, attachmentId: string, fileName: string, error: string }

  // ---- 翻译 ----
  'translate-started': TranslateRun
  'translate-progress': TranslateProgress
  'translate-done': TranslateRun
  'translate-failed': TranslateRun & { error: string }
  'translate-cancelled': TranslateRun

  // ---- LaTeX ----
  'latex-compile-output': { paperId: string, workspaceRoot: string, text: string }
  'latex-engine-progress': LatexEngineProgress

  // ---- RSS ----
  'rss-updated': { feedId: string | null, added: number, errors?: number }
  'rss-import-progress': RssImportProgress

  // ---- Zotero ----
  'zotero-import-progress': { completed: number, total: number, title: string }
  'zotero-connector-bind-failure': ZoteroConnectorBindFailure

  // ---- 阅读 ----
  'reading-progress-changed': { paperId: string, progress: number, progressSource: 'auto' | 'manual' }

  // ---- 画布 ----
  'canvas-changed': { paperId: string, fileName: string }

  // ---- agent ----
  'agent-update': AgentUpdatePayload
  'agent-permission-request': AgentPermissionRequest
  'agent-permission-resolved': { sessionId?: string, requestId?: string }
  'agent-presets-changed': undefined

  // ---- 应用更新 ----
  'updater-state': UpdaterSnapshot

  // ---- 同步 ----
  'sync-progress': SyncProgress
}

/**
 * @description 存储迁移进度事件载荷（copy/verify/done 三阶段与文件/字节计数）。
 */
export interface StorageMigrationProgress {
  phase: 'copy' | 'verify' | 'done'
  files: number
  bytes: number
  totalFiles: number
  totalBytes: number
}

/**
 * @description 附件复制事件定位：附件批次带 batchId，LaTeX 单文件复制带独立 taskId。
 */
export interface AttachCopyRef {
  itemId: string
  fileName: string
  /** 附件批次标识（附件域批次复制）。 */
  batchId?: string
  /** LaTeX 单文件复制任务标识。 */
  taskId?: string
}

/**
 * @description 附件复制开始事件载荷（批内首个文件名）。
 */
export interface AttachCopyStarted { itemId: string, batchId: string, fileName: string }

/**
 * @description 附件复制进度事件载荷（单文件字节进度）。
 */
export interface AttachCopyProgress extends AttachCopyRef { received: number, total: number }

/**
 * @description 附件复制单文件完成事件载荷。
 */
export interface AttachCopyDone extends AttachCopyRef { size: number }

/**
 * @description 附件复制单文件失败事件载荷。
 */
export interface AttachCopyFailed extends AttachCopyRef { error: string }

/**
 * @description 附件复制批次终态事件载荷（done/cancelled 同形，failures 为逐文件失败清单）。
 */
export interface AttachCopyBatchDone {
  itemId: string
  batchId: string
  failures: Array<{ fileName: string, error: string }>
}

/**
 * @description RSS 订阅源导入/刷新进度事件载荷。
 */
export interface RssImportProgress {
  feedId?: string
  loaded: number
  total: number | null
  done: boolean
  error?: string
}

/**
 * @description LaTeX 引擎安装进度事件载荷。
 */
export interface LatexEngineProgress {
  phase: 'start' | 'download' | 'done' | 'failed' | 'cancelled'
  received?: number
  total?: number
  error?: string
}

/**
 * @description 提取抢占统计（会话累计，重启归零）：count=抢占次数，wastedMs=被抢占任务已运行时长合计。
 */
export interface ExtractStats { count: number, wastedMs: number }

/**
 * @description agent 流式更新事件载荷（kind 判别：chunk/system/thought/tool/mode/config/done/error）。
 */
export interface AgentUpdatePayload {
  sessionId?: string
  kind?: string
  text?: string
  title?: string
  status?: string
  toolCallId?: string
  output?: Array<{ type: string, text?: string, data?: string, mimeType?: string }>
  stopReason?: string
  message?: string
  modes?: AgentModeState | null
  configOptions?: unknown[]
}

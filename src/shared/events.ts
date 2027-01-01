import { type ExtractModelDownloadEvent } from '@shared/extractModels'
import { type AnnColor } from '@shared/lib/annColors'
import { type LatexShortcutDiff } from '@shared/lib/latexShortcuts'
import { type ReadingStats } from '@shared/lib/reading'
import { type UiStyle } from '@shared/lib/settingsMeta'
import { type ThemeSchemeRef } from '@shared/lib/themeSchemes'
import { type OverleafSyncProgress } from '@shared/overleaf'
import { type ReaderTabIcon } from '@shared/readerTabs'
import { type LibrarySearchProgress } from '@shared/search/local/types'
import { type SyncProgress } from '@shared/sync'
import { type AgentContextUsage, type AgentModeState, type AgentPermissionRequest, type AgentToolOutput, type AttachmentRevealTarget, type ChatAttachOp, type ChatSession, type MdImagePasteMode, type ThemeSetting, type ThemeTransitionSetting, type TitleBatchStatus, type TranslateProgress, type TranslateRun, type UiMotionSetting } from '@shared/types'
import { type UpdaterSnapshot } from '@shared/updater'
import { type ZoteroConnectorBindFailure } from '@shared/zotero'

export interface ThemeSweepFrame {
  /** 整窗光带起点，Unix 毫秒。 */
  startAt: number
  /** 窗口内容区宽度，单位为 DIP。 */
  width: number
  /** 窗口内容区高度，单位为 DIP。 */
  height: number
  /** 当前视图在窗口内容区内的边界，单位为 DIP。 */
  bounds: { x: number, y: number, width: number, height: number }
}

/**
 * @description 事件载荷唯一类型表：`event` 通道的业务事件名 → 载荷（渲染层 api.on 的推断源）。
 * @remarks 事件名与 docs/ipc-contract.md 的事件清单保持一致；无载荷的信号事件写 null/undefined。
 */
export interface BackendEventPayload {
  // ---- 库与字典 ----
  'server-changed': null
  /** 单条标题译文写入成功。 */
  'paper-title-translated': { paperId: string, titleTranslation: string, batch: boolean }
  /** 全库标题翻译进度。 */
  'title-batch-progress': TitleBatchStatus
  /** 本机封面磁盘缓存已清除。 */
  'cover-cache-cleared': null
  /** 主库已提交的论文增删，每批一次。 */
  'papers-changed': { added: string[], deleted: string[], venueChanged: boolean }
  /** 创建标签字典项，不涉及论文挂载。 */
  'tag-dictionary-changed': null
  /** 论文的用户标签或出处继承标签变化。 */
  'paper-tags-changed': { paperIds: string[] }
  /** 期刊指标批量刷新的增量写入；字典、图谱与论文窗口等批次结束由 paper-tags-changed 刷新。 */
  'paper-tags-updated': { paperIds: string[] }
  /** 附件变化；fileNames 为本次变化的附件相对路径清单。 */
  'attachments-changed': { paperId?: string, fileNames?: string[], moves?: Array<{ from: string, to: string, id: string }> }
  'wordbook-changed': null
  'library-search-index-progress': LibrarySearchProgress
  'extract-stats': ExtractStats

  // ---- 设置跨窗同步 ----
  'theme-changed': { setting: ThemeSetting, animated: boolean, frame?: ThemeSweepFrame }
  'theme-transition-changed': { setting: ThemeTransitionSetting }
  'theme-scheme-changed': { scheme: ThemeSchemeRef, pair: unknown }
  'ui-font-changed': { value: string }
  'ui-font-size-changed': { value: number | null }
  'pdf-theme-changed': { value: string }
  'ann-colors-changed': { colors: AnnColor[] }
  /** 当前设备的全部窗口同步应用主题。 */
  'ui-style-changed': { style: UiStyle }
  'annotation-card-default-changed': { enabled: boolean }
  'md-image-paste-mode-changed': { mode: MdImagePasteMode }
  'latex-overleaf-autosync-changed': { enabled: boolean, minutes: number }
  'latex-shortcuts-changed': { shortcuts: LatexShortcutDiff }

  // ---- 存储迁移 ----
  'storage-migration-progress': StorageMigrationProgress

  // ---- 下载与附件复制 ----
  'pdf-download-progress': { paperId: string, received: number, total: number }
  'pdf-download-done': { paperId: string, file: string, size: number }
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
  'translate-done': TranslateRun & { failedPages?: number }
  'translate-failed': TranslateRun & { error: string }
  'translate-cancelled': TranslateRun

  // ---- LaTeX ----
  'latex-compile-output': { paperId: string, workspaceRoot: string, text: string }
  'latex-preview-changed': { paperId: string }
  'latex-engine-progress': LatexEngineProgress
  'latex-overleaf-progress': OverleafSyncProgress

  // ---- RSS ----
  'rss-updated': { feedId: string | null, added: number, errors?: number }
  'rss-import-progress': RssImportProgress

  // ---- Zotero ----
  'zotero-import-progress': { completed: number, total: number, title: string }
  'zotero-connector-bind-failure': ZoteroConnectorBindFailure | null

  // ---- 阅读 ----
  'reading-progress-changed': { paperId: string, progress: number, progressSource: 'auto' | 'manual' }
  'reading-last-read-changed': { paperId: string, lastReadAt: string }
  'reading-stats-changed': { paperId: string } & ReadingStats

  // ---- 画布 ----
  'canvas-changed': { paperId: string, fileName: string }

  // ---- agent ----
  'agent-update': AgentUpdatePayload
  'chat-session-title-changed': ChatSession
  /** 聊天历史恢复提示已更新。 */
  'chat-recovery-changed': { chatId: string }
  'agent-permission-request': AgentPermissionRequest
  'agent-permission-resolved': { sessionId: string, requestId: string }
  'agent-presets-changed': undefined

  // ---- 应用更新 ----
  'updater-state': UpdaterSnapshot

  // ---- 同步 ----
  'sync-progress': SyncProgress | null
}

/**
 * @description 事件载荷表（壳/窗口通道）：标签栏、独立聊天窗、阅读窗协作与 LaTeX 工作区的窗口导航
 *   与投递事件（经同一 `event` 通道，主进程对部分载荷原样透传）。
 * @remarks 独立聊天窗快照类载荷（ChatSnapshot）属渲染层 store 内部形态，主进程不解释，此处按 unknown 登记，
 *   消费点自行收窄。
 */
export interface ShellEventPayload {
  // ---- 标签栏壳 ----
  'tab-attach-preview': { active: boolean, title?: string, icon?: ReaderTabIcon }
  'tab-reveal-request': { paperId: string, name: string, target: AttachmentRevealTarget }
  'tab-drag-finish': { tabId: string, detached: boolean }
  'reader-page-jump': { page: number }
  'ghost-pill': { titles: string[], icons: ReaderTabIcon[], w: number, x: number, y: number } | null
  'tab-attachments-picker': { x: number, y: number }
  'tab-attachment-open': { paperId: string, fileName: string }

  // ---- 独立聊天窗 ----
  'agent-chat-dock-request': { docKey: string, id: string }
  'agent-chat-dock-failed': { docKey: string, id: string }
  'agent-chat-closed': { docKey: string, interrupted?: boolean }
  'agent-chat-return': { docKey: string, snapshot: unknown, openPanel: boolean }
  'chat-attach-ready': { docKey: string }
  'chat-attach-deliver': { docKey: string, op: ChatAttachOp }

  // ---- agent 批注协作 ----
  'agent-annotate-request': AgentAnnotateRequest
  'agent-annotate-update': AgentAnnotateUpdateRequest

  // ---- 阅读窗画布 ----
  'canvas-render-request': { callId: string, paperId: string, fileName: string }
  'doc-close-ready': undefined
  'doc-close-request': { requestId: string }
  'doc-close-response': { requestId: string, saved: boolean }

  // ---- 设置与外观 ----
  'open-settings': { section?: string }
  /** 主窗口收到的论文列表定位请求。 */
  'paper-library-reveal': { paperId: string }
  'ui-motion-changed': { setting: UiMotionSetting }
  'annotation-card-layout-changed': { paperId: string, fileName: string }

  // ---- LaTeX 工作区 ----
  'latex-open-file': { fileName: string }
  'latex-close-request': { requestId: string }
  'latex-close-response': { requestId: string, action: 'save' | 'discard' | 'cancel' }

  // ---- 提取模型下载 ----
  'extract-model-download': ExtractModelDownloadEvent
}

/**
 * @description agent 批注执行请求载荷（主进程 → 阅读窗；阅读窗落库后经 agent_annotate_resolve 应答）。
 */
export interface AgentAnnotateRequest {
  callId: string
  sessionId: string
  paperId: string
  fileName: string
  /** 句子锚点 id（单句 p3s2 或同页区间 p3s2-p3s4）；agent 从 get_page_text 返回文本中选取。 */
  anchorId: string
  /** 该句中要高亮的关键词/短语原文（必须出现在该句文本里）。 */
  keyword: string
  comment: string
  color?: string
  kind?: string
}

/**
 * @description agent 批注笔记更新请求载荷（主进程 → 阅读窗）。
 */
export interface AgentAnnotateUpdateRequest {
  callId: string
  sessionId: string
  paperId: string
  fileName: string
  annotationId: string
  comment: string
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
 * @description agent 流式更新事件载荷（kind 判别：chunk/system/thought/tool/mode/config/usage/done/error）。
 */
export interface AgentUpdatePayload {
  /** 会话绑定的论文文档或全局聊天键。 */
  docKey: string
  sessionId: string
  kind: 'chunk' | 'thought' | 'tool' | 'status' | 'done' | 'error' | 'mode' | 'config' | 'system' | 'usage'
  text?: string
  title?: string
  status?: string
  toolCallId?: string
  /** 工具消息专用：规范化后的工具输出块（text/image）。 */
  output?: AgentToolOutput[]
  stopReason?: string
  message?: string
  modes?: AgentModeState | null
  configOptions?: unknown[]
  contextUsage?: AgentContextUsage
}

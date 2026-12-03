import type { PaperDetail, TranslateDetectResult } from '@shared/types'
import type { CanvasSource, ChatDataSources, FigureImageSource, FormulaSource } from '../domains/agent/types'
import type { AttachmentDeps } from '../domains/attachments'
import type { CanvasService } from '../domains/canvas/service'
import type { AttachmentFiles } from '../domains/extract/attachmentFiles'
import type { ExtractResult, PageLayoutResult } from '../domains/extract/service'
import type { Core, Emitter } from '../infra/core'
import type { DbHandle } from '../infra/db/client'
import type { EditorTabs } from '../infra/editorTabs'
import type { DownloadWorkflowDeps } from './workflows/downloadPdf'
import { performance } from 'node:perf_hooks'
import {
  normalizeOnnxGpuDeviceId,
  normalizeOnnxInferenceDevice,
} from '@shared/lib/inferenceDevice'
// 后端装配：打开 SQLite、构建各域服务实例并组装 Deps——IPC 命令层的统一依赖面。
import log from 'electron-log/main'
import { AgentService } from '../domains/agent'
import { openChatsConn } from '../domains/agent/repos/chatsDb'
import * as attachments from '../domains/attachments'
import * as attachmentsRepo from '../domains/attachments/repos'
import { createCanvasService } from '../domains/canvas/service'
import { DetectPool } from '../domains/extract/detectPool'
import * as figures from '../domains/extract/figures'
import { createPaperTextSource } from '../domains/extract/paperText'
import * as tasksRepo from '../domains/extract/repos/extractTasks'
import * as figuresRepo from '../domains/extract/repos/figures'
import * as formulasRepo from '../domains/extract/repos/formulas'
import { ExtractorService } from '../domains/extract/service'
import * as papersRepo from '../domains/papers/repos/papers'
import { LibrarySearchClient } from '../domains/search-local/client'
import { runSearch } from '../domains/search-net/run'
import * as settingsRepo from '../domains/settings/service'
import { readIntentionallyMissingAttachments, writeIntentionallyMissingAttachments } from '../domains/sync/engine/state'
import { recoverConflictResolutionOnStartup } from '../domains/sync/service'
import { TranslateService } from '../domains/translate/service'
import { ConnectorService, TranslatorServerService } from '../domains/zotero'
import { initCache } from '../infra/cache'
import { closeSqlite, openLocalConn, openServerConn } from '../infra/db/client'
import { extraIndexSql, localTables, serverSchemaTables } from '../infra/db/drizzle'
import { createSchema } from '../infra/db/schema'
import { resolveFolder } from '../infra/paths'
import { setAppProxy } from '../infra/proxy'
import * as readerTabs from '../tabs'
import { setLibraryDirtyHook } from './events'

export type Json = Record<string, unknown>

/**
 * @description 启动耗时摘要中的后端阶段名称。
 */
type StartupPhase
  = | 'sqliteSchema'
    | 'backendAssembly'
    | 'attachmentRepair'
    | 'chatReconciliation'
    | 'extractionRepair'

/**
 * @description 域命令处理签名：args 为渲染层传入的 JSON 参数包。
 */
export type Cmd = (d: Deps, a: Json) => unknown

export interface Deps {
  core: Core
  extractor: ExtractorService
  detectPool: DetectPool
  emit: Emitter
  /** 「活跃阅读」门控（阅读进度证据采纳判定）：由主进程以标签注册表实现 */
  isReadingActive: (paperId: string) => boolean
  /** 摘要检测任务回值桥（rowId → resolve；任务结算时由 runner 回调兑现） */
  abstractWaiters: Map<string, (v: PageLayoutResult) => void>
  /** 手动大纲检测任务回值桥（rowId → resolve）。 */
  outlineWaiters: Map<string, (v: TranslateDetectResult) => void>
  /** 翻译服务（编排器：检测回值桥在此域） */
  trans: TranslateService
  dialog: {
    showFontPicker: () => Promise<{ canceled: boolean, filePaths: string[] }>
    /** 目录选择对话框（agent 引擎目录手动指定用） */
    showPickDir: () => Promise<{ canceled: boolean, filePaths: string[] }>
    /** Zotero 数据目录选择。 */
    showPickZoteroDir: () => Promise<{ canceled: boolean, filePaths: string[] }>
  }
  /** ACP agent 服务（批注面板后端；tab 关闭钩子与退出结束进程由主进程接线） */
  agent: AgentService
  /** 画布服务（agent 画图工具后端与 canvas_render_resolve 应答回填） */
  canvas: CanvasService
  // 云文档编辑器标签操作。
  editorTabs: EditorTabs
  /** 本地转换器服务（网页入库元数据抓取；懒启动子进程） */
  translatorServer: TranslatorServerService
  /** Zotero Connector loopback 服务。 */
  connector: ConnectorService
  /** 图表任务编排依赖（extract 域命令与启动修复用） */
  figDeps: figures.FigureDeps
  /** 附件行读取端口（extract 域命令与图表任务共用）。 */
  files: AttachmentFiles
  /** PDF 下载编排依赖。 */
  download: DownloadWorkflowDeps
  /** 附件业务依赖（标签占用与跨域副作用实现在此装配）。 */
  attachmentDeps: AttachmentDeps
  /** 本地文库检索服务（检索 worker 的主进程 RPC 门面）。 */
  librarySearch: LibrarySearchClient
  /**
   * 本地文库置脏端口：索引内容写路径通知检索 worker 重扫描。
   * @param paperIds 受影响论文 id；缺省视为全库变更。
   */
  markLibraryDirty: (paperIds?: string[]) => void
}

/**
 * @description 交给主进程管理的后端实例。
 */
export interface Backend {
  deps: Deps
  // 主进程发布依赖后启动后台工作。
  start: () => void
  // 停止提取和检索，并关闭数据库连接。
  close: () => void
}

/**
 * @description 装配后端并恢复提取队列，失败时关闭本次打开的 SQLite 连接。
 * @param dataDir 存储根目录（userData/storage 或用户指定的自定义位置）。
 * @param emit 事件广播引用（app/events.ts broadcast）。
 * @param dialog 原生对话框封装。
 * @param isReadingActive 活跃阅读门控。
 * @param previousDir 存储迁移前的旧根（仅迁移后首次启动传入，用于改写任务表路径）。
 * @param onStartupTiming 启动阶段耗时回调。
 * @returns 已装配的依赖及启动、关闭入口。
 */
export function initBackend(
  dataDir: string,
  emit: Emitter,
  dialog: Deps['dialog'],
  isReadingActive: Deps['isReadingActive'],
  previousDir: string | undefined,
  onStartupTiming: (phase: StartupPhase, durationMs: number) => void,
): Backend {
  const handles: DbHandle[] = []
  const closeDatabases = (): void => {
    for (const { raw } of handles.reverse())
      closeSqlite(raw)
    handles.length = 0
  }
  try {
    const prepared = prepareBackend(dataDir, emit, dialog, isReadingActive, previousDir, onStartupTiming, handles)
    const { extractor, detectPool, figDeps, librarySearch } = prepared.deps
    return {
      ...prepared,
      close: () => {
        setLibraryDirtyHook(null)
        figures.stopRepair(figDeps)
        for (const stop of [
          () => extractor.destroy(),
          () => detectPool.dispose(),
          () => librarySearch.dispose(),
        ]) {
          try {
            stop()
          }
          catch (error) {
            log.scope('backend').error('关闭后端服务失败', error)
          }
        }
        closeDatabases()
      },
    }
  }
  catch (error) {
    closeDatabases()
    throw error
  }
}

/**
 * @description 打开库、装配服务并修复持久化状态。
 * @returns 依赖和启动入口；调用启动入口前，各后台服务保持停用。
 * @remarks 打开的连接按顺序加入 handles，交由调用方关闭。
 */
function prepareBackend(
  dataDir: string,
  emit: Emitter,
  dialog: Deps['dialog'],
  isReadingActive: Deps['isReadingActive'],
  previousDir: string | undefined,
  onStartupTiming: (phase: StartupPhase, durationMs: number) => void,
  handles: DbHandle[],
): Omit<Backend, 'close'> {
  const measureStartupPhase = <T>(phase: StartupPhase, action: () => T): T => {
    const startedAt = performance.now()
    try {
      return action()
    }
    finally {
      onStartupTiming(phase, performance.now() - startedAt)
    }
  }
  const { handle, localHandle } = measureStartupPhase('sqliteSchema', () => {
    const server = openServerConn(dataDir)
    handles.push(server)
    createSchema(server, serverSchemaTables, extraIndexSql)
    const local = openLocalConn(dataDir)
    handles.push(local)
    createSchema(local, localTables)
    recoverConflictResolutionOnStartup({ dataDir, handle: server, localHandle: local })
    return { handle: server, localHandle: local }
  })
  const backendAssemblyStartedAt = performance.now()
  // 迁移后首次启动：队列里的绝对 PDF 路径指向前一位置，统一改写到新根（重启修复）
  if (previousDir && previousDir !== dataDir) {
    const rewritten = tasksRepo.rewritePdfPathPrefix(localHandle, previousDir, dataDir)
    if (rewritten) {
      log.scope('storage').info(`提取任务路径改写: ${rewritten} 行 ${previousDir} → ${dataDir}`)
    }
  }
  const core: Core = { dataDir, handle, localHandle }
  // extract 域的附件行读取端口由本层实现，域内不引用 papers/attachments 实现
  const attachmentFiles: AttachmentFiles = {
    getAttachment: attachmentId => attachmentsRepo.getAttachment(handle, attachmentId),
    getAttachmentByItem: (paperId, fileName) =>
      attachmentsRepo.getAttachmentByItem(handle, paperId, fileName),
    listAttachments: paperId =>
      (attachmentsRepo.listAttachments(handle, paperId) as Array<Record<string, unknown>>).map(row => ({
        id: String(row.id),
        ext: String(row.ext),
        fileName: String(row.fileName),
        isMain: row.isMain === true,
      })),
    allAttachments: () => attachmentsRepo.allAttachments(handle),
    defaultPdfAttachment: (paperId) => {
      const row = attachmentsRepo.defaultPdfAttachment(handle, paperId)
      return row
        ? {
            id: String(row.id),
            ext: String(row.ext),
            fileName: String(row.fileName),
            isMain: row.isMain === true,
          }
        : null
    },
    insertAttachment: (paperId, ext, fileName, opts) => {
      attachmentsRepo.insertAttachment(handle, paperId, ext, fileName, opts)
    },
  }
  // 摘要检测的 Promise 桥：路由插行后登记，worker 结算时兑现
  const abstractWaiters = new Map<string, (v: PageLayoutResult) => void>()
  const outlineWaiters = new Map<string, (v: TranslateDetectResult) => void>()
  const extractionWaiters = new Map<string, Array<(result: ExtractResult) => void>>()
  // 版面检测池先建（runner 页框供给依赖；并发按设置初值在下方应用）
  const detectPool = new DetectPool({ localHandle })
  // 翻译服务先行构造（检测回值桥进 runner；extractor 引用在创建后回填）
  const trans = new TranslateService({
    core,
    emit,
    getSettings: () => settingsRepo.getSettings(core),
  })
  // 本地文库检索（检索 worker 门面）：置脏端口与事件置脏钩子共走同一实例
  const librarySearch = new LibrarySearchClient(
    dataDir,
    emit,
    id => papersRepo.getPaper(handle, id) as PaperDetail | null,
  )

  const runner = figures.createRunner(
    {
      core,
      detectPool,
      emit,
      taskWaiters: extractionWaiters,
      markLibraryDirty: paperIds => librarySearch.markDirty(paperIds),
    },
    (rowId, result) => {
      const resolve = abstractWaiters.get(rowId)
      if (resolve) {
        abstractWaiters.delete(rowId)
        resolve(result)
      }
    },
    (rowId, result: TranslateDetectResult) => {
      trans.resolveDetect(rowId, result)
      const resolve = outlineWaiters.get(rowId)
      if (resolve) {
        outlineWaiters.delete(rowId)
        resolve(result)
      }
    },
  )
  // 抢占统计经广播事件推给渲染层（设置页实时展示）
  const resolveCancelledWaiters = (rowId: string): void => {
    const abstract = abstractWaiters.get(rowId)
    if (abstract) {
      abstractWaiters.delete(rowId)
      abstract({ abstract: null, error: '任务已取消' })
    }
    trans.resolveDetect(rowId, { pages: null, cancelled: true, error: '任务已取消' })
    const outline = outlineWaiters.get(rowId)
    if (outline) {
      outlineWaiters.delete(rowId)
      outline({ pages: null, error: '任务已取消' })
    }
    const waiters = extractionWaiters.get(rowId)
    if (waiters) {
      extractionWaiters.delete(rowId)
      for (const resolve of waiters) resolve({ type: 'cancelled' })
    }
  }
  const extractor = new ExtractorService(
    core,
    runner,
    s => emit('extract-stats', s),
    resolveCancelledWaiters,
  )
  // 并行进程数按设置初值装配
  const settings = settingsRepo.getSettings(core)
  const inferenceDevice = normalizeOnnxInferenceDevice(settings.onnxInferenceDevice)
  const gpuDeviceId = normalizeOnnxGpuDeviceId(settings.onnxGpuDeviceId)
  extractor.setInferenceDevice(inferenceDevice, gpuDeviceId)
  detectPool.setInferenceDevice(inferenceDevice, gpuDeviceId)
  const concurrency = Number(settings.extractConcurrency)
  extractor.setConcurrency(Number.isFinite(concurrency)
    ? concurrency
    : 1)
  // 版面检测池并发初值（设置页 1–4，默认 2）
  const detectConcurrency = Number(settings.detectConcurrency)
  detectPool.setConcurrency(Number.isFinite(detectConcurrency)
    ? detectConcurrency
    : 2)
  const figDeps: figures.FigureDeps = {
    core,
    extractor,
    detectPool,
    emit,
    taskWaiters: extractionWaiters,
    files: attachmentFiles,
    markLibraryDirty: paperIds => librarySearch.markDirty(paperIds),
  }
  // 附件业务的端口实现（标签占用、提取副作用、提取任务路径改写）
  const attachmentDeps: AttachmentDeps = {
    core,
    emit,
    usage: {
      isDocTabOpen: (paperId, fileName, ignoredLatexWorkspaceRoot) =>
        readerTabs.isDocTabOpen(paperId, fileName, ignoredLatexWorkspaceRoot),
    },
    hooks: {
      cancelForFile: (paperId, fileName) => figures.cancelForFile(figDeps, paperId, fileName),
      onAttachmentsChanged: paperId => figures.onAttachmentsChanged(figDeps, paperId),
      removeSourceDir: (coreArg, paperId, attachmentId) =>
        figures.removeSourceDir(coreArg, paperId, attachmentId),
      rewritePdfPath: (localHandleArg, from, to) => tasksRepo.rewritePdfPath(localHandleArg, from, to),
      rewritePdfPathPrefix: (localHandleArg, from, to) =>
        tasksRepo.rewritePdfPathPrefix(localHandleArg, from, to),
    },
    extractor,
    trans,
  }
  // PDF 下载编排：端口由附件域与论文行实现，成功后补齐提取任务
  const download: DownloadWorkflowDeps = {
    emit,
    papers: {
      getPaper: (id) => {
        const row = papersRepo.getPaper(handle, id)
        return row
          ? {
              title: typeof row.title === 'string'
                ? row.title
                : null,
              url: typeof row.url === 'string'
                ? row.url
                : null,
            }
          : null
      },
    },
    attachments: {
      folderFor: itemId => resolveFolder(core, itemId),
      replacePdf: (itemId, fileName) => attachments.replacePdf(core, itemId, fileName),
    },
    extract: {
      onAttachmentsChanged: paperId => figures.onAttachmentsChanged(figDeps, paperId),
    },
  }
  // 回填 extractor 引用（编排期才使用，构造顺序无碍）
  trans.attachExtractor(extractor)
  // agent 读图工具的图片源能力（extract 域实现；agent 域不 import extract 域）
  const imageSource: FigureImageSource = {
    listFigures: paperId =>
      figuresRepo.listFigures(handle, paperId).map(r => ({
        attachmentId: String(r.attachmentId),
        kind: String(r.kind),
        num: Number(r.num),
        page: Number(r.page),
        caption: r.caption == null
          ? null
          : String(r.caption),
        file: String(r.file),
        pdfName: String(r.pdfName),
      })),
    resolvePath: (paperId, attachmentId, kind, file) => figures.resolveFigureFilePath(core, attachmentFiles, paperId, attachmentId, kind, file, false),
    extractionActive: paperId => tasksRepo.activeFigures(localHandle, paperId).length > 0,
    extractionEverRun: paperId => tasksRepo.hasFiguresTaskForPaper(localHandle, paperId),
    triggerExtraction: paperId => figures.startExtraction(figDeps, paperId),
  }
  const formulaSource: FormulaSource = {
    listFormulas: paperId =>
      formulasRepo.listFormulas(handle, paperId, localHandle).map(row => ({
        page: Number(row.page),
        num: Number(row.num),
        latex: String(row.latex),
        pdfName: String(row.pdfName),
      })),
  }
  // agent 画图工具的画布能力（canvas 域实现；开标签经 readerTabs 门面）
  const canvasService = createCanvasService({
    core,
    emit,
    openTab: readerTabs.openTab,
    isTabOpen: readerTabs.isDocTabOpen,
  })
  // 注入面适配:agent 侧 ops 为宽松 JSON 形状(边界校验在 canvas 实现内),装配层窄化对齐注入签名
  const canvasSource: CanvasSource = {
    ...canvasService,
    apply: (paperId, name, ops) =>
      canvasService.apply(paperId, name, ops as Parameters<typeof canvasService.apply>[2]),
  }
  // 全局聊天工具的数据能力面（extract 域 PDF 正文提取与 search-net 域单源检索）
  const chatData: ChatDataSources = {
    paperText: createPaperTextSource(core, attachmentFiles),
    search: {
      run: a =>
        runSearch(core, {
          query: a.query,
          source: a.source,
          cursor: a.cursor,
          limit: a.limit,
          filters: (a.filters ?? null),
        }),
    },
  }
  let chatReconciliationMs = 0
  const chatsHandle = openChatsConn(dataDir)
  handles.push(chatsHandle)
  const deps: Deps = {
    core,
    extractor,
    detectPool,
    emit,
    isReadingActive,
    abstractWaiters,
    outlineWaiters,
    trans,
    dialog,
    agent: new AgentService(
      emit,
      core,
      chatsHandle,
      dataDir,
      () => settingsRepo.getSettings(core),
      imageSource,
      formulaSource,
      canvasSource,
      chatData,
      (durationMs) => {
        chatReconciliationMs = durationMs
        onStartupTiming('chatReconciliation', durationMs)
      },
    ),
    canvas: canvasService,
    editorTabs: {
      open: readerTabs.openExternalTab,
      closeGroup: readerTabs.closeExternalTabGroup,
    },
    translatorServer: new TranslatorServerService(),
    connector: new ConnectorService(core, emit, paperId => figures.onAttachmentsChanged(figDeps, paperId)),
    figDeps,
    files: attachmentFiles,
    download,
    attachmentDeps,
    librarySearch,
    markLibraryDirty: paperIds => librarySearch.markDirty(paperIds),
  }
  onStartupTiming(
    'backendAssembly',
    Math.max(0, performance.now() - backendAssemblyStartedAt - chatReconciliationMs),
  )
  measureStartupPhase('attachmentRepair', () => {
    try {
      const missing = readIntentionallyMissingAttachments(core)
      const stillMissing = attachments.repairAttachments(core, missing)
      if (stillMissing.size !== missing.size)
        writeIntentionallyMissingAttachments(core, stillMissing)
    }
    catch (e) {
      log
        .scope('attachments')
        .error(`启动修复失败（跳过，残留待下次启动）: ${String((e as Error)?.message ?? e)}`)
    }
  })
  const queueRecoveryStartedAt = performance.now()
  extractor.recoverQueue()
  const queueRecoveryMs = performance.now() - queueRecoveryStartedAt
  return {
    deps,
    start: () => {
      initCache(dataDir)
      setLibraryDirtyHook(deps.markLibraryDirty)
      void setAppProxy(String(settings.proxy ?? '')).catch((error) => {
        log.scope('proxy').error('应用级代理设置失败', error)
      })
      const startedAt = performance.now()
      try {
        figures.repair(figDeps)
      }
      catch (error) {
        log.scope('extract').error('提取启动修复失败', error)
      }
      try {
        extractor.start()
      }
      catch (error) {
        log.scope('extract').error('首次派发提取任务失败', error)
      }
      onStartupTiming('extractionRepair', queueRecoveryMs + performance.now() - startedAt)
    },
  }
}

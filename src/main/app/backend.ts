/**
 * @description 后端装配：打开 SQLite、构建各域服务实例并组装 Deps——IPC 命令层的统一依赖面。
 */

import { performance } from 'node:perf_hooks'
import { setFileChangeHook } from '@main/app/events'
import { AgentService, type CanvasSource, type ChatDataSources, type FigureImageSource, type FormulaSource, openChatsConn } from '@main/domains/agent'
import { assertAttachmentTarget, type AttachmentDeps, captureAttachmentTarget, commitAttachmentDraft, defaultPdfAttachment, getAttachment, getAttachmentByItem, listAttachmentRows, pdfRepairBatch, preparePdfDownload, repairAttachments, scheduleCoverCleanup, setAttachmentCleanup, stopCoverCleanup } from '@main/domains/attachments'
import { type CanvasService, createCanvasService } from '@main/domains/canvas'
import { type DownloadWorkflowDeps } from '@main/domains/download'
import { activeFigures, type AttachmentFiles, cancelForFile, createPaperTextSource, createRunner, DetectPool, ExtractorService, type ExtractResult, type FigureDeps, hasFiguresTaskForPaper, listFigures, listFormulas, onAttachmentsChanged, type PageLayoutResult, removeSourceDir, repair, resolveFigureFilePath, rewritePdfPath, rewritePdfPathPrefix, startExtraction, stopRepair } from '@main/domains/extract'
import { purgeOverleafDataForPaper } from '@main/domains/latex'
import { EasyScholarService, getPaper } from '@main/domains/papers'
import { LibrarySearchClient } from '@main/domains/search/local'
import { runSearch } from '@main/domains/search/net'
import { getSettings } from '@main/domains/settings'
import { migrationLocked } from '@main/domains/storage'
import { isSyncRunning, readIntentionallyMissingAttachments, recoverConflictResolutionOnStartup, writeIntentionallyMissingAttachments } from '@main/domains/sync'
import { TranslateService } from '@main/domains/translate'
import { ConnectorService, TranslatorServerService } from '@main/domains/zotero'
import { initCache } from '@main/infra/cache'
import { type Core, type Emitter } from '@main/infra/core'
import { closeSqlite, type DbHandle, openLocalConn, openServerConn } from '@main/infra/db/client'
import { extraSchemaSql, localTables, serverSchemaTables } from '@main/infra/db/drizzle'
import { ensureSchema, LOCAL_SCHEMA_VERSION, localMigrations, SERVER_SCHEMA_VERSION, serverMigrations } from '@main/infra/db/migrations'
import { type EditorTabs } from '@main/infra/editorTabs'
import { resolveFolder } from '@main/infra/paths'
import { setAppProxy } from '@main/infra/proxy'
import { closeExternalTabGroup, isDocTabOpen, openExternalTab, openTab } from '@main/tabs'
import {
  normalizeOnnxGpuDeviceId,
  normalizeOnnxInferenceDevice,
} from '@shared/lib/inferenceDevice'
import { clampRange, DETECT_CONCURRENCY, EXTRACT_CONCURRENCY } from '@shared/lib/settingsMeta'
import { type PaperDetail, type TranslateDetectResult } from '@shared/types'
import log from 'electron-log/main'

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
  // 期刊等级查询与后台刷新。
  easyScholar: EasyScholarService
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
  // Overleaf 本机记录清理端口。
  latex: {
    purgeOverleafDataForPaper: (paperId: string) => void
  }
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
  figDeps: FigureDeps
  /** 附件行读取端口（extract 域命令与图表任务共用）。 */
  files: AttachmentFiles
  /** PDF 下载编排依赖。 */
  download: DownloadWorkflowDeps
  /** 附件业务依赖（标签占用与跨域副作用实现在此装配）。 */
  attachmentDeps: AttachmentDeps
  /** 本地文库检索服务（检索 worker 的主进程 RPC 门面）。 */
  librarySearch: LibrarySearchClient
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
export async function initBackend(
  dataDir: string,
  emit: Emitter,
  dialog: Deps['dialog'],
  isReadingActive: Deps['isReadingActive'],
  previousDir: string | undefined,
  onStartupTiming: (phase: StartupPhase, durationMs: number) => void,
): Promise<Backend> {
  const handles: DbHandle[] = []
  const closeDatabases = (): void => {
    for (const { raw } of handles.reverse())
      closeSqlite(raw)
    handles.length = 0
  }
  try {
    const prepared = await prepareBackend(dataDir, emit, dialog, isReadingActive, previousDir, onStartupTiming, handles)
    const { easyScholar, extractor, detectPool, figDeps, librarySearch } = prepared.deps
    return {
      ...prepared,
      close: () => {
        setFileChangeHook(null)
        stopCoverCleanup()
        stopRepair(figDeps)
        for (const stop of [
          () => easyScholar.close(),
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
async function prepareBackend(
  dataDir: string,
  emit: Emitter,
  dialog: Deps['dialog'],
  isReadingActive: Deps['isReadingActive'],
  previousDir: string | undefined,
  onStartupTiming: (phase: StartupPhase, durationMs: number) => void,
  handles: DbHandle[],
): Promise<Omit<Backend, 'close'>> {
  const measureStartupPhase = <T>(phase: StartupPhase, action: () => T): T => {
    const startedAt = performance.now()
    try {
      return action()
    }
    finally {
      onStartupTiming(phase, performance.now() - startedAt)
    }
  }
  const { handle, localHandle, librarySearch } = measureStartupPhase('sqliteSchema', () => {
    const server = openServerConn(dataDir)
    handles.push(server)
    ensureSchema(server, serverSchemaTables, serverMigrations, SERVER_SCHEMA_VERSION, extraSchemaSql)
    const local = openLocalConn(dataDir)
    handles.push(local)
    ensureSchema(local, localTables, localMigrations, LOCAL_SCHEMA_VERSION)
    const librarySearch = new LibrarySearchClient(
      dataDir,
      server.raw,
      emit,
      id => getPaper(server, id) as PaperDetail | null,
    )
    recoverConflictResolutionOnStartup({ dataDir, handle: server, localHandle: local })
    return { handle: server, localHandle: local, librarySearch }
  })
  const backendAssemblyStartedAt = performance.now()
  // 迁移后首次启动：队列里的绝对 PDF 路径指向前一位置，统一改写到新根（重启修复）
  if (previousDir && previousDir !== dataDir) {
    const rewritten = rewritePdfPathPrefix(localHandle, previousDir, dataDir)
    if (rewritten) {
      log.scope('storage').info(`提取任务路径改写: ${rewritten} 行 ${previousDir} → ${dataDir}`)
    }
  }
  const core: Core = { dataDir, handle, localHandle }
  // extract 域的附件行读取端口由本层实现，域内不引用 papers/attachments 实现
  const attachmentFiles: AttachmentFiles = {
    getAttachment: attachmentId => getAttachment(handle, attachmentId),
    getAttachmentByItem: (paperId, fileName) =>
      getAttachmentByItem(handle, paperId, fileName),
    listAttachments: paperId =>
      (listAttachmentRows(handle, paperId) as Array<Record<string, unknown>>).map(row => ({
        id: String(row.id),
        ext: String(row.ext),
        fileName: String(row.fileName),
        isMain: row.isMain === true,
      })),
    pdfRepairBatch: (after, limit) => pdfRepairBatch(handle, after, limit),
    defaultPdfAttachment: (paperId) => {
      const row = defaultPdfAttachment(handle, paperId)
      return row
        ? {
            id: String(row.id),
            ext: String(row.ext),
            fileName: String(row.fileName),
            isMain: row.isMain === true,
          }
        : null
    },
    prepareAttachment: (paperId, fileName) => {
      const target = captureAttachmentTarget(core, paperId, fileName)
      return {
        attachmentId: target.attachmentId,
        version: target.version,
        validate: () => assertAttachmentTarget(core, target),
        commit: draft => commitAttachmentDraft(core, target, draft, target.attachmentId
          ? 'update'
          : 'create', { isMain: false }),
      }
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
    getSettings: () => getSettings(core),
  })

  const runner = createRunner(
    {
      core,
      detectPool,
      emit,
      taskWaiters: extractionWaiters,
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
    attachmentFiles,
    runner,
    s => emit('extract-stats', s),
    resolveCancelledWaiters,
  )
  // 并行进程数按设置初值装配
  const settings = getSettings(core)
  const inferenceDevice = normalizeOnnxInferenceDevice(settings.onnxInferenceDevice)
  const gpuDeviceId = normalizeOnnxGpuDeviceId(settings.onnxGpuDeviceId)
  extractor.setInferenceDevice(inferenceDevice, gpuDeviceId)
  detectPool.setInferenceDevice(inferenceDevice, gpuDeviceId)
  extractor.setConcurrency(clampRange(settings.extractConcurrency, EXTRACT_CONCURRENCY))
  detectPool.setConcurrency(clampRange(settings.detectConcurrency, DETECT_CONCURRENCY))
  const figDeps: FigureDeps = {
    core,
    extractor,
    detectPool,
    emit,
    taskWaiters: extractionWaiters,
    files: attachmentFiles,
  }
  setAttachmentCleanup(core, (paperId, attachmentId) => {
    extractor.cancelForAttachment(paperId, attachmentId)
    trans.cancel(attachmentId)
    extractor.purgeAttachmentData(attachmentId)
    removeSourceDir(core, paperId, attachmentId)
  })
  // 附件业务的端口实现（标签占用、提取副作用、提取任务路径改写）
  const attachmentDeps: AttachmentDeps = {
    core,
    emit,
    usage: {
      isDocTabOpen: (paperId, fileName, ignoredLatexWorkspaceRoot) =>
        isDocTabOpen(paperId, fileName, ignoredLatexWorkspaceRoot),
    },
    hooks: {
      cancelForFile: (paperId, fileName) => cancelForFile(figDeps, paperId, fileName),
      onAttachmentsChanged: paperId => onAttachmentsChanged(figDeps, paperId),
      rewritePdfPath: (localHandleArg, from, to) => rewritePdfPath(localHandleArg, from, to),
      rewritePdfPathPrefix: (localHandleArg, from, to) =>
        rewritePdfPathPrefix(localHandleArg, from, to),
    },
    trans,
  }
  // PDF 下载编排：端口由附件域与论文行实现，成功后补齐提取任务
  const download: DownloadWorkflowDeps = {
    emit,
    papers: {
      getPaper: (id) => {
        const row = getPaper(handle, id)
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
      preparePdfDownload: (itemId, fileName) => preparePdfDownload(core, itemId, fileName),
    },
    extract: {
      onAttachmentsChanged: paperId => onAttachmentsChanged(figDeps, paperId),
    },
  }
  // 回填 extractor 引用（编排期才使用，构造顺序无碍）
  trans.attachExtractor(extractor)
  // agent 读图工具的图片源能力（extract 域实现；agent 域不 import extract 域）
  const imageSource: FigureImageSource = {
    listFigures: paperId =>
      listFigures(handle, paperId).map(r => ({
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
    resolvePath: (paperId, attachmentId, kind, file) => resolveFigureFilePath(core, attachmentFiles, paperId, attachmentId, kind, file, false),
    extractionActive: paperId => activeFigures(localHandle, paperId).length > 0,
    extractionEverRun: paperId => hasFiguresTaskForPaper(localHandle, paperId),
    triggerExtraction: paperId => startExtraction(figDeps, paperId),
  }
  const formulaSource: FormulaSource = {
    listFormulas: paperId =>
      listFormulas(handle, paperId, localHandle).map(row => ({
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
    openTab,
    isTabOpen: isDocTabOpen,
  })
  // 注入面适配:agent 侧 ops 为宽松 JSON 形状(边界校验在 canvas 实现内),装配层窄化对齐注入签名
  const canvasSource: CanvasSource = {
    ...canvasService,
    apply: (paperId, name, ops) =>
      canvasService.apply(paperId, name, ops as Parameters<typeof canvasService.apply>[2]),
  }
  // 全局聊天工具的数据能力面（extract 域 PDF 正文提取与 search 域 net 子域单源检索）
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
    latex: {
      purgeOverleafDataForPaper: paperId => purgeOverleafDataForPaper(localHandle, paperId),
    },
    dialog,
    agent: new AgentService(
      emit,
      core,
      chatsHandle,
      dataDir,
      () => getSettings(core),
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
      open: openExternalTab,
      closeGroup: closeExternalTabGroup,
    },
    translatorServer: new TranslatorServerService(),
    connector: new ConnectorService(core, emit, paperId => onAttachmentsChanged(figDeps, paperId)),
    easyScholar: new EasyScholarService(core, emit, () => !migrationLocked() && !isSyncRunning(), () => getSettings(core)),
    figDeps,
    files: attachmentFiles,
    download,
    attachmentDeps,
    librarySearch,
  }
  onStartupTiming(
    'backendAssembly',
    Math.max(0, performance.now() - backendAssemblyStartedAt - chatReconciliationMs),
  )
  const repairStarted = performance.now()
  try {
    const missing = readIntentionallyMissingAttachments(core)
    const stillMissing = await repairAttachments(core, missing)
    if (stillMissing.size !== missing.size)
      writeIntentionallyMissingAttachments(core, stillMissing)
  }
  catch (error) {
    log.scope('attachments').error('启动修复失败，残留待下次启动', error)
  }
  onStartupTiming('attachmentRepair', performance.now() - repairStarted)
  const queueRecoveryStartedAt = performance.now()
  extractor.recoverQueue()
  const queueRecoveryMs = performance.now() - queueRecoveryStartedAt
  return {
    deps,
    start: () => {
      initCache(dataDir)
      scheduleCoverCleanup(core)
      setFileChangeHook((id, names) => deps.librarySearch.filesChanged(id, names))
      void setAppProxy(String(settings.proxy ?? '')).catch((error) => {
        log.scope('proxy').error('应用级代理设置失败', error)
      }).then(() => deps.easyScholar.start()).catch(error => log.scope('easy-scholar').warn('无法启动期刊刷新。', error))
      const startedAt = performance.now()
      try {
        repair(figDeps)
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

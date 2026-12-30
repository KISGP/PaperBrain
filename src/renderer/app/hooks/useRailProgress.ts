import { useModelDownloads } from '@renderer/features/extract/store/modelDownloads'
import { useLatexEngineDownload } from '@renderer/features/latex/store/engineDownload'
import { useFigureJobs } from '@renderer/features/papers/store/figureJobs'
import { useRssImportStore } from '@renderer/features/rss/store'
import { useLocalSearchStore } from '@renderer/features/search/local/store'
import { stageLabel, useTranslations } from '@renderer/features/translate/store'
import { fmtBytes } from '@renderer/lib/format'
import { queryClient } from '@renderer/lib/queryClient'
import { DOWNLOAD_KIND_NOUNS, type DownloadTask, type DownloadTaskKind, useDownloads } from '@renderer/store/downloads'
import { startPdfDownload } from '@renderer/store/pdfDownload'
import { useProjectProgress } from '@renderer/store/projectProgress'
import { useUiStore } from '@renderer/store/store'
import { EXTRACT_MODEL_LABELS, type ExtractModelId } from '@shared/extractModels'
import { type SyncProgress } from '@shared/sync'
import { useEffect, useMemo } from 'react'

/**
 * @description 侧栏和浮层共用的任务快照。操作绑定到具体任务实例，行标识只用于渲染与隐藏失败项。
 */
export interface RailTask {
  id: string
  kind: DownloadTaskKind | 'translate' | 'title-batch' | 'latex-engine' | 'extract-model' | 'library-index' | 'figure' | 'rss' | 'sync' | 'zotero-import'
  name: string
  detail: string
  hint?: string
  paperId?: string
  // 只有当前阶段提供了明确总量才显示百分比。
  ratio: number | null
  state?: 'failed' | 'partial' | 'completed' | 'queued' | 'cancelling'
  cancel?: () => void | Promise<unknown>
  retry?: () => Promise<void>
}

const SYNC_PHASE_LABELS: Record<SyncProgress['phase'], string> = {
  reading: '读取中',
  merging: '合并中',
  applying: '应用中',
  preparingFiles: '准备文件',
  transferringRecords: '同步记录',
  transferringFiles: '同步附件',
  publishing: '提交中',
}

function fraction(current: number, total: number | null): number | null {
  return total && total > 0
    ? Math.min(1, Math.max(0, current / total))
    : null
}

function bytes(received: number, total: number | null, speed = 0): string {
  const size = total && total > 0
    ? `${fmtBytes(received)} / ${fmtBytes(total)}`
    : `已接收 ${fmtBytes(received)}`
  return speed > 0
    ? `${fmtBytes(Math.round(speed))}/s · ${size}`
    : size
}

function fileTask(task: DownloadTask): RailTask {
  const { kind, paperId, name, batchId, retryTarget, status } = task
  const row: RailTask = {
    id: `download:${task.id}`,
    kind,
    paperId,
    name,
    ratio: null,
    detail: '',
  }
  if (status === 'error') {
    row.state = 'failed'
    row.detail = task.error || `${DOWNLOAD_KIND_NOUNS[kind]}失败`
    if (retryTarget) {
      row.retry = async () => {
        const result = await startPdfDownload(retryTarget)
        if (result.status === 'done') {
          await queryClient.invalidateQueries({
            queryKey: ['papers'],
          })
        }
      }
    }
    return row
  }
  if (status === 'cancelling')
    return { ...row, state: 'cancelling', detail: '正在取消…' }
  if (kind === 'pdf')
    row.cancel = () => useDownloads.getState().cancel(paperId)
  else if (kind === 'attachment-copy' && batchId)
    row.cancel = () => useDownloads.getState().cancelAttachmentCopy(batchId)
  if (status === 'queued')
    return { ...row, state: 'queued', detail: '等待复制' }
  row.ratio = fraction(task.received, task.total)
  row.detail = task.received || task.total
    ? bytes(task.received, task.total, task.speed)
    : kind === 'pdf'
      ? '正在连接…'
      : `正在${DOWNLOAD_KIND_NOUNS[kind]}…`
  return row
}

function useFileTasks() {
  const tasks = useDownloads(s => s.tasks)
  const completed = useDownloads(s => s.completed)
  const first = completed[0]?.finishedAt
  useEffect(() => {
    if (first === undefined)
      return
    // 与完成行的淡出时间一致。按完成时间回收，后续进度事件不会延长展示。
    const timer = window.setTimeout(() => useDownloads.getState().forgetCompleted(first), first + 1400 - performance.now())
    return () => window.clearTimeout(timer)
  }, [first])
  const active = useMemo(() => Object.values(tasks).map(fileTask), [tasks])
  const recent = useMemo(() => completed.map<RailTask>(task => ({
    id: `download:${task.id}`,
    kind: task.kind,
    paperId: task.paperId,
    name: task.name,
    state: 'completed',
    detail: `${DOWNLOAD_KIND_NOUNS[task.kind]}完成`,
    ratio: 1,
  })), [completed])
  return { active, recent }
}

const modelIds = Object.keys(EXTRACT_MODEL_LABELS) as ExtractModelId[]

function useInstallTasks() {
  const engine = useLatexEngineDownload(s => s.task)
  const models = useModelDownloads(s => s.tasks)
  return useMemo(() => {
    const rows: RailTask[] = []
    if (engine) {
      rows.push({
        id: 'latex-engine',
        kind: 'latex-engine',
        name: 'Tectonic 引擎',
        detail: bytes(engine.received, engine.total),
        ratio: fraction(engine.received, engine.total),
        cancel: useLatexEngineDownload.getState().cancel,
      })
    }
    for (const id of modelIds) {
      const task = models[id]
      if (task) {
        rows.push({
          id: `extract-model:${id}`,
          kind: 'extract-model',
          name: EXTRACT_MODEL_LABELS[id],
          detail: bytes(task.received, task.total),
          ratio: fraction(task.received, task.total),
          cancel: () => useModelDownloads.getState().cancel(id),
        })
      }
    }
    return rows
  }, [engine, models])
}

function useTranslationTasks() {
  const translations = useTranslations(s => s.tasks)
  const batch = useProjectProgress(s => s.titleBatch)
  return useMemo(() => {
    const rows: RailTask[] = []
    // 取消会保留此前的逐篇失败记录，供标题翻译菜单重试。
    if (batch && (batch.state === 'running' || (batch.state === 'done' && batch.failed > 0))) {
      const running = batch.state === 'running'
      const detail = [
        `${batch.processed} / ${batch.total} 篇`,
        batch.failed && `${batch.failed} 篇失败`,
        batch.skipped && `跳过 ${batch.skipped} 篇`,
      ].filter(Boolean).join(' · ')
      rows.push({
        id: 'title-batch',
        kind: 'title-batch',
        name: '标题翻译',
        detail,
        hint: batch.error,
        state: running
          ? undefined
          : batch.failed < batch.total
            ? 'partial'
            : 'failed',
        ratio: fraction(batch.processed, batch.total),
        cancel: running
          ? () => window.api.titleBatch('cancel')
          : undefined,
      })
    }
    for (const [attachmentId, task] of Object.entries(translations)) {
      rows.push({
        id: `translate:${attachmentId}:${task.runId}`,
        kind: 'translate',
        name: task.name,
        paperId: task.paperId,
        state: task.status === 'error'
          ? 'failed'
          : task.status === 'cancelling'
            ? 'cancelling'
            : undefined,
        detail: task.error || stageLabel(task),
        ratio: task.status === 'running' && task.stage === 'translate'
          ? fraction(task.current, task.total)
          : null,
        cancel: task.status === 'running'
          ? () => useTranslations.getState().cancel(attachmentId, task.runId)
          : undefined,
      })
    }
    return rows
  }, [translations, batch])
}

function useLibraryTasks() {
  const index = useLocalSearchStore(s => s.progress)
  const figures = useFigureJobs(s => s.byPaper)
  const feeds = useRssImportStore(s => s.jobs)
  const sync = useProjectProgress(s => s.syncProgress)
  const zotero = useProjectProgress(s => s.zoteroImport)
  return useMemo(() => {
    const rows: RailTask[] = []
    if (index.indexing || index.error) {
      const failed = !index.indexing && Boolean(index.error)
      const page = index.currentPage && `第 ${index.currentPage}${index.totalPages
        ? `/${index.totalPages}`
        : ''} 页`
      rows.push({
        id: 'library-index',
        kind: 'library-index',
        name: '本地文库索引',
        state: failed ? 'failed' : undefined,
        ratio: fraction(index.completed, index.total),
        detail: index.error || [
          index.total
            ? `${index.completed}/${index.total}`
            : '正在准备…',
          index.failed && `失败 ${index.failed}`,
          page,
        ].filter(Boolean).join(' · '),
        hint: index.currentFile,
        retry: failed
          ? useLocalSearchStore.getState().refreshIndex
          : undefined,
      })
    }
    for (const [paperId, task] of Object.entries(figures)) {
      rows.push({
        id: `figure:${paperId}`,
        kind: 'figure',
        paperId,
        name: `图表提取 · ${task.pdfName}`,
        state: task.failed ? 'failed' : undefined,
        ratio: fraction(task.page, task.totalPages),
        detail: task.failed
          ? '提取失败'
          : task.totalPages
            ? `${task.page}/${task.totalPages} 页 · ${task.figures} 张图表`
            : '等待处理',
      })
    }
    for (const [id, task] of Object.entries(feeds)) {
      if (task.done && !task.error)
        continue
      rows.push({
        id: `rss:${id}`,
        kind: 'rss',
        name: `RSS 刷新 · ${id}`,
        state: task.error ? 'failed' : undefined,
        detail: task.error || bytes(task.loaded, task.total),
        ratio: fraction(task.loaded, task.total),
      })
    }
    if (sync) {
      const phase = SYNC_PHASE_LABELS[sync.phase]
      rows.push({
        id: `sync:${sync.runId}`,
        kind: 'sync',
        name: '文库同步',
        detail: sync.total
          ? `${phase} · ${sync.completed}/${sync.total}`
          : phase,
        hint: [sync.currentItem, `↑ ${fmtBytes(sync.bytesUp)} · ↓ ${fmtBytes(sync.bytesDown)}`].filter(Boolean).join(' · '),
        ratio: fraction(sync.completed, sync.total),
      })
    }
    if (zotero) {
      rows.push({
        id: 'zotero-import',
        kind: 'zotero-import',
        name: 'Zotero 导入',
        detail: zotero.total
          ? `${zotero.completed}/${zotero.total} 篇`
          : '正在导入…',
        hint: zotero.title,
        ratio: fraction(zotero.completed, zotero.total),
      })
    }
    return rows
  }, [index, figures, feeds, sync, zotero])
}

/**
 * @description 分组订阅后台任务，汇总可见的在途进度、失败数及最近完成的传输。
 */
export function useRailProgress() {
  const { active, recent } = useFileTasks()
  const installs = useInstallTasks()
  const translations = useTranslationTasks()
  const library = useLibraryTasks()
  const dismissed = useUiStore(s => s.railProgressDismissed)
  const tasks = useMemo(() => [
    ...active,
    ...installs,
    ...translations,
    ...library,
  ], [
    active,
    installs,
    translations,
    library,
  ])
  useEffect(() => {
    if (dismissed.size)
      useUiStore.getState().pruneRailProgressDismissals(tasks.filter(t => t.state === 'failed' || t.state === 'partial').map(t => t.id))
  }, [dismissed, tasks])
  return useMemo(() => {
    const running: RailTask[] = []
    const issues: RailTask[] = []
    let failed = 0
    let sum = 0
    let known = 0
    for (const task of tasks) {
      if (task.state === 'failed' || task.state === 'partial') {
        if (!dismissed.has(task.id)) {
          issues.push(task)
          if (task.state === 'failed')
            failed++
        }
        continue
      }
      running.push(task)
      if (task.ratio !== null) {
        sum += task.ratio
        known++
      }
    }
    return {
      rows: [
        ...running,
        ...issues,
        ...recent,
      ],
      running: running.length,
      failed,
      partial: issues.length - failed,
      ratio: known
        ? sum / known
        : null,
    }
  }, [tasks, dismissed, recent])
}

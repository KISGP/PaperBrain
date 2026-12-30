import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Button } from '@renderer/components/ui/Button'
import { useModelDownloads } from '@renderer/features/extract/store/modelDownloads'
import { type LatexEngineDownloadTask, useLatexEngineDownload } from '@renderer/features/latex/store/engineDownload'
import { type FigureJob, useFigureJobs } from '@renderer/features/papers/store/figureJobs'
import { type RssImportJob, useRssImportStore } from '@renderer/features/rss/store'
import { useLocalSearchStore } from '@renderer/features/search/local/store'
import { stageLabel, type TranslateTask, useTranslations } from '@renderer/features/translate/store'
import { cn } from '@renderer/lib/cn'
import { fmtBytes } from '@renderer/lib/format'
import { type DownloadTask, useDownloads } from '@renderer/store/downloads'
import { useProjectProgress, type ZoteroImportProgress } from '@renderer/store/projectProgress'
import { useUiStore } from '@renderer/store/store'
import { type LibrarySearchProgress } from '@shared/search/local/types'
import { type SyncProgress } from '@shared/sync'
import { type TitleBatchStatus } from '@shared/types'
import {
  Activity,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Cloud,
  Download,
  Image as ImageIcon,
  Languages,
  Rss,
  Search,
  X,
} from 'lucide-react'
import { useEffect, useMemo } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 字节数 → 人话大小（任务行右端已收字节与悬停速度显示用）。
 */
const fmtSize = fmtBytes

/**
 * @description 翻译任务折算进度（0..1）：翻译阶段按块计数，无总量阶段按固定档位展示。
 */
function taskPct(t: TranslateTask): number {
  if (t.stage === 'translate' && t.total > 0)
    return Math.min(1, t.current / t.total)
  if (t.stage === 'fill')
    return 0.9
  if (t.stage === 'terms')
    return 0.2
  return 0.1
}

/**
 * @description 跳转到论文列表并选中该论文、展开其附件列表（任务行与浮层行共用）。
 * @param paperId 目标论文 id。
 * @param allowMultiple 是否保留其他已展开论文。
 */
function openPaper(paperId: string, allowMultiple: boolean): void {
  const ui = useUiStore.getState()
  ui.setView('list')
  ui.activatePaper(paperId, allowMultiple)
}

/**
 * @description 统一任务行渲染模型：两类任务归一后的纯数据。
 */
interface ProgressRow {
  kind:
    | 'download'
    | 'translate'
    | 'title-batch'
    | 'latex-engine'
    | 'extract-model'
    | 'library-index'
    | 'figure'
    | 'rss'
    | 'sync'
    | 'zotero-import'
  /** 全局 UI 状态使用的稳定行标识。 */
  dismissKey: string
  /** 任务取消键：PDF = paperId，翻译 = attachmentId，Tectonic = 固定任务键。 */
  cancelKey: string
  // 可取消的翻译实例。
  translateRunId?: string
  /** 行点击的跳转目标 */
  paperId: string | null
  name: string
  failed: boolean
  /** 悬停 title（含速度 / 阶段 / 错误详情） */
  title: string
  /** 行右端进度文案 */
  text: string
  /** 进度条填充 0..1（失败红满；下载总量未知按 30% 不定档） */
  pct: number
  /** 进度是否确定（下载总量未知 = false；聚合环只计确定进度的任务） */
  definite: boolean
}

/**
 * @description 合并后台任务为 Rail 统一行列表；失败任务默认保留，完成/取消的任务由各自 store 摘行。
 */
const SYNC_PHASE_LABELS: Record<SyncProgress['phase'], string> = {
  reading: '读取中',
  merging: '合并中',
  applying: '应用中',
  preparingFiles: '准备文件',
  transferringRecords: '同步记录',
  transferringFiles: '同步附件',
  publishing: '提交中',
}

function buildRows(
  downloads: Record<string, DownloadTask>,
  translations: Record<string, TranslateTask>,
  latexTask: LatexEngineDownloadTask | null,
  modelTasks: ReturnType<typeof useModelDownloads.getState>['tasks'],
  libraryProgress: LibrarySearchProgress,
  figureJobs: Record<string, FigureJob>,
  rssJobs: Record<string, RssImportJob>,
  syncProgress: SyncProgress | null,
  zoteroImport: ZoteroImportProgress | null,
  titleBatch: TitleBatchStatus | null,
): ProgressRow[] {
  const rows: ProgressRow[] = []
  if (libraryProgress.indexing || libraryProgress.error) {
    const failed = !libraryProgress.indexing && Boolean(libraryProgress.error)
    const percent = libraryProgress.total > 0
      ? Math.round((libraryProgress.completed / libraryProgress.total) * 100)
      : 0
    const current = [
      libraryProgress.currentFile,
      libraryProgress.currentPage
        ? `第 ${libraryProgress.currentPage}${libraryProgress.totalPages
          ? `/${libraryProgress.totalPages}`
          : ''} 页`
        : '',
    ]
      .filter(Boolean)
      .join(' · ')
    rows.push({
      kind: 'library-index',
      dismissKey: 'library-index',
      cancelKey: 'library-index',
      paperId: null,
      name: '本地文库索引',
      failed,
      title: [libraryProgress.error, current].filter(Boolean).join(' · ') || '更新本地文库全文索引',
      text: failed
        ? '更新失败'
        : `${libraryProgress.completed}/${libraryProgress.total} · ${percent}%${libraryProgress.failed
          ? ` · 失败 ${libraryProgress.failed}`
          : ''}`,
      pct: failed
        ? 1
        : libraryProgress.total > 0
          ? libraryProgress.completed / libraryProgress.total
          : 0.1,
      definite: !failed && libraryProgress.total > 0,
    })
  }
  for (const [paperId, t] of Object.entries(downloads)) {
    const failed = t.status === 'error'
    rows.push({
      kind: 'download',
      dismissKey: `download:${t.id}`,
      cancelKey: paperId,
      paperId,
      name: t.name,
      failed,
      title: failed
        ? `${t.name}（失败：${t.error ?? '未知错误'}）`
        : t.speed > 0
          ? `${t.name} · ${fmtSize(t.speed)}/s`
          : t.name,
      text: failed
        ? '失败'
        : t.total > 0
          ? `${Math.round((t.received / t.total) * 100)}%`
          : fmtSize(t.received),
      pct: failed
        ? 1
        : t.total > 0
          ? Math.min(1, t.received / t.total)
          : 0.3,
      definite: t.total > 0,
    })
  }
  if (latexTask) {
    rows.push({
      kind: 'latex-engine',
      dismissKey: 'latex-engine',
      cancelKey: 'latex:tectonic-engine',
      paperId: null,
      name: 'Tectonic 引擎',
      failed: false,
      title: 'Tectonic 引擎下载',
      text:
        latexTask.total > 0
          ? `${Math.round((latexTask.received / latexTask.total) * 100)}%`
          : fmtSize(latexTask.received),
      pct:
        latexTask.total > 0
          ? Math.min(1, latexTask.received / latexTask.total)
          : 0.3,
      definite: latexTask.total > 0,
    })
  }
  for (const [id, task] of Object.entries(modelTasks)) {
    if (!task)
      continue
    rows.push({
      kind: 'extract-model',
      dismissKey: `extract-model:${id}`,
      cancelKey: `extract-model:${id}`,
      paperId: null,
      name: id === 'layout'
        ? '版面检测模型'
        : '公式识别模型',
      failed: false,
      title: `${id === 'layout'
        ? '版面检测模型'
        : '公式识别模型'}下载`,
      text: task.total > 0
        ? `${Math.round(task.received / task.total * 100)}%`
        : fmtSize(task.received),
      pct: task.total > 0
        ? Math.min(1, task.received / task.total)
        : 0.3,
      definite: task.total > 0,
    })
  }
  for (const [paperId, task] of Object.entries(figureJobs)) {
    const failed = Boolean(task.failed)
    rows.push({
      kind: 'figure',
      dismissKey: `figure:${paperId}`,
      cancelKey: `figure:${paperId}`,
      paperId,
      name: `图表提取 · ${task.pdfName}`,
      failed,
      title: failed
        ? `${task.pdfName}（提取失败）`
        : `${task.pdfName} · ${task.figures} 张图表`,
      text: failed
        ? '失败'
        : task.totalPages > 0
          ? `${task.page}/${task.totalPages} 页 · ${task.figures} 张`
          : '等待处理',
      pct: failed
        ? 1
        : task.totalPages > 0
          ? Math.min(1, task.page / task.totalPages)
          : 0.1,
      definite: !failed && task.totalPages > 0,
    })
  }
  for (const [feedId, task] of Object.entries(rssJobs)) {
    const failed = Boolean(task.error)
    if (task.done && !failed)
      continue
    const definite = task.total !== null && task.total > 0
    const total = task.total ?? 0
    rows.push({
      kind: 'rss',
      dismissKey: `rss:${feedId}`,
      cancelKey: `rss:${feedId}`,
      paperId: null,
      name: `RSS 刷新 · ${feedId}`,
      failed,
      title: failed
        ? `RSS 刷新失败：${task.error}`
        : task.total === null
          ? `${fmtSize(task.loaded)} 已读取`
          : `${fmtSize(task.loaded)} / ${fmtSize(task.total)}`,
      text: failed
        ? '失败'
        : definite
          ? `${Math.round((task.loaded / total) * 100)}%`
          : fmtSize(task.loaded),
      pct: failed
        ? 1
        : definite
          ? Math.min(1, task.loaded / total)
          : 0.3,
      definite: !failed && definite,
    })
  }
  if (syncProgress) {
    const phase = SYNC_PHASE_LABELS[syncProgress.phase]
    const definite = syncProgress.total > 0
    rows.push({
      kind: 'sync',
      dismissKey: `sync:${syncProgress.runId}`,
      cancelKey: `sync:${syncProgress.runId}`,
      paperId: null,
      name: '文库同步',
      failed: false,
      title: [phase, syncProgress.currentItem, `↑ ${fmtSize(syncProgress.bytesUp)} · ↓ ${fmtSize(syncProgress.bytesDown)}`]
        .filter(Boolean)
        .join(' · '),
      text: definite
        ? `${phase} ${syncProgress.completed}/${syncProgress.total}`
        : phase,
      pct: definite
        ? Math.min(1, syncProgress.completed / syncProgress.total)
        : 0.3,
      definite,
    })
  }
  if (titleBatch && (titleBatch.state === 'running' || titleBatch.failed > 0)) {
    const { state, processed, total, failed, skipped, error } = titleBatch
    const complete = state !== 'running'
    const text = `${processed}/${total} 篇${failed
      ? ` · 失败 ${failed}`
      : ''}`
    rows.push({
      kind: 'title-batch',
      dismissKey: 'title-batch',
      cancelKey: 'title-batch',
      paperId: null,
      name: '标题翻译',
      failed: complete,
      title: [
        '标题翻译',
        text,
        skipped && `跳过 ${skipped} 篇`,
        error,
      ].filter(Boolean).join(' · '),
      text,
      pct: complete
        ? 1
        : processed / Math.max(1, total),
      definite: total > 0,
    })
  }
  if (zoteroImport) {
    const definite = zoteroImport.total > 0
    rows.push({
      kind: 'zotero-import',
      dismissKey: 'zotero-import',
      cancelKey: 'zotero-import',
      paperId: null,
      name: 'Zotero 导入',
      failed: false,
      title: zoteroImport.title || '正在导入 Zotero 文献',
      text: definite
        ? `${zoteroImport.completed}/${zoteroImport.total}`
        : '导入中',
      pct: definite
        ? Math.min(1, zoteroImport.completed / zoteroImport.total)
        : 0.1,
      definite,
    })
  }
  for (const [attachmentId, t] of Object.entries(translations)) {
    const failed = t.status === 'error'
    rows.push({
      kind: 'translate',
      dismissKey: `translate:${attachmentId}:${t.runId}`,
      cancelKey: attachmentId,
      translateRunId: t.status === 'running'
        ? t.runId
        : undefined,
      paperId: t.paperId,
      name: t.name,
      failed,
      title: failed
        ? `${t.name}（失败：${t.error ?? '未知错误'}）`
        : `${t.name} · ${stageLabel(t)}`,
      text: failed
        ? '失败'
        : stageLabel(t),
      pct: failed
        ? 1
        : taskPct(t),
      definite: true,
    })
  }
  return rows
}

/**
 * @description 读取项目进度区的全部跨页面任务并生成统一列表。
 */
function useProgressRows(): ProgressRow[] {
  const downloads = useDownloads(s => s.tasks)
  const translations = useTranslations(s => s.tasks)
  const latexTask = useLatexEngineDownload(s => s.task)
  const modelTasks = useModelDownloads(s => s.tasks)
  const libraryProgress = useLocalSearchStore(s => s.progress)
  const figureJobs = useFigureJobs(s => s.byPaper)
  const rssJobs = useRssImportStore(s => s.jobs)
  const syncProgress = useProjectProgress(s => s.syncProgress)
  const zoteroImport = useProjectProgress(s => s.zoteroImport)
  const titleBatch = useProjectProgress(s => s.titleBatch)
  const rows = useMemo(
    () => buildRows(
      downloads,
      translations,
      latexTask,
      modelTasks,
      libraryProgress,
      figureJobs,
      rssJobs,
      syncProgress,
      zoteroImport,
      titleBatch,
    ),
    [
      downloads,
      translations,
      latexTask,
      modelTasks,
      libraryProgress,
      figureJobs,
      rssJobs,
      syncProgress,
      zoteroImport,
      titleBatch,
    ],
  )
  const dismissed = useUiStore(s => s.railProgressDismissed)
  const pruneDismissals = useUiStore(s => s.pruneRailProgressDismissals)
  useEffect(() => {
    pruneDismissals(rows.filter(row => row.failed).map(row => row.dismissKey))
  }, [pruneDismissals, rows])
  return rows.filter(row => !row.failed || !dismissed.has(row.dismissKey))
}

/**
 * @description 跳转到本地文库检索页并选中本地标签。
 */
function openLocalSearch(): void {
  const ui = useUiStore.getState()
  ui.setView('search')
  ui.setSearchTab('local')
}

/**
 * @description 执行进度行对应的导航或索引重试操作。
 * @param row 当前任务行。
 * @param onOpen 论文行的打开回调。
 * @returns 可执行的行操作；纯状态行返回 null。
 */
function getRowAction(
  row: ProgressRow,
  onOpen: (paperId: string) => void,
): (() => void) | null {
  const paperId = row.paperId
  if (paperId)
    return () => onOpen(paperId)
  if (row.kind === 'library-index') {
    return row.failed
      ? () => void useLocalSearchStore.getState().refreshIndex()
      : openLocalSearch
  }
  if (row.kind === 'rss')
    return () => useUiStore.getState().setView('rss')
  return null
}

/**
 * @description 统一任务行：悬停显示取消或关闭操作，点击主体执行行操作。
 * @param inMenu 收起态浮层内嵌时为 true（渲染为 DropdownMenu.Item）。
 */
function TaskRow({
  row,
  onOpen,
  inMenu,
}: {
  row: ProgressRow
  onOpen: (paperId: string) => void
  inMenu?: boolean
}) {
  const cancelDownload = useDownloads(s => s.cancel)
  const cancelTranslate = useTranslations(s => s.cancel)
  const cancelLatexEngine = useLatexEngineDownload(s => s.cancel)
  const cancelModel = useModelDownloads(s => s.cancel)
  const dismissProgressRow = useUiStore(s => s.dismissRailProgressRow)
  const failed = row.failed
  const Icon = {
    'download': Download,
    'translate': Languages,
    'title-batch': Languages,
    'latex-engine': Download,
    'extract-model': Activity,
    'library-index': Search,
    'figure': ImageIcon,
    'rss': Rss,
    'sync': Cloud,
    'zotero-import': BookOpen,
  }[row.kind]
  const cancellable = row.kind === 'download'
    || row.kind === 'title-batch'
    || row.translateRunId !== undefined
    || row.kind === 'latex-engine'
    || row.kind === 'extract-model'
  const barCls = failed
    ? 'bg-danger'
    : row.kind !== 'translate' && !row.definite
      ? 'bg-accent/50'
      : 'bg-accent'
  const cancelLabel
    = row.kind === 'translate' || row.kind === 'title-batch'
      ? '取消翻译'
      : row.kind === 'latex-engine'
        ? '取消 Tectonic 下载'
        : row.kind === 'extract-model'
          ? `取消${row.name}下载`
          : '取消下载'
  const onCancel = (): void => {
    if (row.kind === 'download') {
      cancelDownload(row.cancelKey)
    }
    else if (row.kind === 'title-batch') {
      void window.api.titleBatch('cancel').catch(error => toast.error(String(error)))
    }
    else if (row.translateRunId) {
      void cancelTranslate(row.cancelKey, row.translateRunId)
    }
    else if (row.kind === 'latex-engine') {
      cancelLatexEngine()
    }
    else if (row.kind === 'extract-model') {
      cancelModel(row.cancelKey.slice('extract-model:'.length) as 'layout' | 'formula')
    }
  }
  const action = getRowAction(row, onOpen)
  const inner = (
    <>
      <div className="flex h-5.5 items-center gap-1.5">
        <Icon
          size={13}
          className={cn(
            failed ? 'shrink-0 text-danger-text' : 'shrink-0 text-muted',
          )}
        />
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-xs',
            failed ? 'text-danger-text' : 'text-text',
          )}
        >
          {row.name}
        </span>
        <span
          className={cn(
            'flex-none text-xs tabular-nums',
            failed ? 'text-danger-text' : 'text-faint',
            (failed || cancellable) && 'group-focus-within/progress-row:invisible group-hover/progress-row:invisible',
          )}
        >
          {row.text}
        </span>
      </div>
      <div className="mt-0.5 h-0.5 w-full overflow-hidden rounded-full bg-hairline">
        <div
          className={cn('h-full rounded-full', barCls)}
          style={{ width: `${Math.round(row.pct * 100)}%` }}
        />
      </div>
    </>
  )
  const cancelBtn = !failed && cancellable
    ? (
        <Button
          variant="ghost"
          type="button"
          aria-label={cancelLabel}
          title={cancelLabel}
          onClick={(e) => {
            e.stopPropagation()
            onCancel()
          }}
          className="pointer-events-none absolute top-1.5 right-2.5 flex size-5 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-faint opacity-0 outline-none group-focus-within/progress-row:pointer-events-auto group-focus-within/progress-row:opacity-100 group-hover/progress-row:pointer-events-auto group-hover/progress-row:opacity-100 hover:bg-hover hover:text-text"
        >
          <X size={12} />
        </Button>
      )
    : null
  const dismissLabel = `关闭失败任务：${row.name}`
  const dismissBtn = failed
    ? inMenu
      ? (
          <DropdownMenu.Item
            aria-label={dismissLabel}
            title={dismissLabel}
            onSelect={(event) => {
              event.preventDefault()
              dismissProgressRow(row.dismissKey)
            }}
            className="pointer-events-none ml-0.5 flex size-5 flex-none cursor-pointer items-center justify-center rounded text-faint opacity-0 outline-none group-focus-within/progress-row:pointer-events-auto group-focus-within/progress-row:opacity-100 group-hover/progress-row:pointer-events-auto group-hover/progress-row:opacity-100 hover:bg-hover hover:text-text focus-visible:pointer-events-auto focus-visible:opacity-100 data-highlighted:pointer-events-auto data-highlighted:bg-hover data-highlighted:opacity-100"
          >
            <X size={12} />
          </DropdownMenu.Item>
        )
      : (
          <Button
            variant="ghost"
            type="button"
            aria-label={dismissLabel}
            title={dismissLabel}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              dismissProgressRow(row.dismissKey)
            }}
            className="pointer-events-none absolute top-1.5 right-2.5 flex size-5 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-faint opacity-0 outline-none group-focus-within/progress-row:pointer-events-auto group-focus-within/progress-row:opacity-100 group-hover/progress-row:pointer-events-auto group-hover/progress-row:opacity-100 hover:bg-hover hover:text-text"
          >
            <X size={12} />
          </Button>
        )
    : null
  if (inMenu) {
    return (
      <div className="group/progress-row flex items-center rounded">
        <DropdownMenu.Item
          className={cn('group/row relative min-w-0 flex-1 rounded px-1.5 py-1 outline-none data-highlighted:bg-hover', action && 'cursor-pointer')}
          onSelect={action
            ? () => action()
            : undefined}
        >
          {inner}
          {cancelBtn}
        </DropdownMenu.Item>
        {dismissBtn}
      </div>
    )
  }
  return (
    <div className="group/progress-row relative">
      {action
        ? (
            <Button
              variant="ghost"
              type="button"
              className="block w-full cursor-pointer rounded border-0 bg-transparent px-1.5 py-1 text-left outline-none hover:bg-hover"
              title={row.title}
              onClick={action}
            >
              {inner}
            </Button>
          )
        : (
            <div className="w-full rounded px-1.5 py-1 text-left" title={row.title}>
              {inner}
            </div>
          )}
      {cancelBtn}
      {dismissBtn}
    </div>
  )
}

/**
 * @description Rail 展开态项目进度区块。
 * @remarks 无任务时不渲染；折叠为会话级 UI 态（useUiStore.railProgressCollapsed）。
 */
export function RailProgressSection({
  collapsed,
  onToggleCollapsed,
  allowMultipleExpanded,
}: {
  collapsed: boolean
  onToggleCollapsed: () => void
  allowMultipleExpanded: boolean
}) {
  const rows = useProgressRows()
  if (rows.length === 0)
    return null
  return (
    <div
      className="flex flex-none flex-col gap-0.5 px-2 pb-1"
      aria-label="项目进度"
    >
      <div className="flex h-6.5 items-center gap-0.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="size-5 flex-none flex-none [&_svg]:size-3"
          aria-label={collapsed ? '展开项目进度列表' : '收起项目进度列表'}
          aria-expanded={!collapsed}
          title={collapsed ? '展开项目进度列表' : '收起项目进度列表'}
          onClick={onToggleCollapsed}
        >
          {collapsed
            ? <ChevronRight size={13} />
            : <ChevronDown size={13} />}
        </Button>
        <span className="truncate pl-0.5 text-xs font-medium tracking-wide text-faint uppercase">
          项目进度
          {' '}
          {rows.length}
        </span>
      </div>
      {!collapsed
        ? (
            <div className="max-h-36 overflow-y-auto">
              {rows.map(row => (
                <TaskRow
                  key={row.dismissKey}
                  row={row}
                  onOpen={paperId => openPaper(paperId, allowMultipleExpanded)}
                />
              ))}
            </div>
          )
        : null}
    </div>
  )
}

/**
 * @description 环形聚合进度：SVG 圆环从顶部顺时针填充。
 * @param pct 0..1 聚合进度（0 时仅底轨）。
 */
function RingProgress({ pct, danger }: { pct: number, danger: boolean }) {
  const size = 26
  const stroke = 2.5
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const dash = `${c * pct} ${c - c * pct}`
  return (
    <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        strokeWidth={stroke}
        className="stroke-hairline"
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={dash}
        className={cn(danger ? 'stroke-danger' : 'stroke-accent')}
      />
    </svg>
  )
}

/**
 * @description Rail 收起态项目进度徽标：环形聚合进度与任务数角标，
 * 点击向右弹浮层列统一任务行。任一任务失败 → 整环红满 + 图标/角标变红。
 * @param allowMultipleExpanded 论文列表允许同时展开多个附件时为 true。
 * @remarks 无任务时不渲染。
 */
export function RailProgressBadge({
  allowMultipleExpanded,
}: {
  allowMultipleExpanded: boolean
}) {
  const rows = useProgressRows()
  if (rows.length === 0)
    return null
  let sum = 0
  let n = 0
  let anyFailed = false
  for (const row of rows) {
    if (row.failed) {
      anyFailed = true
    }
    else if (row.definite) {
      sum += row.pct
      n++
    }
  }
  const pct = n > 0
    ? Math.min(1, sum / n)
    : 0
  const label = `项目进度 ${rows.length} 项`
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button
          variant="ghost"
          type="button"
          className="relative flex h-8 w-full cursor-pointer items-center justify-center rounded-md border-0 bg-transparent outline-none hover:bg-active [&_svg]:size-auto"
          aria-label={label}
          title={label}
        >
          <span className="relative flex items-center justify-center">
            <RingProgress pct={anyFailed ? 1 : pct} danger={anyFailed} />
            <span className="absolute inset-0 flex items-center justify-center">
              <Activity
                size={11}
                className={cn(anyFailed ? 'text-danger-text' : 'text-muted')}
              />
            </span>
            <span
              className={cn(
                'absolute -top-1.5 -right-1.5 flex h-4 min-w-4 scale-70 items-center justify-center rounded-full px-1 text-2xs leading-none font-medium text-white ',
                anyFailed ? 'bg-danger' : 'bg-accent',
              )}
            >
              {rows.length}
            </span>
          </span>
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          side="right"
          align="end"
          sideOffset={6}
          className="z-50 max-h-80 min-w-60 overflow-y-auto rounded-md border border-panel-border bg-panel p-1 shadow-pb-float"
        >
          {rows.map(row => (
            <TaskRow
              key={row.dismissKey}
              row={row}
              onOpen={paperId => openPaper(paperId, allowMultipleExpanded)}
              inMenu
            />
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

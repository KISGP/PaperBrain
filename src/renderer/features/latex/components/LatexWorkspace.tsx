import { DiffEditor } from '@monaco-editor/react'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import ModalShell, { ModalPresence } from '@renderer/components/ui/ModalShell'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import Segmented from '@renderer/components/ui/Segmented'
import Switch from '@renderer/components/ui/Switch'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@renderer/components/ui/Tooltip'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import DocumentRecovery, { DocumentNotice } from '@renderer/components/widget/DocumentRecovery'
import { LatexAssetPreviewPanel, type LatexCompileLogLine, LatexCompilePanel, LatexCompileViewContext, type LatexCompileViewState, type LatexCompileViewStore, type LatexDocumentState, type LatexDocumentStateStore, LatexFilesPanel, LatexPreviewPanel, LatexSourcePanel, LatexSyncPanel, LatexWorkspaceContext, LatexWorkspaceHeaderActions, LatexWorkspaceTab, type LatexWorkspaceTabItem } from '@renderer/features/latex/components/LatexDockviewPanels'
import { disposeLatexEditorModel, EDITOR_ZOOM, flushEditorZoom, moveLatexModel, useLatexEditorZoom } from '@renderer/features/latex/components/LatexEditor'
import LatexOutline from '@renderer/features/latex/components/LatexOutline'
import LatexToolbarGlass from '@renderer/features/latex/components/LatexToolbarGlass'
import LatexWorkspaceSearch, { type LatexSearchChange } from '@renderer/features/latex/components/LatexWorkspaceSearch'
import { type PdfPreviewSynctexPoint } from '@renderer/features/latex/components/PdfPreviewPage'
import { analyzeLatex, buildOutlineTree, type LatexAnalysis, type OutlineEntry } from '@renderer/features/latex/lib/latexAnalysis'
import { applyLatexAnalysisMarkers } from '@renderer/features/latex/lib/latexMarkers'
import { getWorkspaceBibKeyRefs, getWorkspaceLabelRefs, removeLatexFileIndex, setLatexWorkspaceContext, setLatexWorkspaceFiles, updateLatexFileIndex } from '@renderer/features/latex/lib/latexWorkspaceIndex'
import { createOverleafSyncRunStore } from '@renderer/features/latex/lib/overleafSyncRun'
import { saveOverleafAutoSyncSetting, useOverleafAutoSyncSetting } from '@renderer/features/latex/store/overleafAutoSync'
import { cn } from '@renderer/lib/cn'
import { mergeDocument } from '@renderer/lib/documentMerge'
import { emit } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { saveSetting } from '@renderer/lib/settings'
import { MENU_PANEL_CLS, MENU_SEPARATOR_CLS, menuItemCls } from '@renderer/styles/menu'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { isLatexSourceFile, missingLatexFileMessage } from '@shared/lib/latexSources'
import { getLatexWorkspacePreviewInfo } from '@shared/lib/latexWorkspacePreview'
import { sanitizeId } from '@shared/lib/sanitize'
import { LATEX_OVERLEAF_AUTO_SYNC_MINUTES } from '@shared/lib/settingsMeta'
import {
  type LatexCompileResult,
  type LatexImportEntry,
  type LatexImportResolution,
  type LatexImportResult,
  type LatexSynctexEditResult,
  type LatexWorkspaceBatchOperation,
  type LatexWorkspaceBatchResult,
  type LatexWorkspaceEntry,
} from '@shared/types'
import {
  ChevronDown,
  Download,
  FilePenLine,
  Files,
  History,
  ListTree,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Minus,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Square,
  SquareTerminal,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { Cell, Grid, type GridImperativeHandle, Gridline, useGridRef } from 'react-resizable-panels'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import './LatexWorkspace.css'

const AUTOSAVE_MS = 800
const MAX_LOG_LENGTH = 50_000
// 编辑缓冲区的分析（大纲/索引/诊断）防抖间隔。
const ANALYSIS_DEBOUNCE_MS = 250
// 参与解析与索引的源文件扩展名。
const ANALYSIS_FILE_RE = /\.(?:tex|bib|sty|cls|bst)$/i
// 主编译入口设置默认值，与 main 侧 getSettings 的合并默认保持一致。
const DEFAULT_MAIN_ENTRY_FILE = 'main.tex'
const SETTINGS_SECTIONS = [
  { label: '编辑器', icon: FilePenLine },
  { label: '编译', icon: Play },
  { label: 'Overleaf 同步', icon: RefreshCw },
] as const

const EDITOR_SWITCHES = [
  { key: 'latexFolding', label: '启用代码折叠' },
  { key: 'latexLineNumbers', label: '显示行号' },
  { key: 'latexCursorAnimation', label: '光标动画' },
  { key: 'latexMathPreview', label: '公式预览' },
  { key: 'latexImagePreview', label: '图片预览' },
  { key: 'latexTablePreview', label: '表格预览' },
] as const

const SIDEBAR_VIEWS = [
  { mode: 'files', label: '文件', icon: Files },
  { mode: 'outline', label: '大纲', icon: ListTree },
  { mode: 'search', label: '搜索', icon: Search },
  { mode: 'overleaf', label: 'Overleaf 同步', icon: History },
] as const
// Overleaf 自动同步间隔档位选项（分钟），档位清单同源 settingsMeta。
const AUTO_SYNC_MINUTE_OPTIONS = LATEX_OVERLEAF_AUTO_SYNC_MINUTES.map(minutes => ({
  label: String(minutes),
  value: minutes,
}))

/**
 * @description 为工作区文件生成跨论文唯一的缓冲键。
 * @param paperId 论文条目 id。
 * @param workspaceRoot 工作区相对路径。
 * @param fileName 文件相对路径。
 * @returns 可用于缓冲映射的键。
 */
function getWorkspaceSourceKey(paperId: string, workspaceRoot: string, fileName: string): string {
  return JSON.stringify([paperId, workspaceRoot, fileName])
}

function normalizeBatchPaths(paths: string[], entries: LatexWorkspaceEntry[]): string[] {
  const selected = [
    ...new Set(paths),
  ].filter(path => entries.some(entry => entry.path === path))
  const selectedSet = new Set(selected)
  const directories = new Set(entries.filter(entry => entry.directory).map(entry => entry.path))
  return selected.filter((path) => {
    let parent = path.slice(0, path.lastIndexOf('/'))
    while (parent) {
      if (selectedSet.has(parent) && directories.has(parent))
        return false
      parent = parent.slice(0, parent.lastIndexOf('/'))
    }
    return true
  })
}

function pathUnderEntry(path: string, entryPath: string): boolean {
  return path === entryPath || path.startsWith(`${entryPath}/`)
}

function parentWorkspacePath(path: string): string {
  const separator = path.lastIndexOf('/')
  if (separator < 0)
    return ''
  return path.slice(0, separator)
}

function entryContainsPath(entry: { path: string, directory: boolean }, path: string): boolean {
  return entry.directory
    ? pathUnderEntry(path, entry.path)
    : path === entry.path
}

function remapPathUnderEntry(path: string, entryPath: string, nextEntryPath: string): string {
  return pathUnderEntry(path, entryPath)
    ? `${nextEntryPath}${path.slice(entryPath.length)}`
    : path
}

interface Props {
  paperId: string
  workspaceRoot: string
  initialFile: string
}

/**
 * @description 编译日志筛选类别。
 */
type CompileLogCategory = 'error' | 'warning' | 'info' | 'other'

/**
 * @description Monaco 中等待定位的编译诊断位置。
 */
interface LatexNavigationTarget {
  // 工作区内的相对文件路径。
  fileName: string
  // Monaco 使用的一基行号。
  lineNumber: number
  // Monaco 使用的一基列号。
  columnNumber: number
  // 区分重复定位请求。
  requestId: number
}

function normalizeLogPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/$/, '').toLowerCase()
}

// 规整主编译文件名：去首尾空白、反斜杠统一为正斜杠、剥 ./ 与前导 /；空串表示未配置。
function normalizeMainEntryFile(value: unknown): string {
  if (typeof value !== 'string')
    return ''
  const normalized = value.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\//, '')
  return normalized === '.'
    ? ''
    : normalized
}

function getTabTitle(fileName: string, tabs: LatexWorkspaceTabItem[]): string {
  const separatorIndex = fileName.lastIndexOf('/')
  const baseName = fileName.slice(fileName.lastIndexOf('/') + 1)
  const duplicateName = tabs.some(
    tab => tab.fileName !== fileName
      && tab.fileName.slice(tab.fileName.lastIndexOf('/') + 1) === baseName,
  )
  const parent = separatorIndex < 0
    ? '.'
    : fileName.slice(0, separatorIndex) || '.'
  return duplicateName
    ? `${baseName} · ${parent}`
    : baseName
}

function toggleGridTrack(
  grid: GridImperativeHandle | null,
  axis: 'column' | 'row',
  id: string,
  setCollapsed: (collapsed: boolean) => void,
): void {
  if (!grid)
    return
  const track = grid.getTrackById(axis, id)
  if (track.isCollapsed())
    track.expand()
  else track.collapse()
  setCollapsed(track.isCollapsed())
}

function findWorkspaceFile(
  reportedPath: string,
  files: LatexWorkspaceEntry[],
  paperId: string,
  workspaceRoot: string,
): string | undefined {
  const path = normalizeLogPath(reportedPath)
  const editableFiles = files.filter(file => !file.directory && file.editable)
  const exactMatch = editableFiles.find(file => normalizeLogPath(file.path) === path)
  if (exactMatch)
    return exactMatch.path
  if (!/^(?:[a-z]:\/|\/)/i.test(path))
    return undefined

  const attachmentPrefix = [
    'attachments',
    sanitizeId(paperId, 'item'),
    workspaceRoot,
  ]
    .filter(Boolean)
    .join('/')
  const isStagedSource = path.includes('/.paperbrain-source-')
  const matches = editableFiles.filter((file) => {
    const filePath = normalizeLogPath(file.path)
    const attachmentPath = normalizeLogPath(`${attachmentPrefix}/${file.path}`)
    return isStagedSource
      ? path.endsWith(`/${filePath}`)
      : path.endsWith(`/${attachmentPath}`)
  })
  if (matches.length === 0)
    return undefined
  const longestPathLength = Math.max(...matches.map(file => file.path.length))
  const bestMatches = matches.filter(file => file.path.length === longestPathLength)
  return bestMatches.length === 1
    ? bestMatches[0].path
    : undefined
}

function parseCompileLog(
  log: string,
  files: LatexWorkspaceEntry[],
  paperId: string,
  workspaceRoot: string,
): LatexCompileLogLine[] {
  return log.split(/\r?\n/).map((text) => {
    // 只识别 Tectonic 输出行首的明确级别前缀，其余内容保持为普通日志。
    const diagnostic = /^(error|warning|note):\s+(\S.*)$/i.exec(text)
    const category: CompileLogCategory = diagnostic
      ? diagnostic[1].toLowerCase() === 'error'
        ? 'error'
        : diagnostic[1].toLowerCase() === 'warning'
          ? 'warning'
          : 'info'
      : 'other'
    if (!diagnostic)
      return { text, category }

    const location = /^(.*?):(\d+)(?::(\d+))?:\s*(?:\S.*)?$/.exec(diagnostic[2])
    if (!location)
      return { text, category }
    const lineNumber = Number(location[2])
    const columnNumber = location[3]
      ? Number(location[3])
      : 1
    const fileName = findWorkspaceFile(
      location[1],
      files,
      paperId,
      workspaceRoot,
    )
    if (!fileName || !Number.isSafeInteger(lineNumber) || lineNumber < 1) {
      return { text, category }
    }
    return {
      text,
      category,
      fileName,
      lineNumber,
      columnNumber,
    }
  })
}

// 主编译文件设置行：编辑态为本地草稿，settingsValue 变化时丢弃草稿回显真值；失焦提交规整后的文件名。
function LatexMainEntryRow({
  enabled,
  fileName,
  disabled,
  onToggle,
  onFileNameCommit,
}: {
  enabled: boolean
  fileName: string
  disabled: boolean
  onToggle: () => void
  onFileNameCommit: (raw: string) => void
}) {
  const [draft, setDraft] = useState<{ settingsValue: string, value: string } | null>(null)
  const value = draft?.settingsValue === fileName
    ? draft.value
    : fileName
  return (
    <div className="latex-setting-row">
      <div className="min-w-0">
        <div className="text-sm font-medium text-text">主编译文件</div>
        <p className="mt-1 text-xs leading-5 text-muted">
          {enabled ? '填写相对工作区根目录的路径。' : '当前编译正在编辑的 .tex 文件。'}
        </p>
        <Input
          className="mt-2 w-full font-mono text-sm"
          aria-label="主编译文件路径"
          value={value}
          placeholder="main.tex"
          disabled={disabled || !enabled}
          onChange={e => setDraft({ settingsValue: fileName, value: e.target.value })}
          onBlur={() => {
            if (!draft)
              return
            setDraft(null)
            onFileNameCommit(draft.value)
          }}
        />
      </div>
      <Switch checked={enabled} label="使用主编译文件" disabled={disabled} onChange={onToggle} />
    </div>
  )
}

/**
 * @description PDF 预览工具栏接收的工作区操作和显示状态存储。
 */
interface LatexPreviewToolbarProps {
  store: LatexCompileViewStore
  manualEntry: string
  loading: boolean
  // Overleaf 同步进行中（含确认弹窗挂起）：同步入口禁用并显示进行中。
  syncBusy: boolean
  syncLabel: string
  onCompile: () => void
  onCancel: () => void
  outputOpen: boolean
  onToggleOutput: () => void
  onSave: () => void
  onSaveAs: () => Promise<void>
  onSync: () => void
  expanded: boolean
  onCompare: () => void
}

function LatexToolButton({ label, side = 'left', ...props }: React.ComponentProps<typeof Button> & { label: string, side?: 'left' | 'right' }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} {...props} />
      </TooltipTrigger>
      <TooltipContent side={side}>{label}</TooltipContent>
    </Tooltip>
  )
}

function LatexPreviewToolbar({
  store,
  manualEntry,
  loading,
  syncBusy,
  syncLabel,
  onCompile,
  onCancel,
  outputOpen,
  onToggleOutput,
  onSave,
  onSaveAs,
  onSync,
  expanded,
  onCompare,
}: LatexPreviewToolbarProps) {
  const compileState = useStore(store, state => state.compileState)
  const compiledFile = useStore(store, state => state.compiledFile)
  const previewVersion = useStore(store, state => state.previewVersion)
  const [savingAs, setSavingAs] = useState(false)
  const compileLabel = {
    idle: '编译',
    compiling: '正在编译',
    success: '编译完成',
    partial: '编译有错误',
    error: '编译失败',
  }[compileState]

  return (
    <TooltipProvider>
      <div role="group" aria-label="论文操作" className="latex-tools">
        {compileState === 'compiling'
          ? (
              <LatexToolButton label="取消编译" onClick={onCancel} className="text-danger-text">
                <Square />
              </LatexToolButton>
            )
          : (
              <LatexToolButton
                label={manualEntry
                  ? `${compileLabel} · ${manualEntry}`
                  : '工作区根目录需要有 main.tex'}
                disabled={!manualEntry || loading}
                onClick={onCompile}
              >
                <Play />
              </LatexToolButton>
            )}
        <LatexToolButton
          label={`${outputOpen ? '收起' : '展开'}编译输出${compileState === 'idle'
            ? ''
            : ` · ${compileLabel}`}`}
          aria-expanded={outputOpen}
          aria-pressed={outputOpen}
          onClick={onToggleOutput}
        >
          <SquareTerminal className={cn(compileState === 'success' && 'text-accent', (compileState === 'error' || compileState === 'partial') && 'text-danger-text')} />
        </LatexToolButton>
        <LatexToolButton label="PDF 预览" onClick={onCompare} aria-pressed={expanded}>
          <img src="./assets/pdf.svg" alt="" className="size-4" draggable={false} />
        </LatexToolButton>
        <LatexToolButton label="保存 PDF 到附件" disabled={!compiledFile || previewVersion < 1} onClick={onSave}>
          <Save />
        </LatexToolButton>
        <LatexToolButton
          label="PDF 另存为…"
          disabled={!compiledFile || previewVersion < 1 || savingAs}
          onClick={() => {
            setSavingAs(true)
            void onSaveAs().finally(() => setSavingAs(false))
          }}
        >
          <Download />
        </LatexToolButton>
        <LatexToolButton label={`Overleaf 同步 · ${syncLabel}`} aria-disabled={syncBusy} onClick={syncBusy ? undefined : onSync}>
          {syncBusy
            ? <LoaderCircle className="animate-spin" />
            : <RefreshCw />}
        </LatexToolButton>

      </div>
    </TooltipProvider>
  )
}

/**
 * @description 未保存源码离开当前编辑状态时的用户选择。
 */
type DirtyDecision = 'save' | 'discard' | 'cancel'

/**
 * @description 等待用户处理目标文件冲突的拖入批次。
 */
interface PendingImport {
  // 当前批次的源文件清单。
  entries: LatexImportEntry[]
  // 接收拖入内容的工作区目录。
  targetDirectory: string
  // 本批次需要统一处理的目标文件路径。
  conflicts: string[]
}

/**
 * @description LaTeX 工作区：管理源码编辑、自动保存、Tectonic 编译与 PDF 预览。
 */
export default function LatexWorkspace({
  paperId,
  workspaceRoot,
  initialFile,
}: Props) {
  const layoutId = `latex-dockview-editor:${paperId}:${workspaceRoot || 'root'}`
  const [compileViewStore] = useState(() => createStore<LatexCompileViewState>(() => ({
    compileState: 'idle',
    compileLog: '',
    logLines: [],
    compiledFile: '',
    previewVersion: 0,
    needsSetup: false,
  })))
  const [documentStores] = useState(() => new Map<string, LatexDocumentStateStore>())
  const [files, setFiles] = useState<LatexWorkspaceEntry[]>([])
  const [openTabs, setOpenTabs] = useState<LatexWorkspaceTabItem[]>([])
  const [assetPreviewRevision, setAssetPreviewRevision] = useState(0)
  const [workspaceLoad, setWorkspaceLoad] = useState(() => ({
    paperId,
    workspaceRoot,
    initialFile,
    filesLoaded: false,
    loading: true,
  }))
  const workspaceLoadMatches = workspaceLoad.paperId === paperId
    && workspaceLoad.workspaceRoot === workspaceRoot
    && workspaceLoad.initialFile === initialFile
  const filesLoaded = workspaceLoadMatches && workspaceLoad.filesLoaded
  const [activeFile, setActiveFile] = useState('')
  const loading = !workspaceLoadMatches || workspaceLoad.loading
  const setLoading = useCallback((nextLoading: boolean): void => {
    setWorkspaceLoad(current => current.loading === nextLoading
      ? current
      : { ...current, loading: nextLoading })
  }, [])
  const [loadError, setLoadError] = useState('')
  const [autoCompile, setAutoCompile] = useState(true)
  const [autoSave, setAutoSave] = useState(true)
  const [skipImages, setSkipImages] = useState(false)
  const [continueOnError, setContinueOnError] = useState(true)
  const [mainEntryEnabled, setMainEntryEnabled] = useState(true)
  const [mainEntryFile, setMainEntryFile] = useState(DEFAULT_MAIN_ENTRY_FILE)
  const [autoCompileReady, setAutoCompileReady] = useState(false)
  const [settingsSaving, setSettingsSaving] = useState(false)
  const { zoom, isLoading: zoomLoading, fontSize, lineHeight, changeEditorZoom } = useLatexEditorZoom()
  const [editorSettings, setEditorSettings] = useState({
    latexFolding: true,
    latexLineNumbers: true,
    latexCursorAnimation: false,
    latexMathPreview: true,
    latexImagePreview: true,
    latexTablePreview: true,
  })
  const [settingsOpen, setSettingsOpen] = useState(false)
  useEffect(() => {
    const flush = () => {
      void flushEditorZoom()
    }
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [])
  useEffect(() => {
    if (settingsOpen)
      return () => void flushEditorZoom()
  }, [settingsOpen])
  const [settingsSection, setSettingsSection] = useState<typeof SETTINGS_SECTIONS[number]['label']>('编辑器')
  const [dirtyPromptOpen, setDirtyPromptOpen] = useState(false)
  const [dirtyPromptBusy, setDirtyPromptBusy] = useState(false)
  const [dirtyPromptFile, setDirtyPromptFile] = useState('')
  const [navigationTarget, setNavigationTarget] = useState<LatexNavigationTarget | null>(null)
  const [fileClipboard, setFileClipboard] = useState<{
    paths: string[]
    mode: 'copy' | 'cut'
  } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Array<{
    path: string
    directory: boolean
  }> | null>(null)
  const [fileOperationBusy, setFileOperationBusy] = useState(false)
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null)
  const [filesCollapsed, setFilesCollapsed] = useState(false)
  const [overleafSyncRunStore] = useState(createOverleafSyncRunStore)
  const overleafSyncBusy = useStore(overleafSyncRunStore, state => state.phase !== 'idle')
  const syncLabel = useStore(overleafSyncRunStore, (state) => {
    if (state.phase === 'confirm')
      return '待确认'
    if (state.phase !== 'idle')
      return state.progress || '同步中'
    if (state.outcome === 'expired')
      return '需重新连接'
    if (state.outcome === 'collaborators')
      return '协作者在线，自动同步已暂停'
    if (state.outcome === 'presenceUnknown')
      return '在线状态未知，自动同步已暂停'
    if (state.outcome === 'failed')
      return '重试同步'
    if (state.pending)
      return `待处理 ${state.pending}`
    if (state.edited)
      return '待同步'
    return state.outcome === 'current'
      ? '已同步'
      : '同步'
  })
  const overleafAutoSync = useOverleafAutoSyncSetting()

  const [dropTargetFile, setDropTargetFile] = useState('')
  // 文件列模式与搜索状态仅在当前会话内保留。
  const [filesPanelMode, setFilesPanelMode] = useState<'files' | 'outline' | 'search' | 'overleaf'>('files')
  const filesPanelModeRef = useRef(filesPanelMode)
  filesPanelModeRef.current = filesPanelMode
  const [searchFocusRequest, setSearchFocusRequest] = useState(0)
  const [searchRevision, setSearchRevision] = useState(0)
  const [searchBusy, setSearchBusy] = useState(false)
  const [searchUndo, setSearchUndo] = useState<{ workspace: string, changes: LatexSearchChange[] } | null>(null)
  const searchBusyRef = useRef(false)
  const diskContentsRef = useRef(new Map<string, string>())
  const remapRef = useRef<(map: (path: string) => string, tree: LatexWorkspaceEntry[]) => Promise<void>>(async () => {})
  const missingRef = useRef(new Set<string>())
  const [missing, setMissing] = useState('')
  const conflictsRef = useRef(new Map<string, string>())
  const [conflictFile, setConflictFile] = useState('')
  const [conflictDisk, setConflictDisk] = useState('')
  const [diskEntry, setDiskEntry] = useState('')
  const [compare, setCompare] = useState(false)
  const refreshRef = useRef<() => void>(() => {})
  const register = useCallback((name: string, state: 'clean' | 'dirty' | 'release') => window.api.documentState(paperId, workspaceRoot
    ? `${workspaceRoot}/${name}`
    : name, state), [paperId, workspaceRoot])

  const searchWorkspaceRef = useRef('')
  searchWorkspaceRef.current = `${paperId}\0${workspaceRoot}`
  const workspaceElementRef = useRef<HTMLDivElement>(null)
  const [outlineRoots, setOutlineRoots] = useState<OutlineEntry[]>([])
  const [outlineCursorStore] = useState(() => createStore<{ offset: number }>(() => ({ offset: 0 })))
  const activeFileRef = useRef('')
  const navigationSequenceRef = useRef(0)
  const tabSelectionSequenceRef = useRef(0)
  const openFilesRef = useRef<string[]>([])
  const openTabsRef = useRef<LatexWorkspaceTabItem[]>([])
  const tabFilesRef = useRef(new Set<string>())
  const documentsRef = useRef<Record<string, LatexDocumentState>>({})
  const workspaceGridRef = useGridRef()
  const comparisonGridRef = useGridRef()
  const [mode, setMode] = useState<'writing' | 'compare' | 'focus' | 'output'>('writing')
  const modeRef = useRef(mode)
  const [keepPreview, setKeepPreview] = useState(false)
  const restoreModeRef = useRef<typeof mode | null>(null)
  const panelWidthRef = useRef(50)
  const outputCollapsed = mode !== 'output'
  const focused = mode === 'focus'
  const expanded = mode === 'compare' || mode === 'output'
  const beforeFocusRef = useRef<Record<string, number> | undefined>(undefined)
  const switchMode = useCallback((next: typeof mode, automatic = false) => {
    const current = modeRef.current
    if (!automatic)
      restoreModeRef.current = null
    const grid = workspaceGridRef.current
    if (!grid || current === next)
      return
    modeRef.current = next
    setKeepPreview(automatic && current === 'compare' && next === 'output')
    if (next === 'focus') {
      beforeFocusRef.current = grid.getLayout().columns
      grid.setLayout({
        columns: { files: 0, content: 100 },
      })
    }
    else if (current === 'focus') {
      grid.setLayout({ columns: beforeFocusRef.current })
    }
    const wasOpen = current === 'compare' || current === 'output'
    const open = next === 'compare' || next === 'output'
    if (wasOpen !== open) {
      const preview = open ? panelWidthRef.current : 0
      comparisonGridRef.current?.setLayout({
        columns: { editor: 100 - preview, preview },
      })
    }
    setMode(next)
  }, [comparisonGridRef, workspaceGridRef])
  const showCompileErrors = useCallback(() => {
    // 连续失败时保留首次出错前的布局，手动打开的日志无需恢复。
    if (modeRef.current !== 'output') {
      restoreModeRef.current = modeRef.current
      switchMode('output', true)
    }
  }, [switchMode])
  const autoSaveRef = useRef(true)
  const skipImagesRef = useRef(false)
  const mainEntryEnabledRef = useRef(true)
  const mainEntryFileRef = useRef(DEFAULT_MAIN_ENTRY_FILE)
  const compileTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const editVersionRef = useRef<symbol | null>(null)
  const timerRef = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const analysisTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve())
  const draggedTabRef = useRef('')
  const tabScrollRef = useRef<HTMLDivElement | null>(null)
  const initialTabsOpenedRef = useRef(false)
  const pendingOpenFileRef = useRef('')
  const compileSequenceRef = useRef(0)
  const autoCompileRef = useRef(true)
  const autoCompileReadyRef = useRef(false)
  const dirtyDecisionResolversRef = useRef(new Map<string, (decision: DirtyDecision) => void>())
  const dirtyDecisionPromisesRef = useRef(new Map<string, Promise<DirtyDecision>>())
  const dirtyPromptQueueRef = useRef<string[]>([])
  const dirtyPromptActiveRef = useRef(false)
  const fileTreeRef = useRef(files)
  fileTreeRef.current = files
  const getDocumentStore = useCallback((fileName: string): LatexDocumentStateStore => {
    let store = documentStores.get(fileName)
    if (!store) {
      store = createStore<LatexDocumentState | null>(() => null)
      documentStores.set(fileName, store)
    }
    return store
  }, [documentStores])
  const collapsedRef = useRef(outputCollapsed)
  collapsedRef.current = outputCollapsed
  const updateCompileLog = useCallback((compileLog: string): void => {
    const previous = compileViewStore.getState()
    const reuse = previous.logLines.length > 0 && compileLog.startsWith(previous.compileLog)
    const start = reuse
      ? previous.compileLog.lastIndexOf('\n') + 1
      : 0
    const logLines = collapsedRef.current
      ? []
      : [
          ...(reuse
            ? previous.logLines.slice(0, -1)
            : []),
          ...parseCompileLog(compileLog.slice(start), fileTreeRef.current, paperId, workspaceRoot),
        ]
    compileViewStore.setState({ compileLog, logLines })
  }, [compileViewStore, paperId, workspaceRoot])
  useEffect(() => {
    if (outputCollapsed)
      return
    const compileLog = compileViewStore.getState().compileLog
    compileViewStore.setState({
      logLines: parseCompileLog(compileLog, files, paperId, workspaceRoot),
    })
  }, [
    compileViewStore,
    outputCollapsed,
    files,
    paperId,
    workspaceRoot,
  ])

  // LaTeX 分析管线：解析文件 → 更新索引 → 刷新当前文件大纲 → 写入诊断标记。
  const runLatexAnalysis = useCallback((fileName: string, text: string, parsed?: LatexAnalysis): void => {
    if (!ANALYSIS_FILE_RE.test(fileName))
      return
    if (fileName.toLowerCase().endsWith('.bib')) {
      updateLatexFileIndex(fileName, text)
      return
    }
    const analysis = parsed ?? analyzeLatex(text, message => logger().error(message))
    updateLatexFileIndex(fileName, text, analysis)
    if (activeFileRef.current === fileName)
      setOutlineRoots(buildOutlineTree(text, analysis))
    const labelKeys = new Set(getWorkspaceLabelRefs().map(ref => ref.label.name))
    const bibKeys = new Set(getWorkspaceBibKeyRefs().map(ref => ref.entry.key))
    applyLatexAnalysisMarkers(fileName, text, analysis, labelKeys, bibKeys)
  }, [])

  const analysisWorkerRef = useRef<Worker | null>(null)
  const pendingAnalysisRef = useRef(new Map<string, { text: string, version: number }>())
  const analysisVersionRef = useRef(0)
  useEffect(() => {
    const pending = pendingAnalysisRef.current
    const worker = new Worker(new URL('../lib/latexAnalysisWorker.ts', import.meta.url), { type: 'module' })
    analysisWorkerRef.current = worker
    worker.onmessage = ({ data }: MessageEvent<{ fileName: string, version: number, analysis: LatexAnalysis, errors: string[] }>) => {
      for (const message of data.errors)
        logger().error(message)
      const job = pending.get(data.fileName)
      if (job?.version !== data.version)
        return
      pending.delete(data.fileName)
      if (documentsRef.current[data.fileName]?.content === job.text)
        runLatexAnalysis(data.fileName, job.text, data.analysis)
    }
    worker.onerror = (error) => {
      logger().error('[latex] 后台解析失败', error.message)
      analysisWorkerRef.current = null
      worker.terminate()
      for (const [name, job] of pending) {
        if (documentsRef.current[name]?.content === job.text)
          runLatexAnalysis(name, job.text)
      }
      pending.clear()
    }
    return () => {
      worker.terminate()
      analysisWorkerRef.current = null
      pending.clear()
    }
  }, [paperId, workspaceRoot, runLatexAnalysis])

  const scheduleLatexAnalysis = useCallback((fileName: string, text: string): void => {
    if (!ANALYSIS_FILE_RE.test(fileName))
      return
    const timers = analysisTimersRef.current
    const existing = timers.get(fileName)
    if (existing)
      clearTimeout(existing)
    timers.set(fileName, setTimeout(() => {
      timers.delete(fileName)
      if (documentsRef.current[fileName]?.content !== text)
        return
      const worker = analysisWorkerRef.current
      if (!worker || fileName.toLowerCase().endsWith('.bib')) {
        runLatexAnalysis(fileName, text)
        return
      }
      const version = ++analysisVersionRef.current
      pendingAnalysisRef.current.set(fileName, { text, version })
      worker.postMessage({ fileName, text, version })
    }, ANALYSIS_DEBOUNCE_MS))
  }, [runLatexAnalysis])

  // 全工作区索引扫描：未打开的源文件读盘建索引；已打开的缓冲区内容优先。
  const scanWorkspaceIndex = useCallback(async (): Promise<void> => {
    const sources = fileTreeRef.current.filter(
      entry => !entry.directory && entry.editable && /\.(?:tex|bib)$/i.test(entry.path),
    )
    await Promise.all(sources.map(async (entry) => {
      const buffered = documentsRef.current[entry.path]
      if (buffered && !buffered.loading && !buffered.error) {
        updateLatexFileIndex(entry.path, buffered.content)
        return
      }
      try {
        const text = await window.api.latexSourceRead(paperId, workspaceRoot, entry.path)
        // 读取期间文件可能已打开，以缓冲区内容为准。
        if (!documentsRef.current[entry.path])
          updateLatexFileIndex(entry.path, text)
      }
      catch (e) {
        logger().error(`[latex] 索引读取失败 ${entry.path}: ${String((e as Error)?.message ?? e)}`)
      }
    }))
  }, [paperId, workspaceRoot])

  // 索引模块为渲染进程单例，绑定工作区并同步文件清单。
  useEffect(() => {
    setLatexWorkspaceContext(workspaceRoot)
  }, [workspaceRoot])
  useEffect(() => {
    setLatexWorkspaceFiles(files)
  }, [files])
  const settingsTitleId = useId()
  const dirtyPromptTitleId = useId()
  const importPromptTitleId = useId()
  const sidebarContentId = useId()

  useEffect(() => {
    let active = true
    void window.api
      .getConfig()
      .then((settings) => {
        if (!active)
          return
        const enabled = settings.latexAutoCompile !== false
        setEditorSettings({
          latexFolding: settings.latexFolding !== false,
          latexLineNumbers: settings.latexLineNumbers !== false,
          latexCursorAnimation: settings.latexCursorAnimation === true,
          latexMathPreview: settings.latexMathPreview !== false,
          latexImagePreview: settings.latexImagePreview !== false,
          latexTablePreview: settings.latexTablePreview !== false,
        })
        const autoSaveEnabled = settings.latexAutoSave !== false
        const skipImagesEnabled = settings.latexSkipImages === true
        const continueOnErrorEnabled = settings.latexContinueOnError !== false
        const mainEntryOn = settings.latexMainEntryEnabled !== false
        const mainEntryFileValue = normalizeMainEntryFile(settings.latexMainEntryFile)
        autoCompileRef.current = enabled
        autoSaveRef.current = autoSaveEnabled
        skipImagesRef.current = skipImagesEnabled
        mainEntryEnabledRef.current = mainEntryOn
        mainEntryFileRef.current = mainEntryFileValue
        autoCompileReadyRef.current = true
        setAutoCompile(enabled)
        setAutoSave(autoSaveEnabled)
        setSkipImages(skipImagesEnabled)
        setContinueOnError(continueOnErrorEnabled)
        setMainEntryEnabled(mainEntryOn)
        setMainEntryFile(mainEntryFileValue)
        setAutoCompileReady(true)
      })
      .catch((error: unknown) => {
        if (!active)
          return
        logger().error(
          `[latex] 自动编译设置读取失败: ${String((error as Error)?.message ?? error)}`,
        )
        autoCompileRef.current = true
        autoSaveRef.current = true
        skipImagesRef.current = false
        autoCompileReadyRef.current = true
        setAutoCompile(true)
        setAutoSave(true)
        setSkipImages(false)
        setContinueOnError(true)
        setAutoCompileReady(true)
      })
    return () => {
      active = false
    }
  }, [])

  const updateLatexSetting = useCallback(async (
    key: 'latexAutoCompile' | 'latexAutoSave' | 'latexSkipImages' | 'latexContinueOnError' | 'latexMainEntryEnabled' | keyof typeof editorSettings,
  ) => {
    if (!autoCompileReadyRef.current || settingsSaving)
      return
    const next = !{
      latexAutoCompile: autoCompileRef.current,
      latexAutoSave: autoSaveRef.current,
      latexSkipImages: skipImagesRef.current,
      latexContinueOnError: continueOnError,
      latexMainEntryEnabled: mainEntryEnabledRef.current,
      ...editorSettings,
    }[key]
    setSettingsSaving(true)
    try {
      if (!(await saveSetting({ [key]: next })))
        return
      if (key === 'latexAutoCompile') {
        autoCompileRef.current = next
        setAutoCompile(next)
      }
      else if (key === 'latexAutoSave') {
        autoSaveRef.current = next
        setAutoSave(next)
        for (const timer of timerRef.current.values()) clearTimeout(timer)
        timerRef.current.clear()
      }
      else if (key === 'latexSkipImages') {
        skipImagesRef.current = next
        setSkipImages(next)
      }
      else if (key === 'latexContinueOnError') {
        setContinueOnError(next)
      }
      else if (key === 'latexMainEntryEnabled') {
        mainEntryEnabledRef.current = next
        setMainEntryEnabled(next)
      }
      else {
        setEditorSettings(previous => ({ ...previous, [key]: next }))
      }
    }
    finally {
      setSettingsSaving(false)
    }
  }, [
    continueOnError,
    editorSettings,
    settingsSaving,
  ])

  // 切换 Overleaf 自动同步开关；落盘成功后经广播同步各窗口，失败时保留原值。
  const toggleOverleafAutoSync = useCallback(async () => {
    if (!autoCompileReadyRef.current || settingsSaving)
      return
    setSettingsSaving(true)
    try {
      await saveOverleafAutoSyncSetting({ latexOverleafAutoSync: !overleafAutoSync.enabled }, overleafAutoSync)
    }
    finally {
      setSettingsSaving(false)
    }
  }, [overleafAutoSync, settingsSaving])

  // 提交规整后的主编译文件名；与当前值相同或落盘失败时保留原值。
  const commitMainEntryFile = useCallback(async (raw: string) => {
    if (!autoCompileReadyRef.current || settingsSaving)
      return
    const next = normalizeMainEntryFile(raw)
    if (next === mainEntryFileRef.current)
      return
    setSettingsSaving(true)
    try {
      if (!(await saveSetting({ latexMainEntryFile: next })))
        return
      mainEntryFileRef.current = next
      setMainEntryFile(next)
    }
    finally {
      setSettingsSaving(false)
    }
  }, [settingsSaving])

  // 提交 Overleaf 自动同步间隔档位；与当前值相同或落盘失败时保留原值。
  const commitOverleafAutoSyncMinutes = useCallback(async (minutes: number) => {
    if (!autoCompileReadyRef.current || settingsSaving)
      return
    if (minutes === overleafAutoSync.minutes)
      return
    setSettingsSaving(true)
    try {
      await saveOverleafAutoSyncSetting({ latexOverleafAutoSyncMinutes: minutes }, overleafAutoSync)
    }
    finally {
      setSettingsSaving(false)
    }
  }, [overleafAutoSync, settingsSaving])

  // 解析一次编译的入口文件：主编译入口开启且已配置时恒用配置值（不做存在性校验），
  // 否则用聚焦的 .tex，再回落工作区根的 main.tex。
  const resolveCompileEntry = useCallback((focusedFile: string): string => {
    if (mainEntryEnabledRef.current && mainEntryFileRef.current)
      return mainEntryFileRef.current
    if (focusedFile.toLowerCase().endsWith('.tex'))
      return focusedFile
    return fileTreeRef.current.some(entry => entry.path === 'main.tex' && entry.editable)
      ? 'main.tex'
      : ''
  }, [])

  const updateDocument = useCallback(
    (fileName: string, update: (current: LatexDocumentState) => LatexDocumentState) => {
      const current = documentsRef.current[fileName] ?? {
        content: '',
        dirty: false,
        loading: false,
        error: '',
      }
      const next = update(current)
      if (next.dirty !== current.dirty)
        void register(fileName, next.dirty ? 'dirty' : 'clean').catch(error => logger().error('[latex] 编辑状态更新失败', error))
      documentsRef.current[fileName] = next
      if (filesPanelModeRef.current === 'search' && current.content !== next.content)
        setSearchRevision(value => value + 1)
      getDocumentStore(fileName).setState(next, true)
      if (activeFileRef.current === fileName) {
        const documentState = next
        setLoading(documentState.loading)
        setLoadError(documentState.error)
      }
    },
    [getDocumentStore, setLoading, register],
  )

  const setDirtyValue = useCallback(
    (fileName: string, value: boolean) => {
      updateDocument(fileName, current => ({ ...current, dirty: value }))
    },
    [updateDocument],
  )

  const replaceOpenTabs = useCallback((nextTabs: LatexWorkspaceTabItem[]) => {
    openTabsRef.current = nextTabs
    openFilesRef.current = nextTabs.map(tab => tab.fileName)
    setOpenTabs(nextTabs)
  }, [])

  useEffect(() => {
    const nextFiles = new Set(openTabs.map(tab => tab.fileName))
    for (const fileName of tabFilesRef.current) {
      if (!nextFiles.has(fileName))
        disposeLatexEditorModel(fileName)
    }
    tabFilesRef.current = nextFiles
  }, [openTabs])

  useEffect(() => () => {
    const fileNames = new Set([
      ...tabFilesRef.current,
      ...openTabsRef.current.map(tab => tab.fileName),
    ])
    queueMicrotask(() => {
      for (const fileName of fileNames) disposeLatexEditorModel(fileName)
    })
  }, [])

  useEffect(() => {
    if (!activeFile)
      return
    const activeTab = [
      ...(tabScrollRef.current?.querySelectorAll<HTMLElement>('[data-tab-file]') ?? []),
    ]
      .find(tab => tab.dataset.tabFile === activeFile)
    activeTab?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }, [activeFile])

  const clearSaveTimer = useCallback((fileName: string): void => {
    const timer = timerRef.current.get(fileName)
    if (timer)
      clearTimeout(timer)
    timerRef.current.delete(fileName)
  }, [])

  const persist = useCallback(
    async (fileName: string, text: string, force = false): Promise<boolean> => {
      const current = documentsRef.current[fileName]
      if (!current?.dirty || current.content !== text)
        return !current?.dirty
      if (!autoSaveRef.current && !force)
        return false
      let written = false
      const task = saveQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          const latest = documentsRef.current[fileName]
          if (!latest?.dirty || latest.content !== text)
            return
          const key = getWorkspaceSourceKey(paperId, workspaceRoot, fileName)
          if (conflictsRef.current.has(fileName) || missingRef.current.has(fileName))
            return
          const expected = diskContentsRef.current.get(key)
          if (expected === undefined)
            throw new Error('未读取原始文件，请重新打开')
          await window.api.latexSourceSave(paperId, workspaceRoot, fileName, text, expected)
          written = true
          diskContentsRef.current.set(key, text)
        })
        .then(() => undefined)
      saveQueueRef.current = task
      try {
        await task
        const latest = documentsRef.current[fileName]
        if (!written)
          return !latest?.dirty
        if (latest?.content === text)
          setDirtyValue(fileName, false)
        return !documentsRef.current[fileName]?.dirty
      }
      catch (e) {
        const message = String((e as Error)?.message ?? e)
        logger().error(`[latex] 源码保存失败 ${fileName}: ${message}`)
        refreshRef.current()
        toast.error(`保存失败：${message}`)
        return false
      }
    },
    [paperId, workspaceRoot, setDirtyValue],
  )

  const persistCurrentExplicitly = useCallback(async (): Promise<boolean> => {
    const fileName = activeFileRef.current
    const current = documentsRef.current[fileName]
    if (!fileName || !current?.dirty)
      return true
    return persist(fileName, current.content, true)
  }, [persist])

  const persistDirtyDocuments = useCallback(async (): Promise<boolean> => {
    const dirtyFiles = Object.entries(documentsRef.current).filter(([, value]) => value.dirty)
    const results = await Promise.all(dirtyFiles.map(([fileName, value]) => persist(fileName, value.content, true)))
    return results.every(Boolean) && !Object.values(documentsRef.current).some(doc => doc.dirty)
  }, [persist])

  const openNextDirtyPrompt = useCallback((): void => {
    if (dirtyPromptActiveRef.current)
      return
    const next = dirtyPromptQueueRef.current.shift()
    if (!next)
      return
    dirtyPromptActiveRef.current = true
    setDirtyPromptFile(next)
    setDirtyPromptOpen(true)
  }, [])

  const requestDirtyDecision = useCallback((fileName: string): Promise<DirtyDecision> => {
    if (!documentsRef.current[fileName]?.dirty)
      return Promise.resolve('discard')
    const existing = dirtyDecisionPromisesRef.current.get(fileName)
    if (existing)
      return existing
    // 每个文件独立 Promise；提示框串行展示，回答只解析对应文件
    const promise = new Promise<DirtyDecision>((resolveDecision) => {
      dirtyDecisionResolversRef.current.set(fileName, resolveDecision)
    })
    dirtyDecisionPromisesRef.current.set(fileName, promise)
    dirtyPromptQueueRef.current.push(fileName)
    openNextDirtyPrompt()
    return promise
  }, [openNextDirtyPrompt])

  const answerDirtyDecision = useCallback(async (decision: DirtyDecision) => {
    if (dirtyPromptBusy)
      return
    const fileName = dirtyPromptFile
    if (!fileName)
      return
    if (decision === 'save') {
      setDirtyPromptBusy(true)
      const documentState = documentsRef.current[fileName]
      const saved = documentState
        ? await persist(fileName, documentState.content, true)
        : true
      setDirtyPromptBusy(false)
      if (!saved)
        return
    }
    else if (decision === 'discard') {
      setDirtyValue(fileName, false)
    }
    if (decision === 'cancel') {
      // 取消整条转换链：所有排队文件一并取消，避免后台提示继续弹出
      for (const resolveDecision of dirtyDecisionResolversRef.current.values()) {
        resolveDecision('cancel')
      }
      dirtyDecisionResolversRef.current.clear()
      dirtyDecisionPromisesRef.current.clear()
      dirtyPromptQueueRef.current = []
    }
    else {
      const resolveDecision = dirtyDecisionResolversRef.current.get(fileName)
      dirtyDecisionResolversRef.current.delete(fileName)
      dirtyDecisionPromisesRef.current.delete(fileName)
      resolveDecision?.(decision)
    }
    dirtyPromptActiveRef.current = false
    setDirtyPromptOpen(false)
    setDirtyPromptFile('')
    openNextDirtyPrompt()
  }, [
    dirtyPromptBusy,
    dirtyPromptFile,
    persist,
    setDirtyValue,
    openNextDirtyPrompt,
  ])

  const prepareFileForTransition = useCallback(async (fileName: string): Promise<boolean> => {
    clearSaveTimer(fileName)
    if (!documentsRef.current[fileName]?.dirty)
      return true
    if (conflictsRef.current.has(fileName) || missingRef.current.has(fileName))
      return (await requestDirtyDecision(fileName)) !== 'cancel'
    if (autoCompileReadyRef.current && autoSaveRef.current)
      return persist(fileName, documentsRef.current[fileName].content, true)
    return (await requestDirtyDecision(fileName)) !== 'cancel'
  }, [clearSaveTimer, persist, requestDirtyDecision])

  const prepareFilesForTransition = useCallback(async (fileNames: string[]): Promise<boolean> => {
    for (const fileName of fileNames) {
      if (!(await prepareFileForTransition(fileName)))
        return false
    }
    return true
  }, [prepareFileForTransition])

  const compileFile = useCallback(
    async (entryFile: string, diskOnly = false): Promise<LatexCompileResult | null> => {
      if (!entryFile || (!diskOnly && (conflictsRef.current.size || missingRef.current.size)))
        return null
      clearTimeout(compileTimerRef.current)
      editVersionRef.current = null
      const sequence = ++compileSequenceRef.current
      compileViewStore.setState({
        needsSetup: false,
        compileState: 'compiling',
        compileLog: '',
        logLines: [],
      })
      try {
        const result = await window.api.latexCompile(
          paperId,
          workspaceRoot,
          entryFile,
          skipImagesRef.current,
        )
        if (sequence !== compileSequenceRef.current)
          return result
        if (result.needsSetup) {
          compileViewStore.setState({ needsSetup: true, compileState: 'idle' })
          return result
        }
        const compileLog = result.log ?? ''
        const logLines = collapsedRef.current
          ? []
          : parseCompileLog(
              compileLog,
              fileTreeRef.current,
              paperId,
              workspaceRoot,
            )
        if (result.pdfName) {
          compileViewStore.setState(state => ({
            compileLog,
            logLines,
            compiledFile: entryFile,
            previewVersion: state.previewVersion + 1,
            compileState: result.ok ? 'success' : 'partial',
          }))
        }
        else {
          compileViewStore.setState({ compileLog, logLines, compileState: 'error' })
        }
        if (!result.ok || !result.pdfName) {
          showCompileErrors()
        }
        else if (restoreModeRef.current) {
          const previous = restoreModeRef.current
          restoreModeRef.current = null
          switchMode(previous, true)
        }
        return result
      }
      catch (e) {
        const message = String((e as Error)?.message ?? e)
        if (sequence !== compileSequenceRef.current)
          return { ok: false, log: message }
        logger().error(`[latex] 编译失败 ${entryFile}: ${message}`)
        compileViewStore.setState({
          compileLog: message,
          logLines: collapsedRef.current
            ? []
            : parseCompileLog(message, fileTreeRef.current, paperId, workspaceRoot),
          compileState: 'error',
        })
        showCompileErrors()
        return { ok: false, log: message }
      }
    },
    [
      compileViewStore,
      paperId,
      showCompileErrors,
      switchMode,
      workspaceRoot,
    ],
  )

  const saveCurrent = useCallback(async (): Promise<void> => {
    const fileName = activeFileRef.current
    if (!fileName || !documentsRef.current[fileName]?.dirty)
      return
    clearSaveTimer(fileName)
    if (!(await persistCurrentExplicitly()))
      return
    if (
      autoCompileReadyRef.current
      && autoCompileRef.current
      && fileName.toLowerCase().endsWith('.tex')
    ) {
      await compileFile(resolveCompileEntry(fileName))
    }
  }, [
    clearSaveTimer,
    compileFile,
    persistCurrentExplicitly,
    resolveCompileEntry,
  ])

  const saveAfterEdit = useCallback(async (fileName: string, text: string, version: symbol) => {
    const saved = await persist(fileName, text)
    if (
      saved
      && version === editVersionRef.current
      && autoCompileReadyRef.current
      && autoCompileRef.current
      && fileName.toLowerCase().endsWith('.tex')
    ) {
      compileTimerRef.current = setTimeout(() => {
        if (version === editVersionRef.current && autoCompileRef.current && autoSaveRef.current)
          void compileFile(resolveCompileEntry(fileName))
      }, 1200)
    }
  }, [compileFile, persist, resolveCompileEntry])

  const flushAndCompile = useCallback(
    async (entryFile: string): Promise<void> => {
      if (missingRef.current.has(entryFile)) {
        toast.error(`无法读取编译入口：${entryFile}`)
        return
      }
      if (conflictsRef.current.size || missingRef.current.size) {
        setDiskEntry(entryFile)
        return
      }
      for (const fileName of timerRef.current.keys()) clearSaveTimer(fileName)
      if (!(await persistDirtyDocuments()))
        return
      await compileFile(entryFile)
    },
    [clearSaveTimer, compileFile, persistDirtyDocuments],
  )

  const documentReadsRef = useRef(new Map<string, Promise<void>>())
  const loadDocument = useCallback(async (fileName: string): Promise<void> => {
    if (documentsRef.current[fileName] && !documentsRef.current[fileName].loading)
      return
    const pending = documentReadsRef.current.get(fileName)
    if (pending)
      return pending
    updateDocument(fileName, current => ({ ...current, loading: true, error: '' }))
    const task = window.api
      .latexSourceRead(paperId, workspaceRoot, fileName)
      .then((text) => {
        diskContentsRef.current.set(getWorkspaceSourceKey(paperId, workspaceRoot, fileName), text)
        updateDocument(fileName, () => ({
          content: text,
          dirty: false,
          loading: false,
          error: '',
        }))
        runLatexAnalysis(fileName, text)
      })
      .catch((error: unknown) => updateDocument(fileName, current => ({
        ...current,
        loading: false,
        error: String((error as Error)?.message ?? error),
      })))
      .finally(() => documentReadsRef.current.delete(fileName))
    documentReadsRef.current.set(fileName, task)
    await task
  }, [
    paperId,
    runLatexAnalysis,
    updateDocument,
    workspaceRoot,
  ])

  const readsRef = useRef(new Map<string, symbol>())
  const activateOpenFile = useCallback((fileName: string): boolean => {
    const tab = openTabsRef.current.find(item => item.fileName === fileName)
    if (!tab)
      return false
    activeFileRef.current = fileName
    setActiveFile(fileName)
    if (tab.previewKind) {
      setLoading(false)
      setLoadError('')
      setOutlineRoots([])
    }
    else {
      const documentState = documentsRef.current[fileName]
      setLoading(documentState?.loading ?? false)
      setLoadError(documentState?.error ?? '')
      if (documentState && !documentState.loading)
        runLatexAnalysis(fileName, documentState.content)
      else setOutlineRoots([])
    }
    return true
  }, [runLatexAnalysis, setLoading])

  const detachFileTab = useCallback((fileName: string): void => {
    const index = openTabsRef.current.findIndex(tab => tab.fileName === fileName)
    if (index < 0)
      return
    const wasActive = activeFileRef.current === fileName
    const nextTabs = openTabsRef.current.filter(tab => tab.fileName !== fileName)
    replaceOpenTabs(nextTabs)
    if (wasActive) {
      const nextActive = nextTabs[index]?.fileName ?? nextTabs[index - 1]?.fileName ?? ''
      if (nextActive) {
        activateOpenFile(nextActive)
      }
      else {
        activeFileRef.current = ''
        setActiveFile('')
        setLoading(false)
        setLoadError('')
      }
    }
    const nextDocuments = { ...documentsRef.current }
    delete nextDocuments[fileName]
    documentsRef.current = nextDocuments
    documentStores.delete(fileName)
    const key = getWorkspaceSourceKey(paperId, workspaceRoot, fileName)
    missingRef.current.delete(fileName)
    setMissing(missingRef.current.keys().next().value ?? '')
    readsRef.current.delete(fileName)
    conflictsRef.current.delete(fileName)
    setConflictFile(conflictsRef.current.keys().next().value ?? '')
    void register(fileName, 'release')
    diskContentsRef.current.delete(key)
    if (filesPanelModeRef.current === 'search')
      setSearchRevision(value => value + 1)
    clearSaveTimer(fileName)
  }, [
    activateOpenFile,
    clearSaveTimer,
    register,
    documentStores,
    paperId,
    replaceOpenTabs,
    setLoading,
    workspaceRoot,
  ])

  const closeFileTab = useCallback(async (fileName: string): Promise<boolean> => {
    if (!(await prepareFileForTransition(fileName)))
      return false
    detachFileTab(fileName)
    return true
  }, [detachFileTab, prepareFileForTransition])

  const changingEntriesRef = useRef<Array<{ path: string, directory: boolean }>>([])
  const reconcileDocuments = useCallback(async (paths?: string[]): Promise<void> => {
    await saveQueueRef.current.catch(() => undefined)
    const targets = Object.keys(documentsRef.current).filter(name => !paths?.length || paths.includes(workspaceRoot
      ? `${workspaceRoot}/${name}`
      : name))
    await Promise.all(targets.map(async (fileName) => {
      const key = getWorkspaceSourceKey(paperId, workspaceRoot, fileName)
      const token = Symbol(fileName)
      readsRef.current.set(fileName, token)
      await documentReadsRef.current.get(fileName)
      const base = diskContentsRef.current.get(key)
      const currentRead = () => readsRef.current.get(fileName) === token && diskContentsRef.current.get(key) === base
      const changing = () => changingEntriesRef.current.some(entry => entryContainsPath(entry, fileName))
      if (!currentRead() || changing())
        return
      try {
        let disk: string
        try {
          disk = await window.api.latexSourceRead(paperId, workspaceRoot, fileName)
        }
        catch {
          // 外部编辑器可能先删除再写入，工作区自身的移动和删除由操作结果处理。
          if (!currentRead() || changing())
            return
          await new Promise(resolve => setTimeout(resolve, 250))
          if (!currentRead() || changing())
            return
          disk = await window.api.latexSourceRead(paperId, workspaceRoot, fileName)
        }
        const doc = documentsRef.current[fileName]
        if (!doc || !currentRead())
          return
        const restored = missingRef.current.delete(fileName)
        if (restored)
          setMissing(missingRef.current.keys().next().value ?? '')
        if (!restored && disk === base && !conflictsRef.current.has(fileName) && !doc.error)
          return
        const merged = doc.dirty && base !== undefined
          ? mergeDocument(base, doc.content, disk)
          : disk
        if (merged === null) {
          clearSaveTimer(fileName)
          conflictsRef.current.set(fileName, disk)
          setConflictDisk(disk)
          setConflictFile(fileName)
          return
        }
        conflictsRef.current.delete(fileName)
        setConflictFile(conflictsRef.current.keys().next().value ?? '')
        diskContentsRef.current.set(key, disk)
        updateDocument(fileName, () => ({
          content: merged,
          dirty: merged !== disk,
          loading: false,
          error: '',
        }))
        runLatexAnalysis(fileName, merged)
        if (merged !== disk && autoSaveRef.current) {
          clearSaveTimer(fileName)
          timerRef.current.set(fileName, setTimeout(() => void persist(fileName, merged), AUTOSAVE_MS))
        }
      }
      catch (error) {
        const doc = documentsRef.current[fileName]
        if (!doc || !currentRead() || changing())
          return
        if (!doc.dirty || doc.content === base) {
          if (error instanceof Error && error.message === missingLatexFileMessage(fileName)) {
            detachFileTab(fileName)
            return
          }
          logger().warn('[latex] 重读失败', error)
          toast.error(`暂时无法刷新 ${fileName}`, { id: `read-${fileName}` })
          return
        }
        logger().warn('[latex] 重读失败', error)
        if (base !== undefined && !missingRef.current.has(fileName)) {
          clearSaveTimer(fileName)
          conflictsRef.current.delete(fileName)
          setConflictFile(conflictsRef.current.keys().next().value ?? '')
          missingRef.current.add(fileName)
          setMissing(fileName)
        }
      }
    }))
  }, [
    detachFileTab,
    paperId,
    workspaceRoot,
    clearSaveTimer,
    persist,
    runLatexAnalysis,
    updateDocument,
  ])
  refreshRef.current = () => void reconcileDocuments()

  const resolveConflict = (local: boolean) => {
    const disk = conflictsRef.current.get(conflictFile)
    const doc = documentsRef.current[conflictFile]
    if (disk === undefined || !doc)
      return
    readsRef.current.delete(conflictFile)
    conflictsRef.current.delete(conflictFile)
    diskContentsRef.current.set(getWorkspaceSourceKey(paperId, workspaceRoot, conflictFile), disk)
    if (local) {
      void persist(conflictFile, doc.content, true)
    }
    else {
      updateDocument(conflictFile, () => ({ ...doc, content: disk, dirty: false }))
      runLatexAnalysis(conflictFile, disk)
    }
    setCompare(false)
    setConflictFile(conflictsRef.current.keys().next().value ?? '')
  }

  const addFileTab = useCallback((
    fileName: string,
    previewKind: LatexWorkspaceTabItem['previewKind'] = undefined,
  ): LatexWorkspaceTabItem => {
    const existing = openTabsRef.current.find(tab => tab.fileName === fileName)
    if (existing)
      return existing
    const tab = {
      fileName,
      ...(previewKind
        ? { previewKind }
        : {}),
    }
    replaceOpenTabs([...openTabsRef.current, tab])
    return tab
  }, [replaceOpenTabs])

  const reorderOpenTabs = useCallback((
    fileName: string,
    targetFileName: string,
    insertAfter: boolean,
  ): void => {
    if (fileName === targetFileName)
      return
    const nextTabs = [...openTabsRef.current]
    const fromIndex = nextTabs.findIndex(tab => tab.fileName === fileName)
    const targetIndex = nextTabs.findIndex(tab => tab.fileName === targetFileName)
    if (fromIndex < 0 || targetIndex < 0)
      return
    const [moved] = nextTabs.splice(fromIndex, 1)
    let insertIndex = targetIndex + (insertAfter ? 1 : 0)
    if (fromIndex < insertIndex)
      insertIndex--
    nextTabs.splice(insertIndex, 0, moved)
    replaceOpenTabs(nextTabs)
  }, [replaceOpenTabs])

  const selectFile = useCallback(
    async (fileName: string, shouldCompile = true): Promise<void> => {
      const entry = fileTreeRef.current.find(candidate => candidate.path === fileName)
      const previewInfo = getLatexWorkspacePreviewInfo(fileName)
      if (!entry || (!entry.editable && !previewInfo))
        return
      const selectionSequence = ++tabSelectionSequenceRef.current
      const existing = openTabsRef.current.find(tab => tab.fileName === fileName)
      if (existing) {
        const wasActive = activeFileRef.current === existing.fileName
        activateOpenFile(fileName)
        if (entry.editable && shouldCompile && !wasActive && autoCompileReadyRef.current && autoCompileRef.current && fileName.toLowerCase().endsWith('.tex')) {
          if (selectionSequence === tabSelectionSequenceRef.current)
            await compileFile(resolveCompileEntry(fileName))
        }
        return
      }
      if (entry.editable) {
        if (!await register(fileName, 'clean'))
          return
        await loadDocument(fileName)
        const documentState = documentsRef.current[fileName]
        if (documentState?.error) {
          addFileTab(fileName)
          if (selectionSequence === tabSelectionSequenceRef.current)
            activateOpenFile(fileName)
          toast.error(`读取文本失败：${documentState.error}`)
          return
        }
      }
      addFileTab(fileName, entry.editable ? undefined : previewInfo?.kind)
      if (entry.editable && selectionSequence === tabSelectionSequenceRef.current)
        window.api.emit('reader-page-ready', {})
      if (selectionSequence === tabSelectionSequenceRef.current)
        activateOpenFile(fileName)
      // 选择已被后续点击取代时不再发起编译，避免旧文件结果覆盖当前预览
      if (selectionSequence === tabSelectionSequenceRef.current && entry.editable && shouldCompile && autoCompileReadyRef.current && autoCompileRef.current && fileName.toLowerCase().endsWith('.tex'))
        await compileFile(resolveCompileEntry(fileName))
    },
    [
      activateOpenFile,
      addFileTab,
      compileFile,
      loadDocument,
      register,
      resolveCompileEntry,
    ],
  )

  const navigateToDiagnostic = async (entry: LatexCompileLogLine): Promise<void> => {
    if (!entry.fileName || !entry.lineNumber)
      return
    await selectFile(entry.fileName, false)
    if (activeFileRef.current !== entry.fileName)
      return
    setNavigationTarget({
      fileName: entry.fileName,
      lineNumber: entry.lineNumber,
      columnNumber: entry.columnNumber ?? 1,
      requestId: ++navigationSequenceRef.current,
    })
  }

  const handleSynctexEdit = useCallback(async (point: PdfPreviewSynctexPoint): Promise<void> => {
    const entryFile = compileViewStore.getState().compiledFile
    if (!entryFile)
      return
    let result: LatexSynctexEditResult
    try {
      result = await window.api.latexPreviewSynctexEdit(
        paperId,
        workspaceRoot,
        entryFile,
        point.pageNumber,
        point.x,
        point.y,
      )
    }
    catch (e) {
      const message = String((e as Error)?.message ?? e)
      logger().error(`[latex] 预览反查失败: ${message}`)
      toast.error(message)
      return
    }
    if (result.status === 'missing') {
      toast.error('请重新编译后再试')
      return
    }
    if (result.status === 'unmapped') {
      toast.error('该区域无对应源码')
      return
    }
    await selectFile(result.fileName, false)
    if (activeFileRef.current !== result.fileName)
      return
    setNavigationTarget({
      fileName: result.fileName,
      lineNumber: Math.max(result.lineNumber, 1),
      columnNumber: Math.max(result.columnNumber, 1),
      requestId: ++navigationSequenceRef.current,
    })
  }, [
    compileViewStore,
    paperId,
    selectFile,
    workspaceRoot,
  ])

  const refreshWorkspaceFiles = useCallback(async (): Promise<LatexWorkspaceEntry[]> => {
    const next = await window.api.latexWorkspaceFiles(paperId, workspaceRoot)
    fileTreeRef.current = next
    setFiles(next)
    return next
  }, [paperId, workspaceRoot])

  // 外部新增/改名/删除文件后刷新树并重建索引（附件目允许用户自由组织）
  useEffect(() => {
    const off = window.api.on('attachments-changed', ({ payload }) => {
      if (!payload?.paperId || payload.paperId === paperId) {
        const prefix = workspaceRoot
          ? `${workspaceRoot}/`
          : ''
        const moves = new Map(payload?.moves?.filter(({ from, to }) => from.startsWith(prefix) && to.startsWith(prefix)).map(({ from, to }) => [
          from.slice(prefix.length),
          to.slice(prefix.length),
        ]))
        if (!moves.size)
          void reconcileDocuments(payload?.fileNames)
        if (openTabsRef.current.some(tab => tab.previewKind && (!payload?.fileNames?.length || payload.fileNames.includes(workspaceRoot
          ? `${workspaceRoot}/${tab.fileName}`
          : tab.fileName)))) {
          setAssetPreviewRevision(value => value + 1)
        }
        void refreshWorkspaceFiles().then(async (tree) => {
          if (moves.size) {
            await remapRef.current((name) => {
              const to = moves.get(name)
              return to && tree.some(item => item.path === to) && (!openFilesRef.current.includes(to) || moves.has(to))
                ? to
                : name
            }, tree)
            await reconcileDocuments(payload?.fileNames)
          }
          await scanWorkspaceIndex()
        }).catch((error: unknown) => {
          logger().error('[latex] 刷新附件索引失败', error)
        })
      }
    })
    const onFocus = (): void => {
      void reconcileDocuments()
      void refreshWorkspaceFiles().catch(error => logger().error('[latex] 刷新文件树失败', error))
    }
    window.addEventListener('focus', onFocus)
    return () => {
      off()
      window.removeEventListener('focus', onFocus)
    }
  }, [
    paperId,
    refreshWorkspaceFiles,
    scanWorkspaceIndex,
    reconcileDocuments,
    workspaceRoot,
  ])

  const closeFileTabs = useCallback(async (
    fileNames: string[],
    activateAfterClose?: string,
  ): Promise<void> => {
    for (const fileName of fileNames) {
      if (!(await closeFileTab(fileName)))
        return
    }
    if (activateAfterClose && activeFileRef.current !== activateAfterClose)
      activateOpenFile(activateAfterClose)
  }, [activateOpenFile, closeFileTab])

  const createWorkspaceEntry = async (
    fileKind: 'file' | 'directory',
    targetDirectory: string,
    name: string,
  ): Promise<boolean> => {
    if (!name.trim() || fileOperationBusy)
      return false
    setFileOperationBusy(true)
    try {
      const result = await window.api.latexWorkspaceCreate(
        paperId,
        workspaceRoot,
        targetDirectory,
        fileKind,
        name.trim(),
      )
      const tree = await refreshWorkspaceFiles()
      void scanWorkspaceIndex()
      if (fileKind === 'file' && documentsRef.current[result.path]) {
        await reconcileDocuments([
          workspaceRoot
            ? `${workspaceRoot}/${result.path}`
            : result.path,
        ])
      }
      toast.success(fileKind === 'file'
        ? '文件已创建'
        : '文件夹已创建')
      if (
        fileKind === 'file'
        && tree.some(entry => entry.path === result.path && entry.editable)
      ) {
        await selectFile(result.path, false)
      }
      return true
    }
    catch (e) {
      const message = String((e as Error)?.message ?? e)
      logger().error(`[latex] 文件操作失败: ${message}`)
      toast.error(`文件操作失败：${message}`)
      return false
    }
    finally {
      setFileOperationBusy(false)
    }
  }

  const remapOpenFileTabs = async (
    transformPath: (path: string) => string,
    tree: LatexWorkspaceEntry[],
  ): Promise<void> => {
    const currentPath = activeFileRef.current
    const currentIndex = openTabsRef.current.findIndex(tab => tab.fileName === currentPath)
    const nextDocuments = { ...documentsRef.current }
    const moved = new Map<string, string>()
    const bases = new Map(diskContentsRef.current)
    const conflicts = new Map(conflictsRef.current)
    const missingPaths = new Set(missingRef.current)
    for (const tab of openTabsRef.current) {
      const from = tab.fileName
      const to = transformPath(from)
      if (from === to)
        continue
      moved.set(from, to)
      delete nextDocuments[from]
      diskContentsRef.current.delete(getWorkspaceSourceKey(paperId, workspaceRoot, from))
      conflictsRef.current.delete(from)
      missingRef.current.delete(from)
      if (!tab.previewKind)
        void register(from, 'release')
    }
    moveLatexModel(moved)
    const nextTabs: LatexWorkspaceTabItem[] = []
    const reloadPaths: string[] = []
    for (const tab of openTabsRef.current) {
      const oldPath = tab.fileName
      const nextPath = transformPath(oldPath)
      if (nextPath === oldPath) {
        nextTabs.push(tab)
        continue
      }
      const nextEntry = tree.find(entry => entry.path === nextPath)
      const nextPreviewInfo = nextEntry
        ? getLatexWorkspacePreviewInfo(nextEntry.path)
        : null
      if (tab.previewKind) {
        if (nextPreviewInfo)
          nextTabs.push({ fileName: nextPath, previewKind: nextPreviewInfo.kind })
        continue
      }
      if (!nextEntry?.editable)
        continue
      const documentState = documentsRef.current[oldPath]
      if (documentState) {
        const oldKey = getWorkspaceSourceKey(paperId, workspaceRoot, oldPath)
        const base = bases.get(oldKey)
        if (base !== undefined)
          diskContentsRef.current.set(getWorkspaceSourceKey(paperId, workspaceRoot, nextPath), base)
        if (missingPaths.has(oldPath))
          missingRef.current.add(nextPath)
        readsRef.current.delete(oldPath)
        clearSaveTimer(oldPath)
        const conflict = conflicts.get(oldPath)
        if (conflict !== undefined) {
          conflictsRef.current.set(nextPath, conflict)
          setConflictFile(nextPath)
        }
        void register(nextPath, documentState.dirty ? 'dirty' : 'clean')
        nextDocuments[nextPath] = documentState
      }
      nextTabs.push({ fileName: nextPath })
      reloadPaths.push(nextPath)
    }
    setMissing(missingRef.current.keys().next().value ?? '')
    documentsRef.current = nextDocuments
    const nextDocumentPaths = new Set(Object.keys(nextDocuments))
    for (const fileName of documentStores.keys()) {
      if (!nextDocumentPaths.has(fileName))
        documentStores.delete(fileName)
    }
    for (const [fileName, document] of Object.entries(nextDocuments)) {
      getDocumentStore(fileName).setState(document, true)
    }
    replaceOpenTabs(nextTabs)
    if (currentPath) {
      const mappedCurrent = transformPath(currentPath)
      const nextActive = nextTabs.some(tab => tab.fileName === mappedCurrent)
        ? mappedCurrent
        : nextTabs[currentIndex]?.fileName ?? nextTabs[currentIndex - 1]?.fileName ?? ''
      if (nextActive) {
        activateOpenFile(nextActive)
      }
      else {
        activeFileRef.current = ''
        setActiveFile('')
        setLoading(false)
        setLoadError('')
      }
    }
    if (reloadPaths.length) {
      await reconcileDocuments(reloadPaths.map(name => workspaceRoot
        ? `${workspaceRoot}/${name}`
        : name))
      for (const name of reloadPaths) {
        const doc = documentsRef.current[name]
        if (doc?.dirty && autoSaveRef.current && !conflictsRef.current.has(name))
          void persist(name, doc.content)
      }
    }
  }
  remapRef.current = remapOpenFileTabs

  const renameWorkspaceEntry = async (
    path: string,
    newName: string,
  ): Promise<boolean> => {
    if (fileOperationBusy || !newName.trim())
      return false
    const isDirectory = fileTreeRef.current.some(
      entry => entry.path === path && entry.directory,
    )
    setFileOperationBusy(true)
    try {
      await saveQueueRef.current.catch(() => undefined)
      changingEntriesRef.current = [
        { path, directory: isDirectory },
      ]
      const result = await window.api.latexWorkspaceRename(
        paperId,
        workspaceRoot,
        path,
        newName.trim(),
      )
      if ('error' in result)
        throw new Error(result.error)
      const tree = await refreshWorkspaceFiles()
      if (fileClipboard) {
        setFileClipboard({
          ...fileClipboard,
          paths: fileClipboard.paths.map(clipboardPath => remapPathUnderEntry(clipboardPath, path, result.path)),
        })
      }
      await remapOpenFileTabs(
        fileName =>
          fileName === path || (isDirectory && fileName.startsWith(`${path}/`))
            ? `${result.path}${fileName.slice(path.length)}`
            : fileName,
        tree,
      )
      void scanWorkspaceIndex()
      const compiled = compileViewStore.getState().compiledFile
      if (compiled && (compiled === path || (isDirectory && compiled.startsWith(`${path}/`)))) {
        compileViewStore.setState({ compiledFile: `${result.path}${compiled.slice(path.length)}` })
      }
      if (result.warning)
        toast(`名称已更新，但部分附件任务路径未更新：${result.warning}`)
      else toast.success('名称已更新')
      return true
    }
    catch (e) {
      const message = String((e as Error)?.message ?? e)
      logger().error(`[latex] 文件重命名失败: ${message}`)
      toast.error(`重命名失败：${message}`)
      return false
    }
    finally {
      changingEntriesRef.current = []
      setFileOperationBusy(false)
    }
  }

  const setWorkspaceClipboard = (paths: string[], mode: 'copy' | 'cut'): void => {
    if (fileOperationBusy)
      return
    const normalizedPaths = normalizeBatchPaths(paths, fileTreeRef.current)
    if (normalizedPaths.length === 0)
      return
    setFileClipboard({ paths: normalizedPaths, mode })
    toast.success(mode === 'cut'
      ? `已剪切 ${normalizedPaths.length} 项，可选择目标文件夹后粘贴`
      : `已复制 ${normalizedPaths.length} 项，可选择目标文件夹后粘贴`)
  }

  const reportWorkspaceBatch = (
    operation: LatexWorkspaceBatchOperation,
    result: LatexWorkspaceBatchResult,
    unchangedCount = 0,
  ): void => {
    const verb = operation === 'copy'
      ? '复制'
      : operation === 'move'
        ? '移动'
        : '删除'
    const succeeded = result.results.filter(item => item.ok)
    const failed = result.results.filter(item => !item.ok)
    if (operation === 'move' && unchangedCount > 0) {
      toast(`移动结果：成功 ${succeeded.length} 项，原地跳过 ${unchangedCount} 项，失败 ${failed.length} 项`)
    }
    else if (succeeded.length > 0) {
      toast.success(`${verb}完成：成功 ${succeeded.length} 项，失败 ${failed.length} 项`)
    }
    for (const item of failed) {
      logger().error(`[latex] ${verb}失败：${item.sourcePath}: ${item.error}`)
      toast.error(`${verb}失败：${item.sourcePath}（${item.error}）`)
    }
    for (const item of succeeded) {
      if (item.warning)
        toast(`${verb}完成，但部分附件任务路径未更新：${item.warning}`)
    }
  }

  const prepareBatchEntries = async (entries: Array<{ path: string, directory: boolean }>): Promise<boolean> => {
    const affected = openFilesRef.current.filter(fileName => entries.some(entry => entryContainsPath(entry, fileName)))
    return prepareFilesForTransition(affected)
  }

  const updateClipboardAfterMove = (
    movedEntries: Array<{ sourcePath: string, path: string }>,
    consumedClipboardPaths?: string[],
  ): void => {
    if (!fileClipboard)
      return
    if (consumedClipboardPaths) {
      const consumed = new Set(consumedClipboardPaths)
      const remaining = fileClipboard.paths.filter(path => !consumed.has(path))
      setFileClipboard(remaining.length > 0
        ? { ...fileClipboard, paths: remaining }
        : null)
      return
    }
    setFileClipboard({
      ...fileClipboard,
      paths: fileClipboard.paths.map((clipboardPath) => {
        let nextPath = clipboardPath
        for (const moved of movedEntries)
          nextPath = remapPathUnderEntry(nextPath, moved.sourcePath, moved.path)
        return nextPath
      }),
    })
  }

  const runWorkspaceBatch = async (
    operation: LatexWorkspaceBatchOperation,
    sourcePaths: string[],
    targetDirectory = '',
    consumedClipboardPaths?: string[],
  ): Promise<void> => {
    if (fileOperationBusy)
      return
    const selectedEntries = normalizeBatchPaths(sourcePaths, fileTreeRef.current)
      .map(path => fileTreeRef.current.find(entry => entry.path === path))
      .filter((entry): entry is LatexWorkspaceEntry => Boolean(entry))
      .map(entry => ({ path: entry.path, directory: entry.directory }))
    if (selectedEntries.length === 0)
      return
    const unchangedEntries = operation === 'move'
      ? selectedEntries.filter(entry => parentWorkspacePath(entry.path) === targetDirectory)
      : []
    const unchangedPaths = new Set(unchangedEntries.map(entry => entry.path))
    const entries = selectedEntries.filter(entry => !unchangedPaths.has(entry.path))
    if (entries.length === 0)
      return

    setFileOperationBusy(true)
    try {
      if (operation === 'move')
        await saveQueueRef.current.catch(() => undefined)
      if (operation !== 'copy' && operation !== 'move' && !(await prepareBatchEntries(entries)))
        return
      if (operation !== 'copy' && compileViewStore.getState().compileState === 'compiling') {
        compileSequenceRef.current += 1
        await window.api.latexCompileCancel(paperId, workspaceRoot)
        compileViewStore.setState({ compileState: 'idle' })
      }
      if (operation !== 'copy')
        changingEntriesRef.current = entries
      const result = await window.api.latexWorkspaceBatch(
        paperId,
        workspaceRoot,
        operation,
        entries.map(entry => entry.path),
        targetDirectory,
      )
      const succeeded = result.results.filter(item => item.ok)
      if (succeeded.length > 0) {
        const deletedEntries = operation === 'delete'
          ? entries.filter(entry => succeeded.some(item => item.sourcePath === entry.path))
          : []
        for (const fileName of openFilesRef.current) {
          if (deletedEntries.some(entry => entryContainsPath(entry, fileName)))
            detachFileTab(fileName)
        }
        const treeBefore = fileTreeRef.current
        const tree = await refreshWorkspaceFiles()
        void scanWorkspaceIndex()
        if (operation === 'move') {
          const movedEntries = succeeded
            .filter((item): item is typeof item & { path: string } => item.ok && Boolean(item.path) && item.path !== item.sourcePath)
            .map(item => ({ sourcePath: item.sourcePath, path: item.path }))
          for (const moved of movedEntries) {
            const source = entries.find(entry => entry.path === moved.sourcePath)
            await remapOpenFileTabs(
              (fileName) => {
                if (source?.directory)
                  return remapPathUnderEntry(fileName, moved.sourcePath, moved.path)
                if (fileName === moved.sourcePath)
                  return moved.path
                return fileName
              },
              tree,
            )
          }
          let consumed: string[] | undefined
          if (consumedClipboardPaths) {
            consumed = succeeded
              .filter(item => consumedClipboardPaths.includes(item.sourcePath))
              .map(item => item.sourcePath)
          }
          updateClipboardAfterMove(movedEntries, consumed)
          if (movedEntries.length > 0) {
            compileViewStore.setState({
              compiledFile: '',
              previewVersion: 0,
              compileLog: '',
              logLines: [],
              compileState: 'idle',
            })
          }
        }
        else if (operation === 'delete') {
          for (const entry of treeBefore) {
            if (!entry.directory
              && /\.(?:tex|bib)$/i.test(entry.path)
              && deletedEntries.some(deleted => entryContainsPath(deleted, entry.path))) {
              removeLatexFileIndex(entry.path)
            }
          }
          if (fileClipboard) {
            const remaining = fileClipboard.paths.filter(path =>
              !deletedEntries.some(entry => entryContainsPath(entry, path)),
            )
            setFileClipboard(remaining.length > 0
              ? { ...fileClipboard, paths: remaining }
              : null)
          }
          const compiled = compileViewStore.getState().compiledFile
          if (deletedEntries.some(entry => entryContainsPath(entry, compiled))) {
            compileViewStore.setState({ compiledFile: '', previewVersion: 0 })
          }
          setDeleteTarget(null)
        }
      }
      reportWorkspaceBatch(operation, result, unchangedEntries.length)
    }
    catch (error) {
      const message = String((error as Error)?.message ?? error)
      const verb = operation === 'copy'
        ? '复制'
        : operation === 'move'
          ? '移动'
          : '删除'
      logger().error(`[latex] 批量${verb}失败：${message}`)
      toast.error(`批量${verb}失败：${message}`)
    }
    finally {
      changingEntriesRef.current = []
      setFileOperationBusy(false)
    }
  }

  const pasteWorkspaceEntries = async (targetDirectory: string): Promise<void> => {
    const clipboard = fileClipboard
    if (!clipboard)
      return
    await runWorkspaceBatch(
      clipboard.mode === 'cut'
        ? 'move'
        : 'copy',
      clipboard.paths,
      targetDirectory,
      clipboard.mode === 'cut'
        ? clipboard.paths
        : undefined,
    )
  }

  const reportImportResult = (result: LatexImportResult): void => {
    if (result.imported.length > 0) {
      toast.success(`已导入 ${result.imported.length} 个文件或文件夹`)
    }
    if (result.skipped.length > 0) {
      const first = result.skipped[0]
      toast.error(
        `有 ${result.skipped.length} 个条目未导入：${first.path}（${first.reason}）`,
      )
    }
    else if (result.imported.length === 0) {
      toast.error('没有可导入的文件或文件夹')
    }
  }

  const importWorkspaceEntries = async (
    entries: LatexImportEntry[],
    targetDirectory: string,
    resolution?: LatexImportResolution,
  ): Promise<string[]> => {
    if (fileOperationBusy || pendingImport || entries.length === 0)
      return []
    setFileOperationBusy(true)
    try {
      const result = await window.api.latexWorkspaceImport(
        paperId,
        workspaceRoot,
        targetDirectory,
        entries,
        resolution,
      )
      if (result.requiresResolution) {
        setPendingImport({ entries, targetDirectory, conflicts: result.conflicts })
        return []
      }
      await refreshWorkspaceFiles()
      void scanWorkspaceIndex()
      reportImportResult(result)
      return result.imported
    }
    catch (e) {
      const message = String((e as Error)?.message ?? e)
      logger().error(`[latex] 外部文件导入失败: ${message}`)
      toast.error(`导入失败：${message}`)
      return []
    }
    finally {
      setFileOperationBusy(false)
    }
  }

  const resolvePendingImport = async (
    resolution: LatexImportResolution,
  ): Promise<void> => {
    const pending = pendingImport
    if (!pending || fileOperationBusy)
      return
    setFileOperationBusy(true)
    const overwrittenFiles = resolution === 'overwrite'
      ? pending.conflicts.filter(fileName => openFilesRef.current.includes(fileName))
      : []
    const overwrittenSourceFiles = overwrittenFiles.filter(fileName =>
      fileTreeRef.current.some(entry => entry.path === fileName && entry.editable),
    )
    const overwrittenPreviewFiles = overwrittenFiles.filter(fileName =>
      getLatexWorkspacePreviewInfo(fileName) !== null,
    )
    try {
      if (!(await prepareFilesForTransition(overwrittenFiles)))
        return
      const result = await window.api.latexWorkspaceImport(
        paperId,
        workspaceRoot,
        pending.targetDirectory,
        pending.entries,
        resolution,
      )
      if (result.requiresResolution) {
        setPendingImport({ ...pending, conflicts: result.conflicts })
        return
      }
      await refreshWorkspaceFiles()
      void scanWorkspaceIndex()
      await Promise.all(overwrittenSourceFiles.filter(fileName => result.imported.includes(fileName)).map(async (fileName) => {
        try {
          const importedContent = await window.api.latexSourceRead(paperId, workspaceRoot, fileName)
          if (documentsRef.current[fileName]?.dirty)
            return
          diskContentsRef.current.set(getWorkspaceSourceKey(paperId, workspaceRoot, fileName), importedContent)
          updateDocument(fileName, () => ({
            content: importedContent,
            dirty: false,
            loading: false,
            error: '',
          }))
        }
        catch (error) {
          updateDocument(fileName, current => ({
            ...current,
            loading: false,
            error: String((error as Error)?.message ?? error),
          }))
        }
      }))
      if (overwrittenPreviewFiles.some(fileName => result.imported.includes(fileName))) {
        setAssetPreviewRevision(revision => revision + 1)
      }
      setPendingImport(null)
      reportImportResult(result)
    }
    catch (e) {
      const message = String((e as Error)?.message ?? e)
      logger().error(`[latex] 外部文件导入失败: ${message}`)
      toast.error(`导入失败：${message}`)
    }
    finally {
      setFileOperationBusy(false)
    }
  }

  const cancelPendingImport = (): void => {
    if (fileOperationBusy)
      return
    setPendingImport(null)
  }

  const confirmDeleteEntries = async (): Promise<void> => {
    const target = deleteTarget
    if (!target || fileOperationBusy)
      return
    await runWorkspaceBatch('delete', target.map(entry => entry.path))
  }

  useEffect(() => {
    const timers = timerRef.current
    const analysisTimers = analysisTimersRef.current
    let alive = true
    void window.api
      .latexWorkspaceFiles(paperId, workspaceRoot)
      .then((tree) => {
        if (!alive)
          return
        fileTreeRef.current = tree
        setFiles(tree)
        void scanWorkspaceIndex()
        const hasSourceFile = tree.some(entry => entry.path === initialFile && entry.editable)
          || tree.some(entry => entry.path === 'main.tex' && entry.editable)
        setWorkspaceLoad({
          paperId,
          workspaceRoot,
          initialFile,
          filesLoaded: true,
          loading: hasSourceFile,
        })
        if (!hasSourceFile) {
          setLoadError(`找不到初始 LaTeX 文件：${initialFile || DEFAULT_MAIN_ENTRY_FILE}。可在文件树中新建或恢复。`)
        }
      })
      .catch((e) => {
        if (!alive)
          return
        setLoadError(String((e as Error)?.message ?? e))
        setWorkspaceLoad({
          paperId,
          workspaceRoot,
          initialFile,
          filesLoaded: true,
          loading: false,
        })
      })
    return () => {
      alive = false
      editVersionRef.current = null
      clearTimeout(compileTimerRef.current)
      compileSequenceRef.current++
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      for (const timer of analysisTimers.values()) clearTimeout(timer)
      analysisTimers.clear()
      if (autoSaveRef.current)
        void persistDirtyDocuments()
      void window.api.latexCompileCancel(paperId, workspaceRoot)
    }
  }, [
    initialFile,
    paperId,
    persistDirtyDocuments,
    scanWorkspaceIndex,
    workspaceRoot,
  ])

  const initialSourceFile = useMemo(() => {
    if (files.some(entry => entry.path === initialFile && entry.editable))
      return initialFile
    return files.find(entry => entry.path === 'main.tex' && entry.editable)?.path ?? ''
  }, [files, initialFile])

  useEffect(() => {
    if (!filesLoaded || initialTabsOpenedRef.current)
      return
    initialTabsOpenedRef.current = true
    void (async () => {
      if (initialSourceFile) {
        const initialTask = selectFile(initialSourceFile, false)
        const initialSequence = tabSelectionSequenceRef.current
        await initialTask
        // 保留期内重新打开：按解析出的编译入口尝试复用已有预览，缺失时保持未编译态等待用户编译
        const previewEntry = resolveCompileEntry(initialSourceFile)
        if (previewEntry) {
          try {
            await window.api.latexPreviewRead(paperId, workspaceRoot, previewEntry)
            compileViewStore.setState({
              compiledFile: previewEntry,
              previewVersion: 1,
              compileState: 'idle',
            })
          }
          catch {
            /* 预览已过期或被清理，等待本次编译 */
          }
        }
        const pendingFile = pendingOpenFileRef.current
        if (pendingFile && pendingFile !== initialSourceFile) {
          pendingOpenFileRef.current = ''
          if (tabSelectionSequenceRef.current === initialSequence)
            await selectFile(pendingFile)
        }
        else if (pendingFile) {
          pendingOpenFileRef.current = ''
        }
        return
      }
      else {
        activeFileRef.current = ''
        setActiveFile('')
        setLoading(false)
      }
      const pendingFile = pendingOpenFileRef.current
      if (pendingFile) {
        pendingOpenFileRef.current = ''
        if (tabSelectionSequenceRef.current === 0)
          await selectFile(pendingFile)
      }
    })()
  }, [
    filesLoaded,
    initialSourceFile,
    paperId,
    resolveCompileEntry,
    selectFile,
    setLoading,
    workspaceRoot,
    compileViewStore,
  ])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let pending = ''
    let sequence = -1
    const offCompile = window.api.on('latex-compile-output', (event) => {
      const item = event.payload
      if (
        item.paperId !== paperId
        || item.workspaceRoot !== workspaceRoot
        || !item.text
      ) {
        return
      }
      if (sequence !== compileSequenceRef.current) {
        pending = ''
        sequence = compileSequenceRef.current
      }
      pending = (pending + item.text).slice(-MAX_LOG_LENGTH)
      timer ??= setTimeout(() => {
        timer = undefined
        const current = compileViewStore.getState()
        if (sequence === compileSequenceRef.current && current.compileState === 'compiling')
          updateCompileLog((current.compileLog + pending).slice(-MAX_LOG_LENGTH))
        pending = ''
      }, 100)
    })
    const onVisibilityChange = () => {
      if (autoSaveRef.current && document.visibilityState === 'hidden')
        void persistDirtyDocuments()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      clearTimeout(timer)
      offCompile()
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [
    compileViewStore,
    paperId,
    persistDirtyDocuments,
    updateCompileLog,
    workspaceRoot,
  ])

  useEffect(() => {
    const off = window.api.on('latex-open-file', (event) => {
      const fileName = event.payload.fileName
      if (!fileName)
        return
      void (async () => {
        let entry = fileTreeRef.current.find(candidate => candidate.path === fileName)
        if (!entry) {
          // 外部新增的文件可能尚未进树：先刷新再定位
          await refreshWorkspaceFiles()
          entry = fileTreeRef.current.find(candidate => candidate.path === fileName)
        }
        if (!entry && !filesLoaded) {
          pendingOpenFileRef.current = fileName
          return
        }
        if (!entry || (!entry.editable && !getLatexWorkspacePreviewInfo(fileName)))
          return
        if (filesLoaded)
          await selectFile(fileName)
        else pendingOpenFileRef.current = fileName
      })()
    })
    return off
  }, [filesLoaded, refreshWorkspaceFiles, selectFile])

  useEffect(() => {
    const off = window.api.on('latex-close-request', (event) => {
      const requestId = event.payload.requestId
      if (!requestId)
        return
      const respond = (action: DirtyDecision) =>
        window.api.emit('latex-close-response', { requestId, action })
      void (async () => {
        const dirtyFiles = Object.keys(documentsRef.current).filter(
          fileName => documentsRef.current[fileName].dirty,
        )
        if (dirtyFiles.length === 0) {
          respond('discard')
          return
        }
        if (autoCompileReadyRef.current && autoSaveRef.current && !conflictsRef.current.size && !missingRef.current.size) {
          respond(await persistDirtyDocuments()
            ? 'save'
            : 'cancel')
          return
        }
        let aggregate: DirtyDecision = 'save'
        for (const fileName of dirtyFiles) {
          const decision = await requestDirtyDecision(fileName)
          if (decision === 'cancel') {
            aggregate = 'cancel'
            break
          }
          if (decision === 'discard')
            aggregate = 'discard'
        }
        respond(aggregate)
      })()
    })
    window.api.emit('latex-workspace-ready', { paperId, workspaceRoot })
    return off
  }, [
    paperId,
    persistDirtyDocuments,
    requestDirtyDecision,
    workspaceRoot,
  ])

  const onChange = useCallback((fileName: string, next: string): void => {
    if (!overleafSyncRunStore.getState().edited)
      overleafSyncRunStore.setState({ edited: true })
    updateDocument(fileName, current => ({
      ...current,
      content: next,
      dirty: true,
      error: '',
    }))
    clearSaveTimer(fileName)
    const version = Symbol(fileName)
    if (fileName.toLowerCase().endsWith('.tex'))
      editVersionRef.current = version
    scheduleLatexAnalysis(fileName, next)
    if (!autoSaveRef.current)
      return
    timerRef.current.set(fileName, setTimeout(() => {
      timerRef.current.delete(fileName)
      void saveAfterEdit(fileName, next, version)
    }, AUTOSAVE_MS))
  }, [
    clearSaveTimer,
    overleafSyncRunStore,
    saveAfterEdit,
    scheduleLatexAnalysis,
    updateDocument,
  ])

  const searchFileNames = useMemo(() => files
    .filter(entry => !entry.directory && entry.editable && isLatexSourceFile(entry.path))
    .map(entry => entry.path), [files])

  const getSearchBuffer = useCallback((fileName: string): string | undefined => {
    const documentState = documentsRef.current[fileName]
    if (documentState && !documentState.loading && !documentState.error)
      return documentState.content
    return undefined
  }, [])

  const readSearchFile = useCallback(async (fileName: string): Promise<string> => {
    return window.api.latexSourceRead(paperId, workspaceRoot, fileName)
  }, [paperId, workspaceRoot])

  const applySearchChanges = useCallback(async (changes: LatexSearchChange[]) => {
    const workspace = `${paperId}\0${workspaceRoot}`
    const applied: LatexSearchChange[] = []
    const failed: string[] = []
    const warnings: string[] = []
    for (const change of changes) {
      const { fileName, before, after } = change
      const task = saveQueueRef.current.catch(() => undefined).then(async () => {
        if (searchWorkspaceRef.current !== workspace)
          throw new Error('工作区已切换')
        const key = getWorkspaceSourceKey(paperId, workspaceRoot, fileName)
        const documentState = documentsRef.current[fileName]
        if (documentState) {
          if (documentState.loading || documentState.error || documentState.content !== before)
            throw new Error('编辑内容已变化')
          const diskText = await window.api.latexSourceRead(paperId, workspaceRoot, fileName)
          const latest = documentsRef.current[fileName]
          const expected = diskContentsRef.current.get(key)
          if (searchWorkspaceRef.current !== workspace || !latest || latest.loading || latest.content !== before
            || (expected !== undefined && expected !== diskText)
            || (expected === undefined && !latest.dirty && diskText !== before)) {
            throw new Error('文件内容已变化')
          }
          diskContentsRef.current.set(key, diskText)
          onChange(fileName, after)
          return
        }
        await window.api.latexSourceSave(paperId, workspaceRoot, fileName, after, before)
        if (searchWorkspaceRef.current !== workspace) {
          warnings.push(fileName)
          return
        }
        const opened = documentsRef.current[fileName]
        if (opened) {
          diskContentsRef.current.set(key, after)
          if (!opened.dirty && !opened.loading && opened.content === before) {
            updateDocument(fileName, current => ({ ...current, content: after, dirty: false }))
            scheduleLatexAnalysis(fileName, after)
          }
          else {
            warnings.push(fileName)
          }
        }
        else if (/\.(?:tex|bib)$/i.test(fileName)) {
          try {
            updateLatexFileIndex(fileName, after)
          }
          catch (error) {
            logger().warn(`[latex] 替换后更新索引失败 ${fileName}: ${String((error as Error)?.message ?? error)}`)
          }
        }
      })
      saveQueueRef.current = task.catch(() => undefined)
      try {
        await task
        applied.push(change)
      }
      catch (error) {
        failed.push(fileName)
        logger().warn(`[latex] 工作区替换失败 ${fileName}: ${String((error as Error)?.message ?? error)}`)
      }
    }
    return { applied, failed, warnings }
  }, [
    onChange,
    paperId,
    scheduleLatexAnalysis,
    updateDocument,
    workspaceRoot,
  ])

  const runSearchReplace = useCallback(async (changes: LatexSearchChange[], global: boolean): Promise<void> => {
    if (searchBusyRef.current)
      return
    searchBusyRef.current = true
    setSearchBusy(true)
    const workspace = `${paperId}\0${workspaceRoot}`
    try {
      const { applied, failed, warnings } = await applySearchChanges(changes)
      if (searchWorkspaceRef.current !== workspace)
        return
      if (global && applied.length) {
        setSearchUndo({ workspace, changes: applied })
      }
      if (failed.length || warnings.length) {
        toast.error(`已替换 ${applied.length} 个文件，${failed.length} 个失败${
          warnings.length
            ? `，打开期间发生修改：${warnings.join('、')}`
            : ''
        }${failed.length
          ? `：${failed.join('、')}`
          : ''}`)
      }
      else if (applied.length) {
        toast.success(`已替换 ${applied.length} 个文件`)
      }
    }
    finally {
      searchBusyRef.current = false
      setSearchBusy(false)
    }
  }, [applySearchChanges, paperId, workspaceRoot])

  const undoSearchReplace = useCallback(async (): Promise<void> => {
    if (searchBusyRef.current || !searchUndo || !searchUndo.changes.length)
      return
    searchBusyRef.current = true
    setSearchBusy(true)
    const workspace = `${paperId}\0${workspaceRoot}`
    try {
      if (searchUndo.workspace !== workspace)
        return
      const previous = searchUndo.changes
      const inverse = previous.map(change => ({
        fileName: change.fileName,
        before: change.after,
        after: change.before,
      }))
      const { applied, failed, warnings } = await applySearchChanges(inverse)
      if (searchWorkspaceRef.current !== workspace)
        return
      const restored = new Set(applied.map(change => change.fileName))
      const remaining = previous.filter(change => !restored.has(change.fileName))
      setSearchUndo(remaining.length
        ? { workspace, changes: remaining }
        : null)
      if (failed.length || warnings.length) {
        toast.error(`已撤销 ${applied.length} 个文件${
          failed.length
            ? `，内容变化或读取失败：${failed.join('、')}`
            : ''
        }${warnings.length
          ? `，打开期间发生修改：${warnings.join('、')}`
          : ''}`)
      }
      else {
        toast.success(`已撤销 ${applied.length} 个文件`)
      }
    }
    finally {
      searchBusyRef.current = false
      setSearchBusy(false)
    }
  }, [
    applySearchChanges,
    paperId,
    searchUndo,
    workspaceRoot,
  ])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void saveCurrent()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [saveCurrent])

  const manualEntry = resolveCompileEntry(activeFile)

  const savePreview = async (destination: 'attachment' | 'disk') => {
    try {
      const compiledFile = compileViewStore.getState().compiledFile
      if (destination === 'disk') {
        const name = await window.api.latexPreviewSaveAs(paperId, workspaceRoot, compiledFile)
        if (name)
          toast.success(`已保存 PDF：${name}`)
        return
      }
      const result = await window.api.latexPreviewSave(
        paperId,
        workspaceRoot,
        compiledFile,
      )
      toast.success(`已保存到附件：${result.fileName}`)
    }
    catch (e) {
      const message = String((e as Error)?.message ?? e)
      logger().error(`[latex] 保存预览 PDF 失败: ${message}`)
      toast.error(`保存 PDF 失败：${message}`)
    }
  }

  const cancelCompile = () => {
    compileSequenceRef.current++
    compileViewStore.setState({ compileState: 'idle' })
    void window.api.latexCompileCancel(paperId, workspaceRoot)
  }

  const expandSidebar = useCallback(() => {
    if (focused)
      switchMode('writing')
    const track = workspaceGridRef.current?.getTrackById('column', 'files')
    if (track?.isCollapsed()) {
      track.expand()
      setFilesCollapsed(false)
    }
  }, [focused, switchMode, workspaceGridRef])

  const openWorkspaceSearch = useCallback(() => {
    expandSidebar()
    setFilesPanelMode('search')
    setSearchFocusRequest(value => value + 1)
  }, [expandSidebar])

  const selectSidebarView = (view: typeof filesPanelMode) => {
    if (!filesCollapsed && filesPanelMode === view) {
      toggleGridTrack(workspaceGridRef.current, 'column', 'files', setFilesCollapsed)
      return
    }
    if (view === 'search') {
      openWorkspaceSearch()
      return
    }
    expandSidebar()
    setFilesPanelMode(view)
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || !event.shiftKey || event.key.toLowerCase() !== 'f')
        return
      if (!(event.target instanceof Node) || !workspaceElementRef.current?.contains(event.target))
        return
      event.preventDefault()
      openWorkspaceSearch()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [openWorkspaceSearch])

  const navigateSearchMatch = useCallback(async (
    fileName: string,
    match: { lineNumber: number, columnNumber: number },
  ): Promise<void> => {
    await selectFile(fileName, false)
    if (activeFileRef.current !== fileName)
      return
    setNavigationTarget({
      fileName,
      lineNumber: match.lineNumber,
      columnNumber: match.columnNumber,
      requestId: ++navigationSequenceRef.current,
    })
  }, [selectFile])

  // 大纲条目点击：跳转到当前文件内对应位置（复用编译诊断的导航通道）。
  const handleOutlineJump = useCallback((entry: OutlineEntry): void => {
    if (!activeFileRef.current)
      return
    setNavigationTarget({
      fileName: activeFileRef.current,
      lineNumber: entry.position.lineNumber,
      columnNumber: entry.position.columnNumber,
      requestId: ++navigationSequenceRef.current,
    })
  }, [])

  const toggleOutputPanel = useCallback(() => {
    switchMode(modeRef.current === 'output'
      ? 'writing'
      : 'output')
  }, [switchMode])

  const openOverleafPanel = useCallback(() => {
    expandSidebar()
    setFilesPanelMode('overleaf')
  }, [expandSidebar])

  // 顶栏同步入口仅投递手动同步信号，面板按绑定状态决定是否展开。
  const triggerOverleafSync = useCallback(() => {
    overleafSyncRunStore.setState(state => ({ runToken: state.runToken + 1 }))
  }, [overleafSyncRunStore])

  // 有未保存缓冲的工作区相对路径：同步计划对命中文件整条跳过。
  const getDirtyFilePaths = useCallback(
    () => Object.entries(documentsRef.current)
      .filter(([, value]) => value.dirty)
      .map(([fileName]) => fileName),
    [],
  )

  const actions = {
    createWorkspaceEntry,
    renameWorkspaceEntry,
    setWorkspaceClipboard,
    pasteWorkspaceEntries,
    runWorkspaceBatch,
    importWorkspaceEntries,
    navigateToDiagnostic,
  }
  const actionsRef = useRef(actions)
  useLayoutEffect(() => {
    actionsRef.current = actions
  })
  const panelContext = useMemo(() => ({
    paperId,
    workspaceRoot,
    files,
    activeFile,
    getDocumentStore,
    navigationTarget,
    clipboardPaths: fileClipboard?.paths ?? [],
    clipboardMode: fileClipboard?.mode ?? null,
    busy: fileOperationBusy || pendingImport !== null,
    assetPreviewRevision,
    onOpenOverleafPanel: openOverleafPanel,
    getDirtyFilePaths,
    persistDirtyDocuments,
    overleafSyncRunStore,
    reconcileDocuments,
    onSelect: (fileName: string) => { void selectFile(fileName) },
    onChange,
    onCursorOffset: (offset: number) => { outlineCursorStore.setState({ offset }) },
    onCreate: (...args: Parameters<typeof createWorkspaceEntry>) => actionsRef.current.createWorkspaceEntry(...args),
    onRename: (...args: Parameters<typeof renameWorkspaceEntry>) => actionsRef.current.renameWorkspaceEntry(...args),
    onCopy: (paths: string[], mode: 'copy' | 'cut') => actionsRef.current.setWorkspaceClipboard(paths, mode),
    onPaste: (directory: string) => { void actionsRef.current.pasteWorkspaceEntries(directory) },
    onDelete: (paths: string[]) => {
      const selected = normalizeBatchPaths(paths, fileTreeRef.current)
        .map(path => fileTreeRef.current.find(entry => entry.path === path))
        .filter((entry): entry is LatexWorkspaceEntry => Boolean(entry))
        .map(entry => ({ path: entry.path, directory: entry.directory }))
      if (selected.length > 0)
        setDeleteTarget(selected)
    },
    onMove: (sourcePaths: string[], targetDirectory: string) => { void actionsRef.current.runWorkspaceBatch('move', sourcePaths, targetDirectory) },
    onImport: (entries: LatexImportEntry[], targetDirectory: string) => { void actionsRef.current.importWorkspaceEntries(entries, targetDirectory) },
    onImportImages: (entries: LatexImportEntry[]) => actionsRef.current.importWorkspaceEntries(entries, '', 'skip'),
    onReveal: (entryPath: string) => {
      void window.api.latexWorkspaceReveal(paperId, workspaceRoot, entryPath)
        .then((result) => {
          if ('error' in result)
            toast.error(`打开失败：${result.error}`)
        })
        .catch((e: unknown) => toast.error(`打开失败：${String((e as Error)?.message ?? e)}`))
    },
    onNavigate: (entry: LatexCompileLogLine) => { void actionsRef.current.navigateToDiagnostic(entry) },
    onSynctexEdit: (point: PdfPreviewSynctexPoint) => { void handleSynctexEdit(point) },
    onOpenAppSettings: () => emit('open-settings', { section: 'latex' }),
    onOpenSettings: () => setSettingsOpen(true),
  }), [
    paperId,
    workspaceRoot,
    files,
    activeFile,
    getDocumentStore,
    navigationTarget,
    fileClipboard,
    fileOperationBusy,
    pendingImport,
    assetPreviewRevision,
    getDirtyFilePaths,
    persistDirtyDocuments,
    overleafSyncRunStore,
    reconcileDocuments,
    selectFile,
    onChange,
    outlineCursorStore,
    handleSynctexEdit,
    openOverleafPanel,
  ])
  const activeTab = openTabs.find(tab => tab.fileName === activeFile) ?? null

  return (
    <LatexCompileViewContext value={compileViewStore}>
      <LatexWorkspaceContext value={panelContext}>
        <div ref={workspaceElementRef} data-mode={mode} className="latex-studio relative h-full min-h-0 min-w-0 bg-win p-1 text-text">
          {missing && (
            <DocumentRecovery
              key={missing}
              paperId={paperId}
              fileName={workspaceRoot
                ? `${workspaceRoot}/${missing}`
                : missing}
              content={() => documentsRef.current[missing].content}
              restored={() => void reconcileDocuments()}
            />
          )}
          {diskEntry && (
            <ConfirmDialog
              title="使用磁盘版本编译？"
              busy={false}
              confirmText="使用磁盘版本"
              onCancel={() => setDiskEntry('')}
              onConfirm={() => {
                setDiskEntry('')
                void compileFile(diskEntry, true)
              }}
            >
              源码存在冲突或文件缺失，编译将使用磁盘上的文件，所有未保存内容将保留。
            </ConfirmDialog>
          )}
          {!missing && conflictFile && (
            <DocumentNotice
              key={conflictFile}
              fileName={conflictFile}
              message="本地和磁盘修改有冲突，已暂停自动保存"
              expanded={compare}
              onDismiss={() => setCompare(false)}
              actions={(
                <>
                  <Button variant="ghost" size="xs" onClick={() => setCompare(value => !value)}>{compare ? '收起对比' : '比较修改'}</Button>
                  <Button variant="ghost" size="xs" onClick={() => resolveConflict(false)}>使用磁盘版本</Button>
                  <Button size="xs" onClick={() => resolveConflict(true)}>保留我的修改</Button>
                </>
              )}
            >
              {compare && <DiffEditor height="55vh" original={conflictsRef.current.get(conflictFile) ?? conflictDisk} modified={documentsRef.current[conflictFile]?.content} options={{ readOnly: true }} />}
            </DocumentNotice>
          )}
          {!focused && (
            <div className="absolute top-1 left-1 z-20">
              <TooltipProvider>
                <nav
                  aria-label="LaTeX 侧栏"
                  className="latex-tools"
                >
                  {SIDEBAR_VIEWS.map(({ mode, label, icon: Icon }) => (
                    <LatexToolButton
                      key={mode}
                      side="right"
                      label={mode === 'search'
                        ? '搜索（Ctrl+Shift+F）'
                        : label}
                      aria-pressed={!filesCollapsed && filesPanelMode === mode}
                      aria-controls={sidebarContentId}
                      onClick={() => selectSidebarView(mode)}
                    >
                      <Icon />
                    </LatexToolButton>
                  ))}
                </nav>
              </TooltipProvider>
            </div>
          )}
          {!focused && (
            <div className="absolute top-1 right-1 z-20">
              <LatexPreviewToolbar
                store={compileViewStore}
                manualEntry={manualEntry}
                loading={loading}
                syncBusy={overleafSyncBusy}
                syncLabel={syncLabel}
                onCompile={() => { void flushAndCompile(manualEntry) }}
                onCancel={cancelCompile}
                outputOpen={!outputCollapsed}
                onToggleOutput={toggleOutputPanel}
                onSave={() => { void savePreview('attachment') }}
                onSaveAs={() => savePreview('disk')}
                onSync={triggerOverleafSync}
                expanded={mode === 'compare'}
                onCompare={() => switchMode(mode === 'compare'
                  ? 'writing'
                  : 'compare')}
              />
            </div>
          )}
          <Grid
            id={`${layoutId}:panels`}
            columns={[
              {
                id: 'files',
                defaultSize: '18%',
                minSize: 155,
                collapsedSize: 0,
                collapsible: true,
              },
              {
                id: 'content',
                defaultSize: '82%',
                minSize: expanded ? 480 : 280,
              },
            ]}
            rows={[
              { id: 'body', minSize: 0 },
            ]}
            gridRef={workspaceGridRef}
            onLayoutChanged={({ columns }) => setFilesCollapsed(columns.files === 0)}
            resizeTargetMinimumSize={{ coarse: 14, fine: 8 }}
            className="h-full min-h-0 min-w-0 overflow-hidden"
          >
            <Cell row={0} column={0} className="min-h-0 min-w-0 overflow-hidden">
              <div className="latex-navigation flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
                <div
                  id={sidebarContentId}
                  className={cn('flex min-w-0 flex-1 flex-col overflow-hidden', filesCollapsed && 'hidden')}
                >
                  <div className="min-h-0 flex-1 overflow-hidden">
                    {filesPanelMode === 'outline'
                      ? (
                          <LatexOutline
                            entries={outlineRoots}
                            cursorStore={outlineCursorStore}
                            onJump={handleOutlineJump}
                          />
                        )
                      : filesPanelMode === 'files'
                        ? <LatexFilesPanel />
                        : null}
                    <div className={cn('flex h-full min-h-0 flex-col', filesPanelMode !== 'overleaf' && 'hidden')}>
                      <LatexSyncPanel />
                    </div>
                    <div className={cn('h-full', filesPanelMode !== 'search' && 'hidden')}>
                      <LatexWorkspaceSearch
                        visible={!filesCollapsed && filesPanelMode === 'search'}
                        focusRequest={searchFocusRequest}
                        revision={searchRevision}
                        fileNames={searchFileNames}
                        readFile={readSearchFile}
                        getBuffer={getSearchBuffer}
                        onNavigate={(fileName, match) => { void navigateSearchMatch(fileName, match) }}
                        onReplace={runSearchReplace}
                        onUndo={undoSearchReplace}
                        canUndo={searchUndo?.workspace === searchWorkspaceRef.current && searchUndo.changes.length > 0}
                        busy={searchBusy}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </Cell>
            <Gridline
              type="column"
              column={1}
              disabled={focused}
              row={0}
              className="z-10 w-1 justify-self-center bg-transparent transition-colors data-[separator=active]:bg-accent data-[separator=hover]:bg-accent"
            />
            <Cell row={0} column={1} className="min-h-0 min-w-0 overflow-hidden">
              <div className="h-full">
                <Grid
                  id={`${layoutId}:comparison`}
                  gridRef={comparisonGridRef}
                  columns={[
                    { id: 'editor', defaultSize: '100%', minSize: 280 },
                    {
                      id: 'preview',
                      defaultSize: '0%',
                      minSize: 200,
                      collapsedSize: 0,
                      collapsible: true,
                    },
                  ]}
                  rows={[
                    { id: 'body', minSize: 0 },
                  ]}
                  onLayoutChanged={({ columns }, { isUserInteraction }) => {
                    if (!isUserInteraction || !expanded)
                      return
                    if (columns.preview === 0)
                      switchMode('writing')
                    else
                      panelWidthRef.current = columns.preview
                  }}
                  resizeTargetMinimumSize={{ coarse: 14, fine: 8 }}
                  className="h-full min-h-0 min-w-0 overflow-hidden"
                >
                  <Cell row={0} column={0} className="min-h-0 min-w-0 overflow-hidden">
                    <div className="latex-writing-space h-full">
                      <div className="latex-manuscript relative isolate mx-auto flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
                        <div className="latex-document-header pointer-events-none absolute inset-x-5 top-3 z-10 flex items-center gap-2">
                          <div className="flex min-w-0 flex-1 justify-center">
                            <div className="latex-tab-strip pointer-events-auto relative isolate min-w-0" hidden={!openTabs.length}>
                              <LatexToolbarGlass>
                                <div
                                  ref={tabScrollRef}
                                  className="latex-workspace-tabs-scroll overflow-x-auto rounded-full"
                                  onWheel={({ currentTarget, deltaY, deltaX, ctrlKey }) => {
                                    if (!ctrlKey && !deltaX)
                                      currentTarget.scrollLeft += deltaY
                                  }}
                                >
                                  <div
                                    className="flex w-max items-center gap-1"
                                    role="group"
                                    aria-label="打开的文件"
                                  >
                                    {openTabs.map((tab, tabIndex) => (
                                      <ContextMenu.Root key={tab.fileName}>
                                        <ContextMenu.Trigger asChild>
                                          <div
                                            role="presentation"
                                            data-tab-file={tab.fileName}
                                            draggable
                                            className={cn(
                                              'latex-workspace-tab-drag',
                                              dropTargetFile === tab.fileName && 'is-drop-target',
                                            )}
                                            onDragStart={(event) => {
                                              if ((event.target as HTMLElement).closest('[data-tab-close]')) {
                                                event.preventDefault()
                                                return
                                              }
                                              draggedTabRef.current = tab.fileName
                                              event.dataTransfer.effectAllowed = 'move'
                                              event.dataTransfer.setData('text/plain', tab.fileName)
                                            }}
                                            onDragOver={(event) => {
                                              if (!draggedTabRef.current)
                                                return
                                              event.preventDefault()
                                              event.dataTransfer.dropEffect = 'move'
                                              setDropTargetFile(tab.fileName)
                                            }}
                                            onDragLeave={(event) => {
                                              if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                                                setDropTargetFile('')
                                            }}
                                            onDrop={(event) => {
                                              event.preventDefault()
                                              const fileName = draggedTabRef.current || event.dataTransfer.getData('text/plain')
                                              const bounds = event.currentTarget.getBoundingClientRect()
                                              reorderOpenTabs(
                                                fileName,
                                                tab.fileName,
                                                event.clientX >= bounds.left + bounds.width / 2,
                                              )
                                              draggedTabRef.current = ''
                                              setDropTargetFile('')
                                            }}
                                            onDragEnd={() => {
                                              draggedTabRef.current = ''
                                              setDropTargetFile('')
                                            }}
                                          >
                                            <LatexWorkspaceTab
                                              fileName={tab.fileName}
                                              previewKind={tab.previewKind}
                                              title={getTabTitle(tab.fileName, openTabs)}
                                              active={activeFile === tab.fileName}
                                              onActivate={() => { void selectFile(tab.fileName, false) }}
                                              onClose={() => { void closeFileTab(tab.fileName) }}
                                            />
                                          </div>
                                        </ContextMenu.Trigger>
                                        <ContextMenu.Portal>
                                          <ContextMenu.Content className={MENU_PANEL_CLS}>
                                            <ContextMenu.Item
                                              disabled={tabIndex >= openTabs.length - 1}
                                              className={cn(menuItemCls(false), 'data-disabled:pointer-events-none data-disabled:opacity-40')}
                                              onSelect={() => {
                                                void closeFileTabs(openTabs.slice(tabIndex + 1).map(item => item.fileName))
                                              }}
                                            >
                                              关闭右侧标签
                                            </ContextMenu.Item>
                                            <ContextMenu.Item
                                              disabled={openTabs.length <= 1}
                                              className={cn(menuItemCls(false), 'data-disabled:pointer-events-none data-disabled:opacity-40')}
                                              onSelect={() => {
                                                void closeFileTabs(
                                                  openTabs.filter(item => item.fileName !== tab.fileName).map(item => item.fileName),
                                                  tab.fileName,
                                                )
                                              }}
                                            >
                                              关闭其他标签
                                            </ContextMenu.Item>
                                            <ContextMenu.Separator className={MENU_SEPARATOR_CLS} />
                                            <ContextMenu.Item
                                              className={cn(menuItemCls(false), 'data-disabled:pointer-events-none data-disabled:opacity-40')}
                                              onSelect={() => {
                                                void closeFileTabs(openTabs.map(item => item.fileName))
                                              }}
                                            >
                                              关闭所有标签
                                            </ContextMenu.Item>
                                          </ContextMenu.Content>
                                        </ContextMenu.Portal>
                                      </ContextMenu.Root>
                                    ))}
                                  </div>
                                </div>
                              </LatexToolbarGlass>
                            </div>
                          </div>
                          <div className="latex-editor-actions pointer-events-auto relative isolate shrink-0">
                            <LatexToolbarGlass>
                              {!focused && <LatexWorkspaceHeaderActions />}
                              <Button variant="ghost" size="icon-sm" onClick={() => switchMode(focused ? 'writing' : 'focus')} title={focused ? '退出专注写作' : '专注写作'} aria-label={focused ? '退出专注写作' : '专注写作'}>
                                {focused
                                  ? <Minimize2 />
                                  : <Maximize2 />}
                              </Button>
                            </LatexToolbarGlass>
                          </div>
                        </div>
                        <div className="isolate min-h-0 flex-1 overflow-hidden rounded-lg bg-panel">
                          {activeTab?.previewKind
                            ? (
                                <LatexAssetPreviewPanel key={activeTab.fileName} fileName={activeTab.fileName} />
                              )
                            : activeTab
                              ? (
                                  <LatexSourcePanel
                                    key={activeTab.fileName}
                                    focused={focused}
                                    fileName={activeTab.fileName}
                                    folding={editorSettings.latexFolding}
                                    lineNumbers={editorSettings.latexLineNumbers}
                                    cursorAnimation={editorSettings.latexCursorAnimation}
                                    previewSettings={editorSettings}
                                  />
                                )
                              : null}
                        </div>
                      </div>
                    </div>
                  </Cell>
                  <Gridline
                    type="column"
                    column={1}
                    disabled={!expanded}
                    row={0}
                    className="z-10 w-1 justify-self-center bg-transparent transition-colors data-[separator=active]:bg-accent data-[separator=hover]:bg-accent"
                  />
                  <Cell row={0} column={1} className="min-h-0 min-w-0 overflow-hidden">
                    <div className="latex-proof relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
                      {(mode === 'compare' || keepPreview) && (
                        <div className={keepPreview ? 'invisible absolute inset-0' : 'h-full min-h-0'}>
                          <LatexPreviewPanel />
                        </div>
                      )}
                      {mode === 'output' && <LatexCompilePanel />}
                    </div>
                  </Cell>
                </Grid>
              </div>
            </Cell>
          </Grid>
          {loadError && !activeFile
            ? (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted">
                  {loadError}
                </div>
              )
            : null}
          <ModalPresence>
            {dirtyPromptOpen
              ? (
                  <ModalShell
                    z={OVERLAY_Z.flow}
                    ariaLabelledBy={dirtyPromptTitleId}
                    panelClassName="w-[min(28rem,calc(100vw-3rem))] p-5"
                  >
                    <h2 id={dirtyPromptTitleId} className="text-md font-semibold text-text">
                      保存更改？
                    </h2>
                    <p className="mt-3 text-sm leading-6 break-all text-muted">
                      「
                      {dirtyPromptFile}
                      」有尚未保存的更改。保存后继续、丢弃更改，或取消当前操作。
                    </p>
                    <DialogFooter
                      className="mt-5"
                      cancel={{
                        label: '取消',
                        onClick: () => void answerDirtyDecision('cancel'),
                        disabled: dirtyPromptBusy,
                      }}
                      confirm={{
                        label: '保存',
                        onClick: () => void answerDirtyDecision('save'),
                        disabled: dirtyPromptBusy,
                      }}
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        className="mr-auto"
                        disabled={dirtyPromptBusy}
                        onClick={() => void answerDirtyDecision('discard')}
                      >
                        丢弃
                      </Button>
                    </DialogFooter>
                  </ModalShell>
                )
              : null}
          </ModalPresence>
          <ModalPresence>
            {pendingImport
              ? (
                  <ModalShell
                    z={OVERLAY_Z.flow}
                    onDismiss={cancelPendingImport}
                    dismissOnBackdrop
                    escClose
                    ariaLabelledBy={importPromptTitleId}
                    panelClassName="flex max-h-[min(42rem,calc(100vh-3rem))] w-[min(36rem,calc(100vw-3rem))] flex-col p-5"
                  >
                    <h2 id={importPromptTitleId} className="text-md font-semibold text-text">
                      拖入内容存在同名文件
                    </h2>
                    <p className="mt-2 text-sm leading-6 text-muted">
                      检测到
                      {' '}
                      {pendingImport.conflicts.length}
                      {' '}
                      个同名文件。选择覆盖这些文件，或跳过它们并继续导入其他内容。相同名称的文件夹会合并。
                    </p>
                    <div className="mt-4 min-h-0 flex-1 overflow-y-auto rounded-md border border-hairline bg-panel-soft px-3 py-2">
                      <ul className="space-y-1 text-sm text-text">
                        {pendingImport.conflicts.map(path => (
                          <li key={path} className="py-1 font-mono text-xs break-all">
                            {path}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <DialogFooter
                      className="mt-5 flex-wrap"
                      cancel={{
                        label: '取消导入',
                        onClick: cancelPendingImport,
                        disabled: fileOperationBusy,
                      }}
                      confirm={{
                        label: '覆盖冲突',
                        onClick: () => void resolvePendingImport('overwrite'),
                        disabled: fileOperationBusy,
                        icon: fileOperationBusy
                          ? <LoaderCircle className="animate-spin" />
                          : undefined,
                      }}
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        className="mr-auto"
                        disabled={fileOperationBusy}
                        onClick={() => void resolvePendingImport('skip')}
                      >
                        跳过冲突
                      </Button>
                    </DialogFooter>
                  </ModalShell>
                )
              : null}
          </ModalPresence>
          <ModalPresence>
            {deleteTarget
              ? (
                  <ConfirmDialog
                    title={`永久删除 ${deleteTarget.length} 项`}
                    busy={fileOperationBusy}
                    confirmText="永久删除"
                    onCancel={() => setDeleteTarget(null)}
                    onConfirm={() => void confirmDeleteEntries()}
                  >
                    <div className="mt-3 text-sm text-muted">
                      <p>
                        将永久删除所选文件和文件夹。所选文件夹会连同全部内容一起删除，此操作无法撤销。
                      </p>
                      <ul className="mt-2 max-h-32 space-y-1 overflow-auto break-all">
                        {deleteTarget.slice(0, 6).map(entry => (
                          <li key={entry.path}>
                            {entry.directory ? '文件夹：' : '文件：'}
                            {entry.path}
                          </li>
                        ))}
                      </ul>
                      {deleteTarget.length > 6
                        ? (
                            <p className="mt-1">
                              以及其他
                              {' '}
                              {deleteTarget.length - 6}
                              {' '}
                              项。
                            </p>
                          )
                        : null}
                    </div>
                  </ConfirmDialog>
                )
              : null}
          </ModalPresence>
          <ModalPresence>
            {settingsOpen
              ? (
                  <ModalShell
                    z={OVERLAY_Z.modal}
                    onDismiss={() => setSettingsOpen(false)}
                    dismissOnBackdrop
                    escClose
                    ariaLabelledBy={settingsTitleId}
                    panelClassName="latex-settings w-[46rem] overflow-hidden rounded-2xl"
                  >
                    <div className="latex-settings-grid">
                      <nav aria-label="设置分类" className="bg-panel-soft">
                        <h2 id={settingsTitleId} className="px-3 text-base font-semibold text-text">LaTeX 设置</h2>
                        {SETTINGS_SECTIONS.map(({ label, icon: Icon }) => (
                          <button
                            key={label}
                            type="button"
                            aria-pressed={settingsSection === label}
                            onClick={() => setSettingsSection(label)}
                          >
                            <Icon className="size-4" />
                            {label}
                          </button>
                        ))}
                      </nav>
                      <div className="flex min-h-0 min-w-0 flex-col">
                        <div className="flex shrink-0 items-center justify-between gap-3 px-6 py-4">
                          <h3 className="flex-1 text-base font-semibold text-text">{settingsSection}</h3>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => setSettingsOpen(false)}
                            aria-label="关闭 LaTeX 设置"
                            title="关闭"
                          >
                            <X />
                          </Button>
                        </div>
                        <ScrollPane key={settingsSection} className="min-h-0 flex-1" viewportClassName="px-6 pb-5">
                          {settingsSection === '编辑器' && (
                            <section>
                              <div aria-label="代码预览" role="img" style={{ fontSize, lineHeight: `${lineHeight}px` }} className="mb-2 overflow-hidden rounded-lg border border-hairline bg-panel-soft px-4 py-3 font-mono">
                                {[
                                  { text: '\\section{Experiments}', color: 'text-accent' },
                                  { text: 'We evaluate the model on four domains.', color: 'text-text' },
                                  { text: '% Results and analysis', color: 'text-muted' },
                                ].map(({ text, color }, index) => (
                                  <div key={text} className="flex items-center gap-3">
                                    {editorSettings.latexLineNumbers && <span className="text-muted">{index + 1}</span>}
                                    {editorSettings.latexFolding && <span className="w-4 shrink-0">{index === 0 && <ChevronDown className="size-4 text-muted" />}</span>}
                                    <span className={cn('truncate', color)}>{text}</span>
                                  </div>
                                ))}
                              </div>
                              <div className="divide-y divide-hairline">
                                <div className="flex items-center justify-between py-3">
                                  <span className="text-sm font-medium text-text">编辑器缩放</span>
                                  <div role="group" aria-label="编辑器缩放" className="flex items-center gap-1">
                                    <Button variant="ghost" size="icon-sm" aria-label="缩小" disabled={zoomLoading || zoom <= EDITOR_ZOOM.min} onClick={() => changeEditorZoom(zoom - EDITOR_ZOOM.step)}>
                                      <Minus className="size-4" />
                                    </Button>
                                    <output className="w-14 text-center text-sm tabular-nums">
                                      {zoom}
                                      %
                                    </output>
                                    <Button variant="ghost" size="icon-sm" aria-label="放大" disabled={zoomLoading || zoom >= EDITOR_ZOOM.max} onClick={() => changeEditorZoom(zoom + EDITOR_ZOOM.step)}>
                                      <Plus className="size-4" />
                                    </Button>
                                    <Button variant="ghost" size="icon-sm" aria-label="重置缩放" title="重置缩放" disabled={zoomLoading || zoom === EDITOR_ZOOM.default} onClick={() => changeEditorZoom(EDITOR_ZOOM.default)}>
                                      <RotateCcw className="size-4" />
                                    </Button>
                                  </div>
                                </div>
                                {EDITOR_SWITCHES.map(({ key, label }) => (
                                  <div key={key} className="flex items-center justify-between py-3">
                                    <span className="text-sm font-medium text-text">{label}</span>
                                    <Switch
                                      checked={editorSettings[key]}
                                      label={label}
                                      disabled={!autoCompileReady || settingsSaving}
                                      onChange={() => void updateLatexSetting(key)}
                                    />
                                  </div>
                                ))}
                              </div>
                              <div className="latex-setting-row">
                                <div className="min-w-0">
                                  <div className="text-sm font-medium text-text">自动保存</div>
                                  <p className="mt-1 text-xs leading-5 text-muted">
                                    关闭后，按 Ctrl+S 保存修改。
                                  </p>
                                </div>
                                <Switch
                                  checked={autoSave}
                                  label="自动保存"
                                  disabled={!autoCompileReady || settingsSaving}
                                  onChange={() => void updateLatexSetting('latexAutoSave')}
                                />
                              </div>
                            </section>
                          )}
                          {settingsSection === 'Overleaf 同步' && (
                            <section>
                              <div className="latex-setting-row">
                                <div className="min-w-0">
                                  <div className="text-sm font-medium text-text">自动双向同步</div>
                                  <p className="mt-1 text-xs leading-5 text-muted">
                                    仅同步打开的工作区。删除文件或发生冲突时仍需确认。
                                  </p>
                                  <div className="mt-4 mb-2 text-xs text-muted">同步间隔（分钟）</div>
                                  <div>
                                    <Segmented
                                      label="Overleaf 自动同步间隔（分钟）"
                                      value={overleafAutoSync.minutes}
                                      options={AUTO_SYNC_MINUTE_OPTIONS}
                                      disabled={!overleafAutoSync.enabled || !autoCompileReady || settingsSaving}
                                      onChange={minutes => void commitOverleafAutoSyncMinutes(minutes)}
                                    />
                                  </div>
                                </div>
                                <Switch
                                  checked={overleafAutoSync.enabled}
                                  label="Overleaf 自动同步"
                                  disabled={!autoCompileReady || settingsSaving}
                                  onChange={() => void toggleOverleafAutoSync()}
                                />
                              </div>
                            </section>
                          )}
                          {settingsSection === '编译' && (
                            <section className="min-w-0">
                              <div className="latex-setting-row">
                                <div className="min-w-0">
                                  <div className="text-sm font-medium text-text">自动编译</div>
                                  <p className="mt-1 text-xs leading-5 text-muted">
                                    打开新文件或保存 .tex 文件时编译。
                                  </p>
                                </div>
                                <Switch
                                  checked={autoCompile}
                                  label="自动编译"
                                  disabled={!autoCompileReady || settingsSaving}
                                  onChange={() => void updateLatexSetting('latexAutoCompile')}
                                />
                              </div>
                              <LatexMainEntryRow
                                enabled={mainEntryEnabled}
                                fileName={mainEntryFile}
                                disabled={!autoCompileReady || settingsSaving}
                                onToggle={() => void updateLatexSetting('latexMainEntryEnabled')}
                                onFileNameCommit={raw => void commitMainEntryFile(raw)}
                              />
                              <div className="latex-setting-row">
                                <div className="min-w-0">
                                  <div className="text-sm font-medium text-text">跳过图片编译</div>
                                  <p className="mt-1 text-xs leading-5 text-muted">
                                    用占位框替代图片，保留整页 PDF 和绘图。
                                  </p>
                                </div>
                                <Switch
                                  checked={skipImages}
                                  label="跳过图片编译"
                                  disabled={!autoCompileReady || settingsSaving}
                                  onChange={() => void updateLatexSetting('latexSkipImages')}
                                />
                              </div>
                              <div className="latex-setting-row">
                                <div className="min-w-0">
                                  <div className="text-sm font-medium text-text">遇到可恢复错误时继续</div>
                                  <p className="mt-1 text-xs leading-5 text-muted">
                                    关闭后，遇到首个 TeX 错误即停止编译。
                                  </p>
                                </div>
                                <Switch
                                  checked={continueOnError}
                                  label="遇到可恢复错误时继续"
                                  disabled={!autoCompileReady || settingsSaving}
                                  onChange={() => void updateLatexSetting('latexContinueOnError')}
                                />
                              </div>
                            </section>
                          )}
                        </ScrollPane>
                      </div>
                    </div>
                  </ModalShell>
                )
              : null}
          </ModalPresence>
        </div>
      </LatexWorkspaceContext>
    </LatexCompileViewContext>
  )
}

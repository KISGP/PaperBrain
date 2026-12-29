import { DiffEditor } from '@monaco-editor/react'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { Button } from '@renderer/components/ui/Button'
import ModalShell, { ModalPresence } from '@renderer/components/ui/ModalShell'
import { TooltipProvider } from '@renderer/components/ui/Tooltip'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import DocumentRecovery, { DocumentNotice } from '@renderer/components/widget/DocumentRecovery'
import { LatexAssetPreviewPanel, type LatexCompileLogLine, LatexCompilePanel, LatexCompileViewContext, LatexFilesPanel, LatexPreviewPanel, LatexSourcePanel, LatexSyncPanel, LatexWorkspaceContext, LatexWorkspaceHeaderActions, LatexWorkspaceTab } from '@renderer/features/latex/components/LatexDockviewPanels'
import LatexOutline from '@renderer/features/latex/components/LatexOutline'
import { LatexPreviewToolbar, LatexToolButton } from '@renderer/features/latex/components/LatexPreviewToolbar'
import LatexToolbarGlass from '@renderer/features/latex/components/LatexToolbarGlass'
import LatexWorkspaceSearch from '@renderer/features/latex/components/LatexWorkspaceSearch'
import { type PdfPreviewSynctexPoint } from '@renderer/features/latex/components/PdfPreviewPage'
import { useLatexAnalysis } from '@renderer/features/latex/hooks/useLatexAnalysis'
import { useLatexCompilation } from '@renderer/features/latex/hooks/useLatexCompilation'
import { AUTOSAVE_MS, type DirtyDecision, useLatexDocuments } from '@renderer/features/latex/hooks/useLatexDocuments'
import { useLatexFileOperations } from '@renderer/features/latex/hooks/useLatexFileOperations'
import { useLatexSearch } from '@renderer/features/latex/hooks/useLatexSearch'
import { DEFAULT_MAIN_ENTRY_FILE, LatexSettingsDialog, useLatexSettings } from '@renderer/features/latex/hooks/useLatexSettings'
import { useLatexTabs } from '@renderer/features/latex/hooks/useLatexTabs'
import { type OutlineEntry } from '@renderer/features/latex/lib/latexAnalysis'
import { restoreLatexTabs, saveLatexTabs } from '@renderer/features/latex/lib/latexTabState'
import { getTabTitle, normalizeBatchPaths } from '@renderer/features/latex/lib/latexWorkspacePaths'
import { createOverleafSyncRunStore } from '@renderer/features/latex/lib/overleafSyncRun'
import { cn } from '@renderer/lib/cn'
import { emit } from '@renderer/lib/ipc'
import { MENU_PANEL_CLS, MENU_SEPARATOR_CLS, menuItemCls } from '@renderer/styles/menu'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { getLatexWorkspacePreviewInfo } from '@shared/lib/latexWorkspacePreview'
import {
  type LatexImportEntry,
  type LatexWorkspaceEntry,
} from '@shared/types'
import {
  Files,
  History,
  ListTree,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Search,
} from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { Cell, Grid, type GridImperativeHandle, Gridline } from 'react-resizable-panels'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import './LatexWorkspace.css'

const SIDEBAR_VIEWS = [
  { mode: 'files', label: '文件', icon: Files },
  { mode: 'outline', label: '大纲', icon: ListTree },
  { mode: 'search', label: '搜索', icon: Search },
  { mode: 'overleaf', label: 'Overleaf 同步', icon: History },
] as const

interface Props {
  paperId: string
  workspaceRoot: string
  initialFile: string
  restoreSelection: boolean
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

/**
 * @description LaTeX 工作区：管理源码编辑、自动保存、Tectonic 编译与 PDF 预览。
 */
export default function LatexWorkspace({
  paperId,
  workspaceRoot,
  initialFile,
  restoreSelection,
}: Props) {
  const layoutId = `latex-dockview-editor:${paperId}:${workspaceRoot || 'root'}`
  const [files, setFiles] = useState<LatexWorkspaceEntry[]>([])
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

  const [dropTargetFile, setDropTargetFile] = useState('')
  // 文件列模式与搜索状态仅在当前会话内保留。
  const [filesPanelMode, setFilesPanelMode] = useState<'files' | 'outline' | 'search' | 'overleaf'>('files')
  const filesPanelModeRef = useRef(filesPanelMode)
  filesPanelModeRef.current = filesPanelMode
  const [searchFocusRequest, setSearchFocusRequest] = useState(0)

  const workspaceElementRef = useRef<HTMLDivElement>(null)
  const [outlineCursorStore] = useState(() => createStore<{ offset: number }>(() => ({ offset: 0 })))
  const timerRef = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const initialTabsOpenedRef = useRef(false)
  const [tabsRestored, setTabsRestored] = useState(false)
  const pendingOpenFileRef = useRef('')
  const fileTreeRef = useRef(files)
  fileTreeRef.current = files
  const settings = useLatexSettings({ timerRef, fileTreeRef })
  const { editorSettings, setSettingsOpen, autoSaveRef, autoCompileReadyRef, resolveCompileEntry } = settings

  const documents = useLatexDocuments({
    paperId,
    workspaceRoot,
    setLoading,
    setLoadError,
    filesPanelModeRef,
    timerRef,
    settings,
  })
  const {
    dirtyPromptOpen,
    dirtyPromptBusy,
    dirtyPromptFile,
    searchRevision,
    missingRef,
    conflictsRef,
    activeFileRef,
    documentsRef,
    getDocumentStore,
    updateDocument,
    clearSaveTimer,
    persistDirtyDocuments,
    requestDirtyDecision,
    answerDirtyDecision,
  } = documents

  const analysis = useLatexAnalysis({
    paperId,
    workspaceRoot,
    files,
    fileTreeRef,
    documents,
  })
  const { outlineRoots, analysisTimersRef, scheduleLatexAnalysis, scanWorkspaceIndex } = analysis

  const compilation = useLatexCompilation({
    paperId,
    workspaceRoot,
    files,
    timerRef,
    fileTreeRef,
    settings,
    documents,
  })
  const {
    compileViewStore,
    diskEntry,
    setDiskEntry,
    workspaceGridRef,
    comparisonGridRef,
    mode,
    modeRef,
    keepPreview,
    panelWidthRef,
    outputCollapsed,
    focused,
    expanded,
    switchMode,
    resetCompilation,
    editVersionRef,
    compileFile,
    saveAfterEdit,
    flushAndCompile,
    savePreview,
    cancelCompile,
  } = compilation

  const tabs = useLatexTabs({
    paperId,
    workspaceRoot,
    setFiles,
    activeFile,
    setActiveFile,
    setLoading,
    setLoadError,
    filesPanelModeRef,
    timerRef,
    fileTreeRef,
    settings,
    documents,
    analysis,
    compilation,
  })
  const {
    openTabs,
    openFilesRef,
    assetPreviewRevision,
    navigationTarget,
    setNavigationTarget,
    missing,
    conflictFile,
    conflictDisk,
    compare,
    setCompare,
    navigationSequenceRef,
    tabSelectionSequenceRef,
    draggedTabRef,
    tabScrollRef,
    closeFileTab,
    reconcileDocuments,
    resolveConflict,
    reorderOpenTabs,
    selectFile,
    navigateToDiagnostic,
    handleSynctexEdit,
    refreshWorkspaceFiles,
    closeFileTabs,
  } = tabs

  const fileOperations = useLatexFileOperations({
    paperId,
    workspaceRoot,
    fileTreeRef,
    documents,
    analysis,
    compilation,
    tabs,
  })
  const {
    fileClipboard,
    deleteTarget,
    setDeleteTarget,
    fileOperationBusy,
    pendingImport,
    createWorkspaceEntry,
    renameWorkspaceEntry,
    setWorkspaceClipboard,
    runWorkspaceBatch,
    pasteWorkspaceEntries,
    importWorkspaceEntries,
    resolvePendingImport,
    cancelPendingImport,
    confirmDeleteEntries,
  } = fileOperations
  const dirtyPromptTitleId = useId()
  const importPromptTitleId = useId()
  const sidebarContentId = useId()

  useEffect(() => {
    const autoSave = autoSaveRef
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
          filesLoaded: false,
          loading: false,
        })
      })
    return () => {
      alive = false
      resetCompilation()
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      for (const timer of analysisTimers.values()) clearTimeout(timer)
      analysisTimers.clear()
      if (autoSave.current)
        void persistDirtyDocuments()
      void window.api.latexCompileCancel(paperId, workspaceRoot)
    }
  }, [
    analysisTimersRef,
    autoSaveRef,
    initialFile,
    paperId,
    persistDirtyDocuments,
    resetCompilation,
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
      const requested = pendingOpenFileRef.current || (restoreSelection ? '' : initialFile)
      pendingOpenFileRef.current = ''
      const { paths, active } = restoreLatexTabs(paperId, workspaceRoot, files, initialSourceFile, requested)
      for (const path of paths) {
        await selectFile(path, false, true)
      }
      const target = openFilesRef.current.includes(active)
        ? active
        : openFilesRef.current[0]
      if (tabSelectionSequenceRef.current !== 0)
        return
      if (target) {
        const initialTask = selectFile(target, false)
        const initialSequence = tabSelectionSequenceRef.current
        await initialTask
        window.api.emit('reader-page-ready', {})
        // 保留期内重新打开：按解析出的编译入口尝试复用已有预览，缺失时保持未编译态等待用户编译
        const previewEntry = resolveCompileEntry(target)
        if (previewEntry) {
          try {
            await window.api.latexPreviewRead(paperId, workspaceRoot, previewEntry)
            if (tabSelectionSequenceRef.current !== initialSequence)
              return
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
        return
      }
      if (paths.length)
        throw new Error('无法打开工作区标签，请检查文件是否已在其他窗口打开。')
      setLoading(false)
    })().then(() => setTabsRestored(true)).catch((error: unknown) => {
      setLoading(false)
      setLoadError(String(error))
    })
  }, [
    files,
    initialFile,
    restoreSelection,
    openFilesRef,
    filesLoaded,
    initialSourceFile,
    paperId,
    resolveCompileEntry,
    selectFile,
    setLoading,
    workspaceRoot,
    compileViewStore,
    tabSelectionSequenceRef,
  ])

  useLayoutEffect(() => {
    if (!tabsRestored || !filesLoaded)
      return
    const paths = openTabs.map(tab => tab.fileName)
    if (paths.length && !paths.includes(activeFile))
      return
    saveLatexTabs(paperId, workspaceRoot, { paths, active: activeFile })
  }, [
    activeFile,
    filesLoaded,
    openTabs,
    paperId,
    tabsRestored,
    workspaceRoot,
  ])

  useEffect(() => {
    const off = window.api.on('latex-open-file', (event) => {
      const fileName = event.payload.fileName
      if (!fileName)
        return
      if (!filesLoaded) {
        pendingOpenFileRef.current = fileName
        return
      }
      void (async () => {
        let entry = fileTreeRef.current.find(candidate => candidate.path === fileName)
        if (!entry) {
          // 外部新增的文件可能尚未进树：先刷新再定位
          await refreshWorkspaceFiles()
          entry = fileTreeRef.current.find(candidate => candidate.path === fileName)
        }
        if (!entry || (!entry.editable && !getLatexWorkspacePreviewInfo(fileName)))
          return
        await selectFile(fileName)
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
    autoCompileReadyRef,
    autoSaveRef,
    conflictsRef,
    documentsRef,
    missingRef,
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
    autoSaveRef,
    clearSaveTimer,
    editVersionRef,
    overleafSyncRunStore,
    saveAfterEdit,
    scheduleLatexAnalysis,
    updateDocument,
  ])

  const search = useLatexSearch({
    paperId,
    workspaceRoot,
    files,
    onChange,
    documents,
    analysis,
  })
  const {
    searchBusy,
    searchUndo,
    searchWorkspaceRef,
    searchFileNames,
    getSearchBuffer,
    readSearchFile,
    runSearchReplace,
    undoSearchReplace,
  } = search

  const manualEntry = resolveCompileEntry(activeFile)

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
  }, [
    activeFileRef,
    navigationSequenceRef,
    selectFile,
    setNavigationTarget,
  ])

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
  }, [activeFileRef, navigationSequenceRef, setNavigationTarget])

  const toggleOutputPanel = useCallback(() => {
    switchMode(modeRef.current === 'output'
      ? 'writing'
      : 'output')
  }, [modeRef, switchMode])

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
    [documentsRef],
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
    fileClipboard?.paths,
    fileClipboard?.mode,
    fileOperationBusy,
    pendingImport,
    assetPreviewRevision,
    openOverleafPanel,
    getDirtyFilePaths,
    persistDirtyDocuments,
    overleafSyncRunStore,
    reconcileDocuments,
    onChange,
    selectFile,
    outlineCursorStore,
    setDeleteTarget,
    handleSynctexEdit,
    setSettingsOpen,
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
                void compileFile(diskEntry, 'manualDisk')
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
                                    wordWrap={editorSettings.latexWordWrap}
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
          <LatexSettingsDialog settings={settings} />
        </div>
      </LatexWorkspaceContext>
    </LatexCompileViewContext>
  )
}

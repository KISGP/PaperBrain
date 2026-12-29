import { type LatexCompileLogLine, type LatexWorkspaceTabItem } from '@renderer/features/latex/components/LatexDockviewPanels'
import { disposeLatexEditorModel, moveLatexModel } from '@renderer/features/latex/components/LatexEditor'
import { type PdfPreviewSynctexPoint } from '@renderer/features/latex/components/PdfPreviewPage'
import { type useLatexAnalysis } from '@renderer/features/latex/hooks/useLatexAnalysis'
import { type useLatexCompilation } from '@renderer/features/latex/hooks/useLatexCompilation'
import { AUTOSAVE_MS, type useLatexDocuments } from '@renderer/features/latex/hooks/useLatexDocuments'
import { type useLatexSettings } from '@renderer/features/latex/hooks/useLatexSettings'
import { entryContainsPath, getWorkspaceSourceKey } from '@renderer/features/latex/lib/latexWorkspacePaths'
import { mergeDocument } from '@renderer/lib/documentMerge'
import { logger } from '@renderer/lib/logger'
import { missingLatexFileMessage } from '@shared/lib/latexSources'
import { getLatexWorkspacePreviewInfo } from '@shared/lib/latexWorkspacePreview'
import {
  type LatexSynctexEditResult,
  type LatexWorkspaceEntry,
} from '@shared/types'
import { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'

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

interface Options {
  paperId: string
  workspaceRoot: string
  setFiles: React.Dispatch<React.SetStateAction<LatexWorkspaceEntry[]>>
  activeFile: string
  setActiveFile: (name: string) => void
  setLoading: (loading: boolean) => void
  setLoadError: (error: string) => void
  filesPanelModeRef: React.RefObject<string>
  timerRef: React.RefObject<Map<string, ReturnType<typeof setTimeout>>>
  fileTreeRef: React.RefObject<LatexWorkspaceEntry[]>
  settings: ReturnType<typeof useLatexSettings>
  documents: ReturnType<typeof useLatexDocuments>
  analysis: ReturnType<typeof useLatexAnalysis>
  compilation: ReturnType<typeof useLatexCompilation>
}

/**
 * @description 协调标签页、文档加载、磁盘变更和源码定位。
 */
export function useLatexTabs({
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
}: Options) {
  const { autoSaveRef, autoCompileRef, autoCompileReadyRef, resolveCompileEntry } = settings
  const {
    documentStores,
    setSearchRevision,
    diskContentsRef,
    missingRef,
    conflictsRef,
    refreshRef,
    register,
    activeFileRef,
    documentsRef,
    waitForSaves,
    getDocumentStore,
    updateDocument,
    clearSaveTimer,
    persist,
    prepareFileForTransition,
  } = documents
  const { setOutlineRoots, runLatexAnalysis, scanWorkspaceIndex } = analysis
  const { compileViewStore, compileFile } = compilation
  const [openTabs, setOpenTabs] = useState<LatexWorkspaceTabItem[]>([])
  const [assetPreviewRevision, setAssetPreviewRevision] = useState(0)
  const [navigationTarget, setNavigationTarget] = useState<LatexNavigationTarget | null>(null)
  const remapRef = useRef<(map: (path: string) => string, tree: LatexWorkspaceEntry[]) => Promise<void>>(async () => {})
  const [missing, setMissing] = useState('')
  const [conflictFile, setConflictFile] = useState('')
  const [conflictDisk, setConflictDisk] = useState('')
  const [compare, setCompare] = useState(false)
  const navigationSequenceRef = useRef(0)
  const tabSelectionSequenceRef = useRef(0)
  const openFilesRef = useRef<string[]>([])
  const openTabsRef = useRef<LatexWorkspaceTabItem[]>([])
  const tabFilesRef = useRef(new Set<string>())
  const draggedTabRef = useRef('')
  const tabScrollRef = useRef<HTMLDivElement | null>(null)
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
    diskContentsRef,
    documentsRef,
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
  }, [
    activeFileRef,
    documentsRef,
    runLatexAnalysis,
    setActiveFile,
    setLoadError,
    setLoading,
    setOutlineRoots,
  ])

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
    activeFileRef,
    replaceOpenTabs,
    documentsRef,
    documentStores,
    paperId,
    workspaceRoot,
    missingRef,
    conflictsRef,
    register,
    diskContentsRef,
    filesPanelModeRef,
    setSearchRevision,
    clearSaveTimer,
    activateOpenFile,
    setActiveFile,
    setLoading,
    setLoadError,
  ])

  const closeFileTab = useCallback(async (fileName: string): Promise<boolean> => {
    if (!(await prepareFileForTransition(fileName)))
      return false
    detachFileTab(fileName)
    return true
  }, [detachFileTab, prepareFileForTransition])

  const changingEntriesRef = useRef<Array<{ path: string, directory: boolean }>>([])
  const reconcileDocuments = useCallback(async (paths?: string[]): Promise<void> => {
    await waitForSaves()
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
    waitForSaves,
    documentsRef,
    workspaceRoot,
    paperId,
    diskContentsRef,
    missingRef,
    conflictsRef,
    updateDocument,
    runLatexAnalysis,
    autoSaveRef,
    clearSaveTimer,
    timerRef,
    persist,
    detachFileTab,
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
    async (fileName: string, shouldCompile = true, background = false): Promise<void> => {
      const entry = fileTreeRef.current.find(candidate => candidate.path === fileName)
      const previewInfo = getLatexWorkspacePreviewInfo(fileName)
      if (!entry || (!entry.editable && !previewInfo))
        return
      // 后台恢复只注册文档和添加标签，不参与前台选择。
      const selectionSequence = background
        ? null
        : ++tabSelectionSequenceRef.current
      const existing = openTabsRef.current.find(tab => tab.fileName === fileName)
      if (existing) {
        if (background)
          return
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
      activeFileRef,
      addFileTab,
      autoCompileReadyRef,
      autoCompileRef,
      compileFile,
      documentsRef,
      fileTreeRef,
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
    activeFileRef,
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
  }, [
    fileTreeRef,
    paperId,
    setFiles,
    workspaceRoot,
  ])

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
  }, [activateOpenFile, activeFileRef, closeFileTab])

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

  return {
    openTabs,
    assetPreviewRevision,
    setAssetPreviewRevision,
    navigationTarget,
    setNavigationTarget,
    missing,
    conflictFile,
    conflictDisk,
    compare,
    setCompare,
    navigationSequenceRef,
    tabSelectionSequenceRef,
    openFilesRef,
    draggedTabRef,
    tabScrollRef,
    detachFileTab,
    closeFileTab,
    changingEntriesRef,
    reconcileDocuments,
    resolveConflict,
    reorderOpenTabs,
    selectFile,
    navigateToDiagnostic,
    handleSynctexEdit,
    refreshWorkspaceFiles,
    closeFileTabs,
    remapOpenFileTabs,
  }
}

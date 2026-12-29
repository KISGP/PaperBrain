import { type LatexCompileLogLine, type LatexCompileViewState } from '@renderer/features/latex/components/LatexDockviewPanels'
import { type useLatexDocuments } from '@renderer/features/latex/hooks/useLatexDocuments'
import { type useLatexSettings } from '@renderer/features/latex/hooks/useLatexSettings'
import { logger } from '@renderer/lib/logger'
import { sanitizeId } from '@shared/lib/sanitize'
import {
  type LatexCompileResult,
  type LatexWorkspaceEntry,
} from '@shared/types'
import { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { useGridRef } from 'react-resizable-panels'
import { createStore } from 'zustand/vanilla'

const MAX_LOG_LENGTH = 50_000
/**
 * @description 编译日志筛选类别。
 */
type CompileLogCategory = 'error' | 'warning' | 'info' | 'other'
function normalizeLogPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/$/, '').toLowerCase()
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

interface Options {
  paperId: string
  workspaceRoot: string
  files: LatexWorkspaceEntry[]
  timerRef: React.RefObject<Map<string, ReturnType<typeof setTimeout>>>
  fileTreeRef: React.RefObject<LatexWorkspaceEntry[]>
  settings: ReturnType<typeof useLatexSettings>
  documents: ReturnType<typeof useLatexDocuments>
}

/**
 * @description 管理编译、日志、预览布局和导出。
 */
export function useLatexCompilation({ paperId, workspaceRoot, files, timerRef, fileTreeRef, settings, documents }: Options) {
  const { autoSaveRef, skipImagesRef, autoCompileRef, autoCompileReadyRef, previewAfterCompile, resolveCompileEntry } = settings
  const {
    missingRef,
    conflictsRef,
    activeFileRef,
    documentsRef,
    clearSaveTimer,
    persist,
    persistCurrentExplicitly,
    persistDirtyDocuments,
  } = documents
  const [compileViewStore] = useState(() => createStore<LatexCompileViewState>(() => ({
    compileState: 'idle',
    compileLog: '',
    logLines: [],
    compiledFile: '',
    previewVersion: 0,
    needsSetup: false,
  })))
  const [diskEntry, setDiskEntry] = useState('')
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
  const compileTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const editVersionRef = useRef<symbol | null>(null)
  const compileSequenceRef = useRef(0)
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
  }, [
    compileViewStore,
    fileTreeRef,
    paperId,
    workspaceRoot,
  ])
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

  const compileFile = useCallback(
    async (entryFile: string, trigger: 'auto' | 'manual' | 'manualDisk' = 'auto'): Promise<LatexCompileResult | null> => {
      if (!entryFile || (trigger !== 'manualDisk' && (conflictsRef.current.size || missingRef.current.size)))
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
        else if (trigger !== 'auto' && previewAfterCompile) {
          switchMode('compare')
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
      conflictsRef,
      fileTreeRef,
      missingRef,
      paperId,
      previewAfterCompile,
      showCompileErrors,
      skipImagesRef,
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
    activeFileRef,
    autoCompileReadyRef,
    autoCompileRef,
    clearSaveTimer,
    compileFile,
    documentsRef,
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
  }, [
    autoCompileReadyRef,
    autoCompileRef,
    autoSaveRef,
    compileFile,
    persist,
    resolveCompileEntry,
  ])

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
      await compileFile(entryFile, 'manual')
    },
    [
      clearSaveTimer,
      compileFile,
      conflictsRef,
      missingRef,
      persistDirtyDocuments,
      timerRef,
    ],
  )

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
    autoSaveRef,
    compileViewStore,
    paperId,
    persistDirtyDocuments,
    updateCompileLog,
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

  const resetCompilation = useCallback(() => {
    editVersionRef.current = null
    clearTimeout(compileTimerRef.current)
    compileSequenceRef.current++
  }, [])

  const invalidateCompilation = () => {
    compileSequenceRef.current++
  }

  const cancelCompile = () => {
    invalidateCompilation()
    compileViewStore.setState({ compileState: 'idle' })
    void window.api.latexCompileCancel(paperId, workspaceRoot)
  }
  return {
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
    invalidateCompilation,
    compileFile,
    saveAfterEdit,
    flushAndCompile,
    savePreview,
    cancelCompile,
  }
}

import { type useLatexDocuments } from '@renderer/features/latex/hooks/useLatexDocuments'
import { analyzeLatex, buildOutlineTree, type LatexAnalysis, type OutlineEntry } from '@renderer/features/latex/lib/latexAnalysis'
import { applyLatexAnalysisMarkers } from '@renderer/features/latex/lib/latexMarkers'
import { getWorkspaceBibKeyRefs, getWorkspaceLabelRefs, setLatexWorkspaceContext, setLatexWorkspaceFiles, updateLatexFileIndex } from '@renderer/features/latex/lib/latexWorkspaceIndex'
import { logger } from '@renderer/lib/logger'
import { type LatexWorkspaceEntry } from '@shared/types'
import { useCallback, useEffect, useRef, useState } from 'react'

// 编辑缓冲区的分析（大纲/索引/诊断）防抖间隔。
const ANALYSIS_DEBOUNCE_MS = 250
// 参与解析与索引的源文件扩展名。
const ANALYSIS_FILE_RE = /\.(?:tex|bib|sty|cls|bst)$/i

interface Options {
  paperId: string
  workspaceRoot: string
  files: LatexWorkspaceEntry[]
  fileTreeRef: React.RefObject<LatexWorkspaceEntry[]>
  documents: ReturnType<typeof useLatexDocuments>
}

/**
 * @description 调度工作区索引、编辑诊断和大纲更新。
 */
export function useLatexAnalysis({ paperId, workspaceRoot, files, fileTreeRef, documents }: Options) {
  const { activeFileRef, documentsRef } = documents
  const [outlineRoots, setOutlineRoots] = useState<OutlineEntry[]>([])
  const analysisTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>())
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
  }, [activeFileRef])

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
  }, [
    paperId,
    workspaceRoot,
    runLatexAnalysis,
    documentsRef,
  ])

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
  }, [documentsRef, runLatexAnalysis])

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
  }, [
    documentsRef,
    fileTreeRef,
    paperId,
    workspaceRoot,
  ])

  // 索引模块为渲染进程单例，绑定工作区并同步文件清单。
  useEffect(() => {
    setLatexWorkspaceContext(workspaceRoot)
  }, [workspaceRoot])
  useEffect(() => {
    setLatexWorkspaceFiles(files)
  }, [files])
  return {
    outlineRoots,
    setOutlineRoots,
    analysisTimersRef,
    runLatexAnalysis,
    scheduleLatexAnalysis,
    scanWorkspaceIndex,
  }
}

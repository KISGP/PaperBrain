import { type LatexSearchChange } from '@renderer/features/latex/components/LatexWorkspaceSearch'
import { type useLatexAnalysis } from '@renderer/features/latex/hooks/useLatexAnalysis'
import { type useLatexDocuments } from '@renderer/features/latex/hooks/useLatexDocuments'
import { updateLatexFileIndex } from '@renderer/features/latex/lib/latexWorkspaceIndex'
import { getWorkspaceSourceKey } from '@renderer/features/latex/lib/latexWorkspacePaths'
import { logger } from '@renderer/lib/logger'
import { isLatexSourceFile } from '@shared/lib/latexSources'
import { type LatexWorkspaceEntry } from '@shared/types'
import { useCallback, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'

interface Options {
  paperId: string
  workspaceRoot: string
  files: LatexWorkspaceEntry[]
  onChange: (name: string, text: string) => void
  documents: ReturnType<typeof useLatexDocuments>
  analysis: ReturnType<typeof useLatexAnalysis>
}

/**
 * @description 在编辑缓冲区和磁盘文件中执行搜索、替换和撤销。
 */
export function useLatexSearch({ paperId, workspaceRoot, files, onChange, documents, analysis }: Options) {
  const { diskContentsRef, documentsRef, enqueueReplacement, updateDocument } = documents
  const { scheduleLatexAnalysis } = analysis
  const [searchBusy, setSearchBusy] = useState(false)
  const [searchUndo, setSearchUndo] = useState<{ workspace: string, changes: LatexSearchChange[] } | null>(null)
  const searchBusyRef = useRef(false)
  const searchWorkspaceRef = useRef('')
  searchWorkspaceRef.current = `${paperId}\0${workspaceRoot}`
  const searchFileNames = useMemo(() => files
    .filter(entry => !entry.directory && entry.editable && isLatexSourceFile(entry.path))
    .map(entry => entry.path), [files])

  const getSearchBuffer = useCallback((fileName: string): string | undefined => {
    const documentState = documentsRef.current[fileName]
    if (documentState && !documentState.loading && !documentState.error)
      return documentState.content
    return undefined
  }, [documentsRef])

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
      const task = enqueueReplacement(async () => {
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
    diskContentsRef,
    documentsRef,
    enqueueReplacement,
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

  return {
    searchBusy,
    searchUndo,
    searchWorkspaceRef,
    searchFileNames,
    getSearchBuffer,
    readSearchFile,
    runSearchReplace,
    undoSearchReplace,
  }
}

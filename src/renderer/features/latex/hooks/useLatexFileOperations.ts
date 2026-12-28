import { type useLatexAnalysis } from '@renderer/features/latex/hooks/useLatexAnalysis'
import { type useLatexCompilation } from '@renderer/features/latex/hooks/useLatexCompilation'
import { type useLatexDocuments } from '@renderer/features/latex/hooks/useLatexDocuments'
import { type useLatexTabs } from '@renderer/features/latex/hooks/useLatexTabs'
import { removeLatexFileIndex } from '@renderer/features/latex/lib/latexWorkspaceIndex'
import { entryContainsPath, getWorkspaceSourceKey, normalizeBatchPaths, parentWorkspacePath, remapPathUnderEntry } from '@renderer/features/latex/lib/latexWorkspacePaths'
import { logger } from '@renderer/lib/logger'
import { getLatexWorkspacePreviewInfo } from '@shared/lib/latexWorkspacePreview'
import {
  type LatexImportEntry,
  type LatexImportResolution,
  type LatexImportResult,
  type LatexWorkspaceBatchOperation,
  type LatexWorkspaceBatchResult,
  type LatexWorkspaceEntry,
} from '@shared/types'
import { useState } from 'react'
import toast from 'react-hot-toast'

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

interface Options {
  paperId: string
  workspaceRoot: string
  fileTreeRef: React.RefObject<LatexWorkspaceEntry[]>
  documents: ReturnType<typeof useLatexDocuments>
  analysis: ReturnType<typeof useLatexAnalysis>
  compilation: ReturnType<typeof useLatexCompilation>
  tabs: ReturnType<typeof useLatexTabs>
}

/**
 * @description 处理工作区文件变更、剪贴板和导入冲突。
 */
export function useLatexFileOperations({ paperId, workspaceRoot, fileTreeRef, documents, analysis, compilation, tabs }: Options) {
  const { diskContentsRef, documentsRef, waitForSaves, updateDocument, prepareFilesForTransition } = documents
  const { scanWorkspaceIndex } = analysis
  const { compileViewStore, invalidateCompilation } = compilation
  const {
    setAssetPreviewRevision,
    openFilesRef,
    detachFileTab,
    changingEntriesRef,
    reconcileDocuments,
    selectFile,
    refreshWorkspaceFiles,
    remapOpenFileTabs,
  } = tabs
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
      await waitForSaves()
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
        await waitForSaves()
      if (operation !== 'copy' && operation !== 'move' && !(await prepareBatchEntries(entries)))
        return
      if (operation !== 'copy' && compileViewStore.getState().compileState === 'compiling') {
        invalidateCompilation()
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

  return {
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
  }
}

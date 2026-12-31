import type React from 'react'
import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import ListPane from '@renderer/features/papers/components/ListPane'
import PaperCardList from '@renderer/features/papers/components/PaperCardList'
import PaperListOverlays, { type PaperListDialog } from '@renderer/features/papers/components/PaperListOverlays'
import PaperListToolbar from '@renderer/features/papers/components/PaperListToolbar'
import PaperTable, { type PaperTableHandle } from '@renderer/features/papers/components/PaperTable'
import useAttachments from '@renderer/features/papers/hooks/useAttachments'
import { usePaperSelection } from '@renderer/features/papers/hooks/usePaperSelection'
import { type PaperWindow, usePaperWindow } from '@renderer/features/papers/hooks/usePaperWindow'
import { moveOrCopyAttachment } from '@renderer/features/papers/lib/attachmentTransfer'
import { listLayoutOf } from '@renderer/features/papers/lib/listLayout'
import { useListColumnsStore } from '@renderer/features/papers/store/listColumns'
import { useGroupToggle } from '@renderer/hooks/useGroupToggle'
import { cn } from '@renderer/lib/cn'
import { logger } from '@renderer/lib/logger'
import { tasksByPaper, useDownloads } from '@renderer/store/downloads'
import { useUiStore } from '@renderer/store/store'
import { PaperList as skin } from '@renderer/themes/parts/papers'
import { buildTagIndex } from '@shared/lib/paperOrder'
import { normalizeInspectorAutoOpen } from '@shared/lib/settingsMeta'
import { type Paper, type PaperFilter, type PaperSortDir, type PaperSortKey } from '@shared/types'
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 消费检索页的论文跳转请求：选中已生效，这里负责滚动定位到该行
 *  （不在已加载区间时经主进程求行号；滚动容器未就绪前不消费请求）。
 */
function PaperJumpController({
  viewport,
  win,
  sortKey,
  sortDir,
  filter,
  tableRef,
}: {
  viewport: HTMLDivElement | null
  win: PaperWindow
  sortKey: PaperSortKey | null
  sortDir: PaperSortDir
  filter: PaperFilter | null
  tableRef: RefObject<PaperTableHandle | null>
}) {
  const { loading, paperIndexes, isOrderCurrent } = win
  const paperJump = useUiStore(s => s.paperJump)
  const clearPaperJump = useUiStore(s => s.clearPaperJump)
  useEffect(() => {
    if (!paperJump || loading || !viewport)
      return
    if (!isOrderCurrent())
      return
    let cancelled = false
    const { id } = paperJump
    void (async () => {
      let index = paperIndexes.get(id)
      if (index === undefined) {
        try {
          const located = await window.api.papersLocate({
            sort: sortKey,
            dir: sortDir,
            filter,
            paperId: id,
          })
          if (!cancelled && located !== null)
            index = located
        }
        catch (error) {
          logger().warn('[paper-list] 定位论文失败', error)
        }
      }
      if (cancelled || !isOrderCurrent())
        return
      clearPaperJump()
      if (index !== undefined)
        tableRef.current?.scrollToPaper(index, 'auto', id)
    })()
    return () => {
      cancelled = true
    }
  }, [
    paperJump,
    loading,
    paperIndexes,
    isOrderCurrent,
    viewport,
    sortKey,
    sortDir,
    filter,
    clearPaperJump,
    tableRef,
  ])
  return null
}

export default function PaperList({
  filter = null,
  onRemoveFromGroup,
  emptyText = '还没有论文，先从检索或网页入库添加',
  emptyAction,
  toolbarTitle,
  toolbarEnd,
}: {
  filter?: PaperFilter | null
  onRemoveFromGroup?: (paper: Paper) => void
  emptyText?: string
  emptyAction?: { label: string, onClick: () => void }
  toolbarTitle?: React.ReactNode
  toolbarEnd?: React.ReactNode
}) {
  const selId = useUiStore(state => state.selId)
  const sortKey = useListColumnsStore(state => state.sortKey)
  const sortDir = useListColumnsStore(state => state.sortDir)
  const { tags, groups, setSelId, deletePaper, bulkDelete, settings, patchPaper } = useApp()
  const togglePinnedPaper = useCallback(
    (paper: Paper) => {
      void patchPaper(paper.id, { pinned: !paper.pinned })
    },
    [patchPaper],
  )
  /** 窗口取数：总数撑开滚动条，可视区补页 */
  const win = usePaperWindow({ sort: sortKey, dir: sortDir, filter })
  /** 标签索引：标签列路径与排序取值一次构建复用 */
  const tagIndex = useMemo(() => buildTagIndex(tags), [tags])
  const layout = listLayoutOf(settings.listLayout)
  const grid = layout === 'grid'
    ? win
    : undefined
  const toggleGroup = useGroupToggle()
  const tasks = useDownloads(s => s.tasks)
  const cancelDownload = useDownloads(s => s.cancel)
  const cancelCopy = useDownloads(s => s.cancelAttachmentCopy)
  const tasksByPaperId = useMemo(() => tasksByPaper(tasks), [tasks])
  const activatePaper = useUiStore(s => s.activatePaper)
  const clearPaperRows = useUiStore(s => s.clearPaperRows)
  /** 展开态为列表视图状态（与 selId 同层存 uiStore）。 */
  const expandedIds = useUiStore(s => s.expandedIds)
  const allowMultipleExpanded = settings.listMultiExpand !== false
  const previouslyExpandedRef = useRef<ReadonlySet<string>>(new Set())
  const listRef = useRef<PaperTableHandle>(null)
  const [cardViewport, setCardViewport] = useState<HTMLDivElement | null>(null)
  const selection = usePaperSelection(filter, win.total)
  const { selectMode, isRowSelected, toggleSelect, removeFromSelection } = selection
  const autoOpenInspector = !selectMode && normalizeInspectorAutoOpen(settings.inspectorAutoOpen)
  const folderStateRef = useRef(new Map<string, Set<string>>())
  const [dialog, setDialog] = useState<PaperListDialog | null>(null)

  const cancelAttachmentCopy = useCallback((batchId: string) => {
    void cancelCopy(batchId).catch((error: unknown) => {
      toast.error(String((error as Error)?.message ?? error))
    })
  }, [cancelCopy])

  const attachments = useAttachments(activatePaper, allowMultipleExpanded)
  const {
    attach,
    editing,
    dropTargetId,
    load,
    setEditing,
    onFileClick,
    createTextAttachment,
    createLatexProject,
    generateLayoutFile,
    exportMarkdown,
    deleteFile,
    retryDownload,
    openWithDefault,
    revealAttachment,
    setMainFile,
    startRename,
    cancelRename,
    commitRename,
  } = attachments
  const openTranslatePrompt = useCallback(
    (_paperId: string, attachmentId: string, fileName: string) => {
      setDialog({ kind: 'translate', attachmentId, fileName })
    },
    [],
  )
  const revealPaperFolder = useCallback(
    (paperId: string) => revealAttachment(paperId, '', 'directory'),
    [revealAttachment],
  )
  useEffect(() => {
    const previous = previouslyExpandedRef.current
    previouslyExpandedRef.current = expandedIds
    for (const id of expandedIds) {
      if (!previous.has(id))
        void load(id)
    }
  }, [expandedIds, load])

  const onPaperClick = useCallback(
    (id: string) => {
      setEditing(null)
      const ui = useUiStore.getState()
      const opening = autoOpenInspector && !ui.inspectorOpen
      // 重新展开详情时保留选中状态，避免再次点击同一行收起附件。
      if (layout === 'table') {
        if (opening)
          ui.activatePaper(id, allowMultipleExpanded)
        else
          ui.togglePaperRow(id, allowMultipleExpanded)
      }
      else {
        ui.setSelId(!opening && ui.selId === id
          ? null
          : id)
      }
      if (opening)
        ui.setInspectorOpen(true)
    },
    [
      setEditing,
      autoOpenInspector,
      layout,
      allowMultipleExpanded,
    ],
  )

  const handleToggleGroup = useCallback(
    (paper: Paper, groupId: string, joined: boolean) => {
      if (filter?.groupId === groupId && joined)
        removeFromSelection(paper.id)
      toggleGroup(paper, groupId, joined)
    },
    [filter?.groupId, removeFromSelection, toggleGroup],
  )

  const handleRemoveFromGroup = useCallback(
    (paper: Paper) => {
      removeFromSelection(paper.id)
      onRemoveFromGroup?.(paper)
    },
    [onRemoveFromGroup, removeFromSelection],
  )

  const renameAttachmentFolder = useCallback(
    async (paperId: string, folderPath: string, newName: string): Promise<boolean> => {
      if (!window.api || typeof window.api.renameAttachmentFolder !== 'function')
        return false
      try {
        const result = await window.api.renameAttachmentFolder(paperId, folderPath, newName)
        if (result?.error) {
          toast.error(result.error)
          return false
        }
        if (result?.warning)
          toast.error(result.warning)
        else toast.success('子文件夹已重命名')
        void load(paperId)
        return true
      }
      catch (e) {
        toast.error(String((e as Error)?.message || e))
        return false
      }
    },
    [load],
  )

  const moveAttachment = useCallback(
    async (
      sourcePaperId: string,
      fileName: string,
      targetPaperId: string,
      folderPath: string,
    ) => {
      if (sourcePaperId === targetPaperId && !folderPath)
        return
      await moveOrCopyAttachment({
        sourcePaperId,
        fileName,
        targetPaperId,
        targetFolder: folderPath,
        onMoved: () => void load(sourcePaperId),
      })
    },
    [load],
  )

  const paperActions = useMemo(
    () => ({
      selId,
      onPaperClick,
      onCreateLatex: createLatexProject,
      onCreateOverleaf: (paperId: string) => setDialog({ kind: 'overleaf', paperId }),
      onRefreshAttachments: load,
      onRevealPaperFolder: revealPaperFolder,
      groups,
      onToggleGroup: handleToggleGroup,
      onRemoveFromGroup: onRemoveFromGroup ? handleRemoveFromGroup : undefined,
      onDeletePaper: (paper: Paper) => setDialog({ kind: 'deletePaper', paperId: paper.id }),
      onTogglePin: togglePinnedPaper,
      isSelected: selectMode ? isRowSelected : undefined,
      onToggleSelect: selectMode ? toggleSelect : undefined,
    }),
    [
      selId,
      onPaperClick,
      createLatexProject,
      load,
      revealPaperFolder,
      groups,
      handleToggleGroup,
      handleRemoveFromGroup,
      onRemoveFromGroup,
      togglePinnedPaper,
      isRowSelected,
      selectMode,
      toggleSelect,
    ],
  )

  const tableActions = useMemo(
    () => ({
      ...paperActions,
      onFileClick,
      onCreateTextAttachment: createTextAttachment,
      onTranslateFile: openTranslatePrompt,
      onGenerateLayoutFile: generateLayoutFile,
      onExportMarkdown: exportMarkdown,
      onRetryDownload: retryDownload,
      onCancelDownload: cancelDownload,
      onCancelAttachmentCopy: cancelAttachmentCopy,
      dropTargetId,
      editing,
      onRenameStart: startRename,
      onRenameCommit: commitRename,
      onRenameCancel: cancelRename,
      onDeleteFile: deleteFile,
      onOpenExternal: openWithDefault,
      onRevealAttachment: revealAttachment,
      onSetMainFile: setMainFile,
      onRenameAttachmentFolder: renameAttachmentFolder,
      onDeleteAttachmentFolder: (paperId: string, path: string) =>
        setDialog({ kind: 'deleteFolder', paperId, path }),
      onMoveAttachment: moveAttachment,
      tagIndex,
    }),
    [
      paperActions,
      onFileClick,
      createTextAttachment,
      openTranslatePrompt,
      generateLayoutFile,
      exportMarkdown,
      retryDownload,
      cancelDownload,
      cancelAttachmentCopy,
      dropTargetId,
      editing,
      startRename,
      commitRename,
      cancelRename,
      deleteFile,
      openWithDefault,
      revealAttachment,
      setMainFile,
      renameAttachmentFolder,
      moveAttachment,
      tagIndex,
    ],
  )

  /** 列表键盘导航：方向键移动选中并滚动入视；Esc 清除选中并收起附件列表。 */
  const onKeyDown = (e: React.KeyboardEvent): void => {
    const t = e.target as HTMLElement | null
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA'))
      return
    if (
      t
      && t.tagName === 'BUTTON'
      && e.key !== 'ArrowDown'
      && e.key !== 'ArrowUp'
    ) {
      return
    }
    const total = win.total
    if (e.key === 'Escape') {
      clearPaperRows()
      return
    }
    if (!listRef.current)
      return
    if (e.key === 'End') {
      e.preventDefault()
      const last = total - 1
      if (last >= 0) {
        listRef.current.scrollToPaper(last, 'end')
        win.ensureRange(last, last)
      }
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home')
      return
    e.preventDefault()
    const indexes = win.loadedIndexes
    const current = selId
      ? win.paperIndexes.get(selId)
      : undefined
    let start = 0
    let end = indexes.length
    if (current !== undefined && e.key !== 'Home') {
      while (start < end) {
        const mid = Math.floor((start + end) / 2)
        if (indexes[mid] < current)
          start = mid + 1
        else end = mid
      }
      start = e.key === 'ArrowDown'
        ? start + 1
        : Math.max(0, start - 1)
    }
    const index = e.key === 'Home'
      ? 0
      : indexes[start]
    if (index === undefined)
      return
    const paper = win.paperAt(index)
    if (paper)
      setSelId(paper.id)
    listRef.current.scrollToPaper(index, e.key === 'Home'
      ? 'start'
      : 'auto', paper?.id)
  }

  return (
    <div
      className={cn('paper-list absolute inset-0 flex flex-col overflow-hidden', skin.panel)}
      onKeyDown={onKeyDown}
      onClick={(e) => {
        if (e.target === e.currentTarget)
          clearPaperRows()
      }}
    >
      <PaperListToolbar
        toolbarTitle={toolbarTitle}
        toolbarEnd={toolbarEnd}
        filter={filter}
        total={win.total}
        selection={selection}
      />
      <div className="paper-list-content relative min-h-0 flex-1">
        {win.total === 0
          ? (
              <div className={cn('flex flex-col items-center text-center', skin.hint2)}>
                <span>
                  {win.error
                    ? `加载失败：${win.error}`
                    : win.loading
                      ? '正在加载…'
                      : emptyText}
                </span>
                {!win.error && !win.loading && emptyAction
                  ? (
                      <Button type="button" variant="ghost" onClick={emptyAction.onClick}>
                        {emptyAction.label}
                      </Button>
                    )
                  : null}
              </div>
            )
          : layout !== 'table'
            ? (
                <>
                  <PaperJumpController
                    viewport={cardViewport}
                    win={win}
                    sortKey={sortKey}
                    sortDir={sortDir}
                    filter={filter}
                    tableRef={listRef}
                  />
                  <PaperCardList
                    grid={grid}
                    gridCover3d={settings.gridCover3d === true}
                    viewportRef={setCardViewport}
                    listRef={listRef}
                    key={`${sortKey ?? 'none'}:${sortDir}`}
                    total={win.total}
                    paperAt={win.paperAt}
                    ensureRange={win.ensureRange}
                    {...paperActions}
                    selectMode={selectMode}
                  />
                </>
              )
            : (
                <ListPane>
                  {viewport => (
                    <>
                      <PaperJumpController
                        viewport={viewport}
                        win={win}
                        sortKey={sortKey}
                        sortDir={sortDir}
                        filter={filter}
                        tableRef={listRef}
                      />
                      <PaperTable
                        viewport={viewport}
                        win={win}
                        resetKey={JSON.stringify([sortKey, sortDir, filter])}
                        expanded={expandedIds}
                        attachments={attach}
                        tasks={tasksByPaperId}
                        folderState={folderStateRef.current}
                        actions={tableActions}
                        tableRef={listRef}
                      />
                    </>
                  )}
                </ListPane>
              )}
      </div>

      <PaperListOverlays
        dialog={dialog}
        setDialog={setDialog}
        selection={selection}
        attachments={attachments}
        deletePaper={deletePaper}
        bulkDelete={bulkDelete}
        allowMultipleExpanded={allowMultipleExpanded}
      />
    </div>
  )
}

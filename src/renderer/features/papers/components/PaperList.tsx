import type React from 'react'
import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import { ModalPresence } from '@renderer/components/ui/ModalShell'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import OverleafProjectDialog from '@renderer/features/latex/components/OverleafProjectDialog'
import { overleafBindingsQueryOptions } from '@renderer/features/latex/lib/overleafQueries'
import BatchBar from '@renderer/features/papers/components/BatchBar'
import DeleteConfirmDialog from '@renderer/features/papers/components/DeleteConfirmDialog'
import ListLayoutSwitch from '@renderer/features/papers/components/ListLayoutToggle'
import ListPane from '@renderer/features/papers/components/ListPane'
import PaperCardList from '@renderer/features/papers/components/PaperCardList'
import { PaperDeleteDialog } from '@renderer/features/papers/components/PaperDeleteDialog'
import PaperTable, { type PaperTableHandle } from '@renderer/features/papers/components/PaperTable'
import ResetSortButton from '@renderer/features/papers/components/ResetSortButton'
import { TitleTranslationMenu } from '@renderer/features/papers/components/TitleTranslationMenu'
import TranslateRangeDialog from '@renderer/features/papers/components/TranslateRangeDialog'
import useAttachments from '@renderer/features/papers/hooks/useAttachments'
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
import { type BulkPaperSpec, type Paper, type PaperFilter, type PaperSortDir, type PaperSortKey } from '@shared/types'
import { useQueryClient } from '@tanstack/react-query'
import { CheckSquare } from 'lucide-react'
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 待选择翻译页码的 PDF 附件。
 */
interface TranslatePrompt { attachmentId: string, fileName: string }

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
  onBackground,
  filter = null,
  onRemoveFromGroup,
  emptyText = '还没有论文，先从检索或网页入库添加',
  emptyAction,
  toolbarStart,
  toolbarEnd,
  showTotal = true,
}: {
  onBackground: () => void
  filter?: PaperFilter | null
  onRemoveFromGroup?: (paper: Paper) => void
  emptyText?: string
  emptyAction?: { label: string, onClick: () => void }
  toolbarStart?: React.ReactNode
  toolbarEnd?: React.ReactNode
  showTotal?: boolean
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
  const inspectorOpen = useUiStore(s => s.inspectorOpen)
  const activatePaper = useUiStore(s => s.activatePaper)
  const togglePaperRow = useUiStore(s => s.togglePaperRow)
  const clearPaperRows = useUiStore(s => s.clearPaperRows)
  /** 展开态为列表视图状态（与 selId 同层存 uiStore）。 */
  const expandedIds = useUiStore(s => s.expandedIds)
  const allowMultipleExpanded = settings.listMultiExpand !== false
  const previouslyExpandedRef = useRef<ReadonlySet<string>>(new Set())
  const listRef = useRef<PaperTableHandle>(null)
  const [cardViewport, setCardViewport] = useState<HTMLDivElement | null>(null)
  /** 多选集合（逐行勾选；批量操作用，视图内临时态） */
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  /** 全选模式下的排除集合（按当前查询范围全选，逐行取消即记入排除） */
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set())
  /** 是否按查询范围全选（跨页选中，不持有全库 id） */
  const [selectAll, setSelectAll] = useState(false)
  /** 多选模式（与卡片布局一致：默认不显示复选框，进入多选后行首才出现复选框） */
  const [selectMode, setSelectMode] = useState(false)
  const folderStateRef = useRef(new Map<string, Set<string>>())
  /** 待确认删除的论文（行菜单「删除论文」→ 对话框确认） */
  const [delPrompt, setDelPrompt] = useState<Paper | null>(null)
  const [bulkDeletePrompt, setBulkDeletePrompt] = useState<{ spec: BulkPaperSpec, count: number } | null>(null)
  const [bulkDeleting, setBulkDeleting] = useState(false)
  const [translatePrompt, setTranslatePrompt] = useState<TranslatePrompt | null>(null)
  const [folderDeletePrompt, setFolderDeletePrompt] = useState<{ paperId: string, path: string } | null>(null)
  const [folderDeleteBusy, setFolderDeleteBusy] = useState(false)
  const [overleafPaperId, setOverleafPaperId] = useState<string | null>(null)
  const queryClient = useQueryClient()

  const cancelAttachmentCopy = useCallback((batchId: string) => {
    void cancelCopy(batchId).catch((error: unknown) => {
      toast.error(String((error as Error)?.message ?? error))
    })
  }, [cancelCopy])

  const {
    attach,
    editing,
    deletePrompt,
    dontAsk,
    setDontAsk,
    dropTargetId,
    load,
    setEditing,
    setDeletePrompt,
    onFileClick,
    createTextAttachment,
    createLatexProject,
    translateFile,
    generateLayoutFile,
    exportMarkdown,
    deleteFile,
    confirmDelete,
    retryDownload,
    openWithDefault,
    revealAttachment,
    setMainFile,
    startRename,
    cancelRename,
    commitRename,
  } = useAttachments(activatePaper, allowMultipleExpanded)
  const openTranslatePrompt = useCallback(
    (_paperId: string, attachmentId: string, fileName: string) => {
      setTranslatePrompt({ attachmentId, fileName })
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
      togglePaperRow(id, allowMultipleExpanded)
    },
    [setEditing, togglePaperRow, allowMultipleExpanded],
  )

  /** 卡片布局点击：只切换选中并打开详情，不展开附件（卡片无附件行） */
  const onCardClick = useCallback(
    (id: string) => {
      setEditing(null)
      setSelId(useUiStore.getState().selId === id
        ? null
        : id)
    },
    [setSelId, setEditing],
  )

  /** 切换单篇选中态（多选批量用）；全选模式下记入排除集合 */
  const toggleSelect = useCallback(
    (id: string) => {
      if (selectAll) {
        setExcluded((prev) => {
          const next = new Set(prev)
          if (next.has(id))
            next.delete(id)
          else next.add(id)
          return next
        })
        return
      }
      setSelected((prev) => {
        const next = new Set(prev)
        if (next.has(id))
          next.delete(id)
        else next.add(id)
        return next
      })
    },
    [selectAll],
  )

  /** 切换全选：按当前查询范围选中全库，清空逐行选择 */
  const toggleSelectAll = useCallback(() => {
    setSelectAll((prev) => {
      if (prev)
        return false
      setSelected(new Set())
      setExcluded(new Set())
      return true
    })
  }, [])

  /** 清空多选 */
  const clearSelect = useCallback(() => {
    setSelected(new Set())
    setExcluded(new Set())
    setSelectAll(false)
  }, [])

  /** 从当前查询范围移出的论文不再占用多选集合。 */
  const removeFromSelection = useCallback((paperId: string) => {
    setSelected((prev) => {
      if (!prev.has(paperId))
        return prev
      const next = new Set(prev)
      next.delete(paperId)
      return next
    })
    setExcluded((prev) => {
      if (!prev.has(paperId))
        return prev
      const next = new Set(prev)
      next.delete(paperId)
      return next
    })
  }, [])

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

  /** 行是否处于选中态（全选模式下按排除集合判定） */
  const isRowSelected = useCallback(
    (id: string) => (selectAll
      ? !excluded.has(id)
      : selected.has(id)),
    [selectAll, excluded, selected],
  )

  /** 批量操作范围：全选 → 查询范围 + 排除；逐行 → 显式 id */
  const bulkSpec = useMemo<BulkPaperSpec>(
    () =>
      selectAll
        ? {
            scope: 'filter',
            filter,
            excludeIds: [...excluded],
          }
        : {
            scope: 'ids',
            ids: [...selected],
          },
    [filter, selectAll, excluded, selected],
  )

  /** 已选条数（全选按全库总数减排除） */
  const selectCount = selectAll
    ? Math.max(0, win.total - excluded.size)
    : selected.size

  const confirmBulkDelete = async () => {
    if (!bulkDeletePrompt || bulkDeleting)
      return
    setBulkDeleting(true)
    try {
      const deleted = await bulkDelete(bulkDeletePrompt.spec)
      toast.success(`已删除 ${deleted} 篇论文`)
      setBulkDeletePrompt(null)
      clearSelect()
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
    finally {
      setBulkDeleting(false)
    }
  }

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

  const confirmDeleteAttachmentFolder = useCallback(async () => {
    const prompt = folderDeletePrompt
    if (!prompt)
      return
    setFolderDeleteBusy(true)
    try {
      const result = await window.api.deleteAttachmentFolder(prompt.paperId, prompt.path)
      if (result?.error) {
        toast.error(result.error)
        return
      }
      toast.success('文件夹已移入回收站')
      setFolderDeletePrompt(null)
      void load(prompt.paperId)
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
    finally {
      setFolderDeleteBusy(false)
    }
  }, [folderDeletePrompt, load])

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

  const data = useMemo(
    () => ({
      selId,
      onPaperClick,
      onFileClick,
      onCreateTextAttachment: createTextAttachment,
      onCreateLatex: createLatexProject,
      onCreateOverleaf: setOverleafPaperId,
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
        setFolderDeletePrompt({ paperId, path }),
      onRefreshAttachments: load,
      onRevealPaperFolder: revealPaperFolder,
      onMoveAttachment: moveAttachment,
      groups: groups.map(g => ({ id: g.id, name: g.name })),
      onToggleGroup: handleToggleGroup,
      onRemoveFromGroup: onRemoveFromGroup ? handleRemoveFromGroup : undefined,
      onDeletePaper: setDelPrompt,
      onTogglePin: togglePinnedPaper,
      tagIndex,
      isSelected: selectMode ? isRowSelected : undefined,
      onToggleSelect: selectMode ? toggleSelect : undefined,
    }),
    [
      selId,
      onPaperClick,
      onFileClick,
      createTextAttachment,
      createLatexProject,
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
      setFolderDeletePrompt,
      load,
      revealPaperFolder,
      moveAttachment,
      groups,
      handleToggleGroup,
      handleRemoveFromGroup,
      onRemoveFromGroup,
      togglePinnedPaper,
      tagIndex,
      isRowSelected,
      selectMode,
      toggleSelect,
    ],
  )

  /** 列表键盘导航：方向键移动选中并滚动入视；Enter 执行论文行点击行为；Esc 清除选中并收起附件列表。 */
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
      className={cn('absolute inset-0 flex flex-col overflow-hidden', skin.panel)}
      onKeyDown={onKeyDown}
      onClick={(e) => {
        if (e.target === e.currentTarget)
          onBackground()
      }}
    >
      {/* 不带拖拽区：app-region 按树序并集结算，工具行的 drag 会盖回浮动窗控的 no-drag；条带拖拽由顶栏行兜底 */}
      <div
        className={cn(
          'relative z-40 flex h-11 flex-none items-center',
          skin.container,
          'paper-toolbar',
          inspectorOpen ? skin.container2 : skin.container3,
          toolbarStart ? skin.container4 : skin.container5,
        )}
      >
        {toolbarStart}
        <div className={cn('library-actions flex min-w-0 items-center', skin.container)}>
          <ListLayoutSwitch />
          <Button
            variant="ghost"
            type="button"
            size="icon-sm"
            aria-pressed={selectMode}
            aria-label="多选"
            title="多选"
            onClick={() => {
              setSelectMode((v) => {
                const nv = !v
                if (!nv)
                  clearSelect()
                return nv
              })
            }}
            className={cn('[-webkit-app-region:no-drag]', selectMode && skin.action)}
          >
            <CheckSquare />
          </Button>
          <TitleTranslationMenu filter={filter} />
          <ResetSortButton />
          {selectMode
            ? (
                <Button
                  variant="ghost"
                  type="button"
                  size="sm"
                  aria-pressed={selectAll}
                  className={cn(
                    '[-webkit-app-region:no-drag]',
                    skin.action2,
                    selectAll && skin.action,
                  )}
                  onClick={toggleSelectAll}
                >
                  <CheckSquare />
                  {selectAll ? '取消全选' : '全选'}
                </Button>
              )
            : null}
        </div>
        <div className={cn('flex flex-none items-center', skin.container6)}>
          {showTotal
            ? (
                <span className={skin.hint}>
                  共
                  {' '}
                  {win.total}
                  {' '}
                  篇
                </span>
              )
            : null}
          {toolbarEnd}
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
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
                    selId={selId}
                    onPaperClick={onCardClick}
                    groups={groups}
                    onToggleGroup={handleToggleGroup}
                    onRemoveFromGroup={onRemoveFromGroup ? handleRemoveFromGroup : undefined}
                    onDeletePaper={setDelPrompt}
                    onTogglePin={togglePinnedPaper}
                    onCreateLatex={createLatexProject}
                    onCreateOverleaf={setOverleafPaperId}
                    onRefreshAttachments={load}
                    onRevealPaperFolder={revealPaperFolder}
                    selectMode={selectMode}
                    isSelected={selectMode ? isRowSelected : undefined}
                    onToggleSelect={toggleSelect}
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
                        actions={data}
                        tableRef={listRef}
                      />
                    </>
                  )}
                </ListPane>
              )}
      </div>

      {selectCount > 0
        ? (
            <BatchBar
              spec={bulkSpec}
              count={selectCount}
              deleting={bulkDeleting}
              onDelete={() => setBulkDeletePrompt({ spec: bulkSpec, count: selectCount })}
              onClear={clearSelect}
            />
          )
        : null}

      <ModalPresence>
        {bulkDeletePrompt
          ? (
              <PaperDeleteDialog
                count={bulkDeletePrompt.count}
                busy={bulkDeleting}
                onConfirm={() => void confirmBulkDelete()}
                onCancel={() => setBulkDeletePrompt(null)}
              />
            )
          : null}
      </ModalPresence>

      <ModalPresence>
        {translatePrompt
          ? (
              <TranslateRangeDialog
                key={translatePrompt.attachmentId}
                fileName={translatePrompt.fileName}
                onCancel={() => setTranslatePrompt(null)}
                onConfirm={(pageRange) => {
                  translateFile(
                    translatePrompt.attachmentId,
                    pageRange,
                  )
                  setTranslatePrompt(null)
                }}
              />
            )
          : null}
      </ModalPresence>

      <ModalPresence>
        {deletePrompt
          ? (
              <DeleteConfirmDialog
                prompt={deletePrompt}
                dontAsk={dontAsk}
                onDontAsk={setDontAsk}
                onCancel={() => setDeletePrompt(null)}
                onConfirm={confirmDelete}
              />
            )
          : null}
      </ModalPresence>

      <ModalPresence>
        {delPrompt
          ? (
              <PaperDeleteDialog
                count={1}
                onConfirm={() => {
                  const id = delPrompt.id
                  setSelected((prev) => {
                    if (!prev.has(id))
                      return prev
                    const next = new Set(prev)
                    next.delete(id)
                    return next
                  })
                  setExcluded((prev) => {
                    if (!prev.has(id))
                      return prev
                    const next = new Set(prev)
                    next.delete(id)
                    return next
                  })
                  void deletePaper(id)
                  setDelPrompt(null)
                }}
                onCancel={() => setDelPrompt(null)}
              />
            )
          : null}
      </ModalPresence>

      <ModalPresence>
        {overleafPaperId && (
          <OverleafProjectDialog
            key={overleafPaperId}
            paperId={overleafPaperId}
            onClose={() => setOverleafPaperId(null)}
            onImported={({ directory, fileName }) => {
              setOverleafPaperId(null)
              activatePaper(overleafPaperId, allowMultipleExpanded)
              void queryClient.invalidateQueries({ queryKey: overleafBindingsQueryOptions.queryKey })
              toast.success(`已导入并绑定「${directory}」`)
              void window.api.openReader(overleafPaperId, fileName).catch((error: unknown) => {
                toast.error(`打开 LaTeX 工作区失败：${error instanceof Error
                  ? error.message
                  : String(error)}`)
              })
            }}
          />
        )}
      </ModalPresence>

      <ModalPresence>
        {folderDeletePrompt
          ? (
              <ConfirmDialog
                title="删除文件夹？"
                confirmText="移入回收站"
                busy={folderDeleteBusy}
                onConfirm={() => void confirmDeleteAttachmentFolder()}
                onCancel={() => setFolderDeletePrompt(null)}
              >
                <div className={cn('break-all', skin.container7)}>
                  {folderDeletePrompt.path}
                </div>
              </ConfirmDialog>
            )
          : null}
      </ModalPresence>
    </div>
  )
}

/**
 * @description rail 标签区块：树形缩进展示、同级拖拽排序、含子孙聚合计数；只读导航（不新建/改名/删除）。
 */

import { closestCenter, type CollisionDetection, DndContext, type DragEndEvent, type DragOverEvent, DragOverlay, type DragStartEvent, MeasuringStrategy, PointerSensor, useDraggable, useDroppable, useSensor, useSensors } from '@dnd-kit/core'
import { arrayMove } from '@dnd-kit/sortable'
import * as ContextMenu from '@radix-ui/react-context-menu'
import RailEmptyCard from '@renderer/app/components/RailEmptyCard'
import { useApp } from '@renderer/app/hooks/useApp'
import { useRailRowHeight } from '@renderer/app/hooks/useRailRowHeight'
import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import { useUiStore } from '@renderer/store/store'
import { MENU_PANEL_CLS, menuItemCls } from '@renderer/styles/menu'
import { buildTagIndex } from '@shared/lib/paperOrder'
import { derivedTagColor, effectiveTagColor, tagChipFace } from '@shared/lib/tagColor'
import { tagChildrenIndex } from '@shared/lib/tagTree'
import { type Tag } from '@shared/types'
import { ChevronDown, ChevronRight, GripVertical, Tag as TagIcon, Tags } from 'lucide-react'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { List, useListRef } from 'react-window'

// react-window v2 的 List 泛型较重，按项目现有虚拟列表用法透传。
const ListAny = List as unknown as React.ComponentType<Record<string, unknown>>

interface TagTreeRowData {
  tag: Tag
  depth: number
  count: number
  hasChildren: boolean
  expanded: boolean
  parentId: string | null
  /** 有效色（显式/继承/派生，HEX）：行图标染色用 */
  color: string
}

interface TagDragData {
  tagId: string
  parentId: string | null
}

interface SortSession {
  tagId: string
  parentId: string | null
  originalIds: string[]
}

interface RowAriaAttributes {
  'aria-posinset': number
  'aria-setsize': number
  'role': 'listitem'
}

/**
 * @description 标签首字圆片文字：取名称首个码点。
 */
function tagInitial(name: string): string {
  return [
    ...name.trim(),
  ][0] ?? '?'
}

/**
 * @description 比较两个标签 id 顺序是否完全相同。
 */
function sameOrder(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

/**
 * @description 展开标签树中的一个可拖拽行。
 */
function TagTreeRow({
  row,
  active,
  canInteract,
  focused,
  keyboardSorting,
  onOpen,
  onToggle,
  onFocus,
  onKeyDown,
  registerHandle,
}: {
  row: TagTreeRowData
  active: boolean
  canInteract: boolean
  focused: boolean
  keyboardSorting: boolean
  onOpen: () => void
  onToggle: () => void
  onFocus: () => void
  onKeyDown: (event: React.KeyboardEvent<HTMLSpanElement>) => void
  registerHandle: (tagId: string, node: HTMLSpanElement | null) => void
}) {
  const dragData = { tagId: row.tag.id, parentId: row.parentId } satisfies TagDragData
  const {
    attributes,
    listeners,
    isDragging,
    setNodeRef: setDraggableNodeRef,
    setActivatorNodeRef,
  } = useDraggable({
    id: row.tag.id,
    data: dragData,
    disabled: !canInteract || keyboardSorting,
    attributes: {
      tabIndex: focused
        ? 0
        : -1,
    },
  })
  const { isOver, setNodeRef: setDroppableNodeRef } = useDroppable({
    id: row.tag.id,
    data: dragData,
    disabled: !canInteract || keyboardSorting,
  })
  const setRowRef = useCallback(
    (node: HTMLDivElement | null) => {
      setDraggableNodeRef(node)
      setDroppableNodeRef(node)
    },
    [setDraggableNodeRef, setDroppableNodeRef],
  )
  const setHandleRef = useCallback(
    (node: HTMLSpanElement | null) => {
      setActivatorNodeRef(node)
      registerHandle(row.tag.id, node)
    },
    [registerHandle, row.tag.id, setActivatorNodeRef],
  )

  return (
    <div
      ref={setRowRef}
      style={{ paddingLeft: `calc(${row.depth} * 0.75rem)` }}
      role="button"
      tabIndex={-1}
      aria-label={`标签 ${row.tag.name}`}
      aria-pressed={active}
      title={row.tag.name}
      onClick={onOpen}
      className={cn(
        'group relative flex h-8.5 w-full cursor-pointer items-center overflow-hidden rounded-md border-0 bg-transparent p-0 text-base whitespace-nowrap text-muted transition-colors hover:bg-hover hover:text-text',
        active && 'bg-selected text-text',
        isOver && 'bg-hover',
        isDragging && 'opacity-30',
      )}
    >
      {active
        ? (
            <span className="pointer-events-none absolute top-1/2 left-0 h-4 w-0.5 -translate-y-1/2 rounded-full bg-accent" />
          )
        : null}
      <span className="flex h-full w-5 flex-none items-center justify-center">
        {row.hasChildren
          ? (
              <Button
                variant="ghost"
                type="button"
                className="flex size-5 cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0 text-faint hover:bg-hover hover:text-text"
                aria-label={row.expanded
                  ? `收起 ${row.tag.name}`
                  : `展开 ${row.tag.name}`}
                aria-expanded={row.expanded}
                onClick={(event) => {
                  event.stopPropagation()
                  onToggle()
                }}
              >
                {row.expanded
                  ? <ChevronDown size={12} />
                  : <ChevronRight size={12} />}
              </Button>
            )
          : null}
      </span>
      <span
        id={`tag-tree-handle-${row.tag.id}`}
        ref={setHandleRef}
        className="relative flex h-full w-6 flex-none touch-none items-center justify-center"
        onFocus={onFocus}
        onKeyDown={onKeyDown}
        {...attributes}
        {...(listeners ?? {})}
        aria-pressed={active || keyboardSorting || isDragging}
      >
        <TagIcon
          size={14}
          className="shrink-0 transition-opacity group-hover:opacity-0"
          style={{ color: row.color }}
        />
        <GripVertical
          size={13}
          className="absolute cursor-grab text-faint opacity-0 transition-opacity group-hover:opacity-100 active:cursor-grabbing"
        />
      </span>
      <span className="min-w-0 flex-1 truncate pr-2 pl-1 text-left">{row.tag.name}</span>
      <span className="mx-1 flex-none text-2xs leading-[1.4] text-faint tabular-nums">
        {row.count}
      </span>
    </div>
  )
}

interface TagTreeListRowProps {
  ariaAttributes: RowAriaAttributes
  index: number
  style: React.CSSProperties
  rows: TagTreeRowData[]
  activeTagId: string | null
  view: string
  canInteract: boolean
  focusedTagId: string | null
  keyboardTagId: string | null
  onOpenTag: (tagId: string) => void
  onToggleTag: (tagId: string) => void
  onFocusTag: (tagId: string) => void
  onKeyDown: (tagId: string, index: number, event: React.KeyboardEvent<HTMLSpanElement>) => void
  registerHandle: (tagId: string, node: HTMLSpanElement | null) => void
}

/**
 * @description 将虚拟行槽位映射为一条标签树行。
 */
function TagTreeListRow({
  ariaAttributes,
  index,
  style,
  rows,
  activeTagId,
  view,
  canInteract,
  focusedTagId,
  keyboardTagId,
  onOpenTag,
  onToggleTag,
  onFocusTag,
  onKeyDown,
  registerHandle,
}: TagTreeListRowProps) {
  const row = rows[index]
  if (!row)
    return null

  return (
    <div
      {...ariaAttributes}
      style={{ ...style, transition: 'top 120ms ease-out' }}
      className="absolute overflow-hidden"
    >
      <TagTreeRow
        row={row}
        active={view === 'tag' && activeTagId === row.tag.id}
        canInteract={canInteract}
        focused={focusedTagId === row.tag.id || (!focusedTagId && index === 0)}
        keyboardSorting={keyboardTagId === row.tag.id}
        onOpen={() => onOpenTag(row.tag.id)}
        onToggle={() => onToggleTag(row.tag.id)}
        onFocus={() => onFocusTag(row.tag.id)}
        onKeyDown={event => onKeyDown(row.tag.id, index, event)}
        registerHandle={registerHandle}
      />
    </div>
  )
}

function VirtualTagTree({
  rows,
  roots,
  childrenByParent,
  view,
  activeTagId,
  canInteract,
  rowHeight,
  onOpenTag,
  onToggleTag,
  reorderTags,
  previewTagsOrder,
}: {
  rows: TagTreeRowData[]
  roots: Tag[]
  childrenByParent: Map<string, Tag[]>
  view: string
  activeTagId: string | null
  canInteract: boolean
  rowHeight: number
  onOpenTag: (tagId: string) => void
  onToggleTag: (tagId: string) => void
  reorderTags: (parentId: string | null, ids: string[]) => Promise<void>
  previewTagsOrder: (parentId: string | null, ids: string[]) => void
}): React.JSX.Element {
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const listRef = useListRef(null!)
  const [focusedTagId, setFocusedTagId] = useState<string | null>(null)
  const [keyboardSession, setKeyboardSession] = useState<SortSession | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const [renderedRange, setRenderedRange] = useState({ startIndex: 0, stopIndex: -1 })
  const handleRefsRef = useRef(new Map<string, HTMLSpanElement>())
  const pendingFocusIdRef = useRef<string | null>(null)
  const keyboardSessionRef = useRef<SortSession | null>(null)
  const pointerSessionRef = useRef<SortSession | null>(null)
  const [pointerTag, setPointerTag] = useState<Tag | null>(null)
  const tagById = useMemo(() => new Map(rows.map(({ tag }) => [tag.id, tag])), [rows])
  const rowIndexById = useMemo(
    () => new Map(rows.map((row, index) => [row.tag.id, index])),
    [rows],
  )

  const siblingsFor = useCallback(
    (parentId: string | null): Tag[] => (parentId
      ? childrenByParent.get(parentId) ?? []
      : roots),
    [childrenByParent, roots],
  )
  const siblingIdsFor = useCallback(
    (parentId: string | null): string[] => siblingsFor(parentId).map(tag => tag.id),
    [siblingsFor],
  )
  const registerHandle = useCallback((tagId: string, node: HTMLSpanElement | null) => {
    if (node)
      handleRefsRef.current.set(tagId, node)
    else handleRefsRef.current.delete(tagId)
  }, [])

  const onRowsRendered = useCallback((visible: { startIndex: number, stopIndex: number }) => {
    setRenderedRange(current =>
      current.startIndex === visible.startIndex && current.stopIndex === visible.stopIndex
        ? current
        : visible,
    )
  }, [])

  useEffect(() => {
    const tagId = pendingFocusIdRef.current
    if (!tagId)
      return
    const index = rowIndexById.get(tagId)
    if (index == null || index < renderedRange.startIndex || index > renderedRange.stopIndex)
      return
    const handle = handleRefsRef.current.get(tagId)
    if (handle) {
      handle.focus()
      pendingFocusIdRef.current = null
    }
  }, [renderedRange, rowIndexById])

  useEffect(() => {
    if (!keyboardSession)
      return
    const index = rowIndexById.get(keyboardSession.tagId)
    if (index != null)
      listRef.current.scrollToRow({ index, align: 'smart' })
  }, [keyboardSession, listRef, rowIndexById])

  const persistOrder = useCallback(
    (parentId: string | null, ids: string[]) => {
      void reorderTags(parentId, ids).catch((error: unknown) => {
        toast.error(String((error as Error)?.message ?? error))
      })
    },
    [reorderTags],
  )

  const setKeyboardSort = useCallback((session: SortSession | null) => {
    keyboardSessionRef.current = session
    setKeyboardSession(session)
  }, [])

  const cancelKeyboardSort = useCallback(() => {
    const session = keyboardSessionRef.current
    if (!session)
      return
    previewTagsOrder(session.parentId, session.originalIds)
    pendingFocusIdRef.current = session.tagId
    setFocusedTagId(session.tagId)
    setAnnouncement('已取消标签排序')
    setKeyboardSort(null)
  }, [previewTagsOrder, setKeyboardSort])

  const commitKeyboardSort = useCallback(() => {
    const session = keyboardSessionRef.current
    if (!session)
      return
    const ids = siblingIdsFor(session.parentId)
    if (!sameOrder(ids, session.originalIds))
      persistOrder(session.parentId, ids)
    pendingFocusIdRef.current = session.tagId
    setFocusedTagId(session.tagId)
    setAnnouncement('标签排序已保存')
    setKeyboardSort(null)
  }, [persistOrder, setKeyboardSort, siblingIdsFor])

  const startKeyboardSort = useCallback(
    (row: TagTreeRowData) => {
      const originalIds = siblingIdsFor(row.parentId)
      if (originalIds.length < 2) {
        setAnnouncement('此标签没有可排序的同级标签')
        return
      }
      const session = { tagId: row.tag.id, parentId: row.parentId, originalIds }
      pendingFocusIdRef.current = row.tag.id
      setFocusedTagId(row.tag.id)
      setAnnouncement(`开始移动 ${row.tag.name}，使用上下方向键调整，空格保存，Escape 取消`)
      setKeyboardSort(session)
      scrollElement?.focus()
    },
    [scrollElement, setKeyboardSort, siblingIdsFor],
  )

  const moveKeyboardSort = useCallback(
    (direction: -1 | 1) => {
      const session = keyboardSessionRef.current
      if (!session)
        return
      const ids = siblingIdsFor(session.parentId)
      const from = ids.indexOf(session.tagId)
      const to = from + direction
      if (from < 0 || to < 0 || to >= ids.length)
        return
      previewTagsOrder(session.parentId, arrayMove(ids, from, to))
      setAnnouncement(`${tagById.get(session.tagId)?.name ?? '标签'}，第 ${to + 1} 项，共 ${ids.length} 项`)
    },
    [previewTagsOrder, siblingIdsFor, tagById],
  )

  const handleViewportKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const session = keyboardSessionRef.current
      if (!session)
        return
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault()
        moveKeyboardSort(event.key === 'ArrowUp'
          ? -1
          : 1)
      }
      else if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault()
        commitKeyboardSort()
      }
      else if (event.key === 'Escape') {
        event.preventDefault()
        cancelKeyboardSort()
      }
    },
    [cancelKeyboardSort, commitKeyboardSort, moveKeyboardSort],
  )

  const focusRow = useCallback(
    (index: number) => {
      const row = rows[index]
      if (!row)
        return
      pendingFocusIdRef.current = row.tag.id
      setFocusedTagId(row.tag.id)
      listRef.current.scrollToRow({ index, align: 'smart' })
    },
    [listRef, rows],
  )

  const handleRowKeyDown = useCallback(
    (tagId: string, index: number, event: React.KeyboardEvent<HTMLSpanElement>) => {
      if (!canInteract || keyboardSessionRef.current)
        return
      if (event.key === ' ') {
        event.preventDefault()
        event.stopPropagation()
        const row = rows[index]
        if (row?.tag.id === tagId)
          startKeyboardSort(row)
      }
      else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        event.stopPropagation()
        focusRow(index + (event.key === 'ArrowDown'
          ? 1
          : -1))
      }
      else if (event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        onOpenTag(tagId)
      }
    },
    [
      canInteract,
      focusRow,
      onOpenTag,
      rows,
      startKeyboardSort,
    ],
  )

  const collisionDetection = useCallback<CollisionDetection>((args) => {
    const activeData = args.active.data.current as TagDragData | undefined
    if (!activeData)
      return []
    const siblings = args.droppableContainers.filter((container) => {
      const data = container.data.current as TagDragData | undefined
      return data?.parentId === activeData.parentId
    })
    return closestCenter({ ...args, droppableContainers: siblings })
  }, [])

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      const data = event.active.data.current as TagDragData | undefined
      if (!data)
        return
      pointerSessionRef.current = {
        tagId: data.tagId,
        parentId: data.parentId,
        originalIds: siblingIdsFor(data.parentId),
      }
      setPointerTag(tagById.get(data.tagId) ?? null)
    },
    [siblingIdsFor, tagById],
  )

  const handleDragOver = useCallback(
    (event: DragOverEvent) => {
      const activeData = event.active.data.current as TagDragData | undefined
      const overData = event.over?.data.current as TagDragData | undefined
      if (!activeData || !overData || activeData.parentId !== overData.parentId)
        return
      const ids = siblingIdsFor(activeData.parentId)
      const from = ids.indexOf(activeData.tagId)
      const to = ids.indexOf(overData.tagId)
      if (from < 0 || to < 0 || from === to)
        return
      previewTagsOrder(activeData.parentId, arrayMove(ids, from, to))
    },
    [previewTagsOrder, siblingIdsFor],
  )

  const finishPointerSort = useCallback(
    (dropData: TagDragData | null) => {
      const session = pointerSessionRef.current
      pointerSessionRef.current = null
      setPointerTag(null)
      if (!session)
        return
      if (!dropData || dropData.parentId !== session.parentId) {
        previewTagsOrder(session.parentId, session.originalIds)
        return
      }
      const ids = siblingIdsFor(session.parentId)
      if (!sameOrder(ids, session.originalIds))
        persistOrder(session.parentId, ids)
    },
    [persistOrder, previewTagsOrder, siblingIdsFor],
  )

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const overData = event.over?.data.current as TagDragData | undefined
      finishPointerSort(overData ?? null)
    },
    [finishPointerSort],
  )

  const handleDragCancel = useCallback(() => finishPointerSort(null), [finishPointerSort])

  useEffect(() => {
    if (canInteract)
      return
    cancelKeyboardSort()
    if (pointerSessionRef.current)
      finishPointerSort(null)
  }, [canInteract, cancelKeyboardSort, finishPointerSort])

  const rowKey = useCallback((index: number, data: { rows: TagTreeRowData[] }) => {
    return data.rows[index]?.tag.id ?? index
  }, [])
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    }),
  )
  const rowProps = useMemo(
    () => ({
      rows,
      activeTagId,
      view,
      canInteract,
      focusedTagId,
      keyboardTagId: keyboardSession?.tagId ?? null,
      onOpenTag,
      onToggleTag,
      onFocusTag: setFocusedTagId,
      onKeyDown: handleRowKeyDown,
      registerHandle,
    }),
    [
      activeTagId,
      canInteract,
      focusedTagId,
      handleRowKeyDown,
      keyboardSession?.tagId,
      onOpenTag,
      onToggleTag,
      registerHandle,
      rows,
      view,
    ],
  )

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      measuring={{
        droppable: { strategy: MeasuringStrategy.Always },
      }}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <div
        ref={setScrollElement}
        className="no-scrollbar size-full min-h-0 overflow-y-auto"
        aria-label="标签树"
        tabIndex={0}
        onKeyDown={handleViewportKeyDown}
      >
        {scrollElement && rows.length > 0
          ? (
              <ListAny
                listRef={listRef}
                scrollElement={scrollElement}
                rowComponent={TagTreeListRow}
                rowCount={rows.length}
                rowHeight={rowHeight}
                rowProps={rowProps}
                rowKey={rowKey}
                defaultHeight={600}
                overscanCount={8}
                onRowsRendered={onRowsRendered}
              />
            )
          : null}
        <div className="sr-only" aria-live="assertive" aria-atomic="true">
          {announcement}
        </div>
      </div>
      <DragOverlay dropAnimation={null}>
        {pointerTag
          ? (
              <div className="flex h-8.5 items-center gap-2 rounded-md bg-panel px-2 text-sm text-text shadow-pb">
                <TagIcon
                  size={14}
                  style={{
                    color: effectiveTagColor(pointerTag, tagById),
                  }}
                />
                <span className="max-w-56 truncate">{pointerTag.name}</span>
              </div>
            )
          : null}
      </DragOverlay>
    </DndContext>
  )
}

const MemoizedVirtualTagTree = React.memo(VirtualTagTree)

interface CompactRootRowProps {
  ariaAttributes: RowAriaAttributes
  index: number
  style: React.CSSProperties
  roots: Tag[]
  /** 标签 id → 有效色（收起态圆片淡彩底用） */
  colorById: Map<string, string>
  activeTagId: string | null
  view: string
  focusedTagId: string | null
  onOpenTag: (tagId: string) => void
  onFocusTag: (tagId: string) => void
  onKeyDown: (tagId: string, index: number, event: React.KeyboardEvent<HTMLButtonElement>) => void
}

/**
 * @description 将虚拟行槽位映射为收起态的顶级标签圆片。
 */
function CompactRootRow({
  ariaAttributes,
  index,
  style,
  roots,
  colorById,
  activeTagId,
  view,
  focusedTagId,
  onOpenTag,
  onFocusTag,
  onKeyDown,
}: CompactRootRowProps) {
  const tag = roots[index]
  if (!tag)
    return null
  const active = view === 'tag' && activeTagId === tag.id

  return (
    <div {...ariaAttributes} style={style} className="absolute flex justify-center px-2">
      <Button
        variant="ghost"
        type="button"
        id={`compact-tag-root-${tag.id}`}
        className="flex h-8.5 w-8 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 transition-colors hover:bg-hover"
        aria-label={`标签 ${tag.name}`}
        aria-pressed={active}
        title={tag.name}
        tabIndex={focusedTagId === tag.id || (!focusedTagId && index === 0)
          ? 0
          : -1}
        onFocus={() => onFocusTag(tag.id)}
        onKeyDown={event => onKeyDown(tag.id, index, event)}
        onClick={() => onOpenTag(tag.id)}
      >
        <span
          className={cn(
            'flex size-6 flex-none items-center justify-center rounded-full border text-xs leading-none',
            active
              ? 'border-transparent bg-selected text-text'
              : 'border-transparent',
          )}
          style={active
            ? undefined
            : tagChipFace(colorById.get(tag.id) ?? derivedTagColor(tag.id))}
          aria-hidden="true"
        >
          {tagInitial(tag.name)}
        </span>
      </Button>
    </div>
  )
}

function CompactRootList({
  roots,
  colorById,
  activeTagId,
  view,
  rowHeight,
  onOpenTag,
}: {
  roots: Tag[]
  colorById: Map<string, string>
  activeTagId: string | null
  view: string
  rowHeight: number
  onOpenTag: (tagId: string) => void
}) {
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const [focusedTagId, setFocusedTagId] = useState<string | null>(null)
  const [renderedRange, setRenderedRange] = useState({ startIndex: 0, stopIndex: -1 })
  const listRef = useListRef(null!)
  const pendingFocusIdRef = useRef<string | null>(null)
  const rowIndexById = useMemo(
    () => new Map(roots.map((tag, index) => [tag.id, index])),
    [roots],
  )

  const onRowsRendered = useCallback((visible: { startIndex: number, stopIndex: number }) => {
    setRenderedRange(current =>
      current.startIndex === visible.startIndex && current.stopIndex === visible.stopIndex
        ? current
        : visible,
    )
  }, [])
  const focusRoot = useCallback(
    (index: number) => {
      const tag = roots[index]
      if (!tag)
        return
      pendingFocusIdRef.current = tag.id
      setFocusedTagId(tag.id)
      listRef.current.scrollToRow({ index, align: 'smart' })
    },
    [listRef, roots],
  )
  const handleRowKeyDown = useCallback(
    (tagId: string, index: number, event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
        return
      if (roots[index]?.id !== tagId)
        return
      event.preventDefault()
      event.stopPropagation()
      focusRoot(index + (event.key === 'ArrowDown'
        ? 1
        : -1))
    },
    [focusRoot, roots],
  )
  const rowKey = useCallback((index: number, data: { roots: Tag[] }) => {
    return data.roots[index]?.id ?? index
  }, [])
  const rowProps = useMemo(
    () => ({
      roots,
      colorById,
      activeTagId,
      view,
      focusedTagId,
      onOpenTag,
      onFocusTag: setFocusedTagId,
      onKeyDown: handleRowKeyDown,
    }),
    [
      activeTagId,
      colorById,
      focusedTagId,
      handleRowKeyDown,
      onOpenTag,
      roots,
      view,
    ],
  )

  useEffect(() => {
    const tagId = pendingFocusIdRef.current
    if (!tagId)
      return
    const index = rowIndexById.get(tagId)
    if (index == null || index < renderedRange.startIndex || index > renderedRange.stopIndex)
      return
    const handle = document.getElementById(`compact-tag-root-${tagId}`)
    if (handle instanceof HTMLButtonElement) {
      handle.focus()
      pendingFocusIdRef.current = null
    }
  }, [renderedRange, rowIndexById])

  const rowRenderer = useCallback(
    (props: CompactRootRowProps) => (
      <CompactRootRow
        {...props}
        onKeyDown={handleRowKeyDown}
        onFocusTag={setFocusedTagId}
      />
    ),
    [handleRowKeyDown],
  )

  if (roots.length === 0)
    return <div className="min-h-0 flex-1" />

  return (
    <div ref={setScrollElement} className="no-scrollbar min-h-0 flex-1 overflow-y-auto">
      {scrollElement
        ? (
            <ListAny
              listRef={listRef}
              scrollElement={scrollElement}
              rowComponent={rowRenderer}
              rowCount={roots.length}
              rowHeight={rowHeight}
              rowProps={rowProps}
              rowKey={rowKey}
              defaultHeight={600}
              overscanCount={8}
              onRowsRendered={onRowsRendered}
            />
          )
        : null}
    </div>
  )
}

/**
 * @description 标签区块：支持隐藏区块；展开态显示树形列表，收起态显示顶级标签圆片。
 */
export default function TagsSection({ sideOpen, onHide }: { sideOpen: boolean, onHide: () => void }) {
  const view = useUiStore(state => state.view)
  const activeTagId = useUiStore(state => state.activeTagId)
  const tagsCollapsed = useUiStore(state => state.tagsCollapsed)
  const tagExpanded = useUiStore(state => state.tagExpanded)
  const { tags, tagCounts, openTag, setSideOpen, toggleTagsCollapsed, toggleTagExpanded, reorderTags, previewTagsOrder } = useApp()

  const { roots, children } = useMemo(() => tagChildrenIndex(tags), [tags])
  const counts = useMemo(() => new Map(Object.entries(tagCounts)), [tagCounts])
  /** 标签 id → 有效色（树行图标与收起态圆片共用） */
  const colorById = useMemo(() => {
    const index = buildTagIndex(tags)
    return new Map(tags.map(t => [
      t.id,
      effectiveTagColor(t, index),
    ] as const))
  }, [tags])
  const rowHeight = useRailRowHeight()
  const rows = useMemo(() => {
    const result: TagTreeRowData[] = []
    const appendLevel = (siblings: Tag[], depth: number): void => {
      for (const tag of siblings) {
        const kids = children.get(tag.id) ?? []
        const expanded = tagExpanded.has(tag.id)
        result.push({
          tag,
          depth,
          count: counts.get(tag.id) ?? 0,
          hasChildren: kids.length > 0,
          expanded,
          parentId: tag.parentId ?? null,
          color: colorById.get(tag.id) ?? derivedTagColor(tag.id),
        })
        if (expanded && kids.length > 0)
          appendLevel(kids, depth + 1)
      }
    }
    appendLevel(roots, 0)
    return result
  }, [
    children,
    colorById,
    counts,
    roots,
    tagExpanded,
  ])
  const treeVisible = sideOpen && !tagsCollapsed

  return (
    <div
      className={cn(
        'relative flex flex-col gap-0.5 px-2',
        tagsCollapsed ? 'flex-none' : 'max-h-max min-h-0 flex-1',
      )}
      aria-label="标签"
    >
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>
          {!sideOpen
            ? (
                <Button
                  variant="ghost"
                  type="button"
                  className="mx-auto flex h-8.5 w-8 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted transition-colors hover:bg-hover hover:text-text"
                  aria-label="标签"
                  title="标签"
                  onClick={() => {
                    setSideOpen(true)
                    if (tagsCollapsed)
                      toggleTagsCollapsed()
                  }}
                >
                  <Tags size={17} className="shrink-0" />
                </Button>
              )
            : (
                <div className="flex h-6.5 flex-none items-center">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="size-5 flex-none [&_svg]:size-3"
                    aria-label={tagsCollapsed ? '展开标签' : '收起标签'}
                    aria-expanded={!tagsCollapsed}
                    title={tagsCollapsed ? '展开标签' : '收起标签'}
                    onClick={toggleTagsCollapsed}
                  >
                    {tagsCollapsed
                      ? <ChevronRight size={13} />
                      : <ChevronDown size={13} />}
                  </Button>
                  <span className="truncate pl-0.5 text-xs font-medium tracking-wide text-faint uppercase">
                    标签
                  </span>
                </div>
              )}
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className={MENU_PANEL_CLS}>
            <ContextMenu.Item className={menuItemCls(false)} onSelect={onHide}>
              隐藏
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>

      {!sideOpen && !tagsCollapsed
        ? (
            <CompactRootList
              roots={roots}
              colorById={colorById}
              activeTagId={activeTagId}
              view={view}
              rowHeight={rowHeight}
              onOpenTag={openTag}
            />
          )
        : null}

      <div
        className={cn('min-h-0 flex-1 overflow-hidden', !treeVisible && 'hidden')}
        aria-hidden={!treeVisible}
      >
        {tags.length === 0
          ? (
              <RailEmptyCard icon={TagIcon} label="暂无标签" />
            )
          : (
              <MemoizedVirtualTagTree
                rows={rows}
                roots={roots}
                childrenByParent={children}
                view={view}
                activeTagId={activeTagId}
                canInteract={treeVisible}
                rowHeight={rowHeight}
                onOpenTag={openTag}
                onToggleTag={toggleTagExpanded}
                reorderTags={reorderTags}
                previewTagsOrder={previewTagsOrder}
              />
            )}
      </div>
    </div>
  )
}

import type { CollisionDetection, DragEndEvent, DragOverEvent, DragStartEvent } from '@dnd-kit/core'
import type { Group } from '@shared/types'
import type React from 'react'
import {
  closestCenter,

  DndContext,

  DragOverlay,

  MeasuringStrategy,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import * as ContextMenu from '@radix-ui/react-context-menu'
import {
  ChevronDown,
  ChevronRight,
  Folder,
  GripVertical,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { List, useListRef } from 'react-window'
import { useRailRowHeight } from '@/app/hooks/useRailRowHeight'
import { Button } from '@/components/ui/Button'
import { cn } from '@/lib/cn'
import { isImeComposing } from '@/lib/imeGuard'
import { INLINE_INPUT_CLS } from '@/styles/formField'
import { MENU_PANEL_CLS, menuItemCls } from '@/styles/menu'
import RailEmptyCard from './RailEmptyCard'

const ListAny = List as unknown as React.ComponentType<Record<string, unknown>>

interface RowAriaAttributes {
  'aria-posinset': number
  'aria-setsize': number
  'role': 'listitem'
}

interface SortSession {
  groupId: string
  originalIds: string[]
}

interface GroupSectionProps {
  groups: Group[]
  groupCounts: Map<string, number>
  view: string
  activeGroupId: string | null
  sideOpen: boolean
  groupsCollapsed: boolean
  onHide: () => void
  onExpandRail: () => void
  onToggleCollapsed: () => void
  openGroup: (groupId: string) => void
  addGroup: (name: string) => Promise<Group>
  renameGroup: (groupId: string, name: string) => Promise<Group>
  deleteGroup: (groupId: string) => Promise<boolean>
  reorderGroups: (ids: string[]) => Promise<void>
  previewGroupsOrder: (ids: string[]) => void
}

interface GroupRowProps {
  group: Group
  memberCount: number
  active: boolean
  sideOpen: boolean
  editing: boolean
  editName: string
  confirming: boolean
  focused: boolean
  keyboardSorting: boolean
  onOpen: () => void
  onFocus: () => void
  onRowKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void
  onHandleKeyDown: (event: React.KeyboardEvent<HTMLSpanElement>) => void
  onStartRename: () => void
  onEditNameChange: (value: string) => void
  onCommitRename: () => void
  onCancelRename: () => void
  onRequestDelete: () => void
  onConfirmDelete: () => void
  onCancelDelete: () => void
}

/**
 * @description 分组首字圆片文字：取名称首个码点。
 */
function groupInitial(name: string): string {
  return [
    ...name.trim(),
  ][0] ?? '?'
}

function labelCls(open: boolean) {
  return `min-w-0 flex-1 truncate text-left transition-opacity duration-150 ${
    open ? 'pl-1 pr-2 opacity-100' : 'pl-0 pr-0 opacity-0'
  }`
}

/**
 * @description 比较两个分组 id 顺序是否完全相同。
 */
function sameOrder(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

/**
 * @description 单个可排序分组行。
 */
function GroupRow({
  group,
  memberCount,
  active,
  sideOpen,
  editing,
  editName,
  confirming,
  focused,
  keyboardSorting,
  onOpen,
  onFocus,
  onRowKeyDown,
  onHandleKeyDown,
  onStartRename,
  onEditNameChange,
  onCommitRename,
  onCancelRename,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: GroupRowProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: group.id,
    data: { groupId: group.id },
    disabled: !sideOpen || editing || keyboardSorting,
  })

  return (
    <div
      id={`group-row-${group.id}`}
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
      role="button"
      tabIndex={focused
        ? 0
        : -1}
      aria-label={`分组 ${group.name}`}
      aria-pressed={active}
      title={group.name}
      onFocus={onFocus}
      onClick={onOpen}
      onKeyDown={onRowKeyDown}
      className={cn(
        'group relative flex h-[2.125rem] w-full items-center overflow-hidden whitespace-nowrap rounded-md border-0 bg-transparent p-0 text-base text-muted transition-colors hover:bg-hover hover:text-text',
        active && 'bg-selected text-text',
        sideOpen && !editing && 'cursor-pointer',
        isDragging && 'z-10 opacity-70 shadow-sm',
      )}
    >
      {active
        ? (
            <span className="pointer-events-none absolute left-0 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-accent" />
          )
        : null}

      <span
        id={`group-handle-${group.id}`}
        ref={sideOpen && !editing
          ? setActivatorNodeRef
          : undefined}
        className="relative flex h-full w-8 flex-none items-center justify-center touch-none"
        {...(sideOpen && !editing
          ? {
              ...attributes,
              ...listeners,
            }
          : {})}
        onFocus={onFocus}
        onKeyDown={onHandleKeyDown}
        aria-label={sideOpen
          ? `排序分组 ${group.name}`
          : undefined}
      >
        {sideOpen
          ? (
              <>
                <Folder size={15} className="shrink-0 transition-opacity group-hover:opacity-0" />
                <GripVertical
                  size={14}
                  className="absolute cursor-grab text-faint opacity-0 transition-opacity group-hover:opacity-100 active:cursor-grabbing"
                />
              </>
            )
          : (
              <span
                className={cn(
                  'flex h-6 w-6 flex-none items-center justify-center rounded-full border text-xs leading-none',
                  active
                    ? 'border-transparent bg-selected text-text'
                    : 'border-chipborder bg-chipbg text-muted',
                )}
                aria-hidden="true"
              >
                {groupInitial(group.name)}
              </span>
            )}
      </span>

      {editing
        ? (
            <input
              className={INLINE_INPUT_CLS}
              value={editName}
              autoFocus
              onClick={event => event.stopPropagation()}
              onChange={event => onEditNameChange(event.target.value)}
              onBlur={onCommitRename}
              onKeyDown={(event) => {
                if (isImeComposing(event))
                  return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  onCommitRename()
                }
                else if (event.key === 'Escape') {
                  event.preventDefault()
                  onCancelRename()
                }
              }}
            />
          )
        : (
            <span className={labelCls(sideOpen)}>{group.name}</span>
          )}

      {!editing
        ? (
            confirming
              ? (
                  <span className="flex flex-none items-center gap-0.5 pr-1">
                    <Button
                      variant="destructive"
                      type="button"
                      className="cursor-pointer rounded border-0 bg-transparent px-1 py-0.5 text-2xs leading-none text-danger-text hover:bg-danger-soft"
                      onClick={(event) => {
                        event.stopPropagation()
                        onConfirmDelete()
                      }}
                    >
                      删除
                    </Button>
                    <Button
                      variant="ghost"
                      type="button"
                      className="cursor-pointer rounded border-0 bg-transparent px-1 py-0.5 text-2xs leading-none text-muted hover:bg-hover"
                      onClick={(event) => {
                        event.stopPropagation()
                        onCancelDelete()
                      }}
                    >
                      取消
                    </Button>
                  </span>
                )
              : (
                  <>
                    <span
                      className={cn(
                        'flex-none text-2xs leading-[1.4] tabular-nums text-faint transition-opacity duration-150 group-hover:hidden',
                        sideOpen ? 'opacity-100' : 'opacity-0',
                      )}
                    >
                      {memberCount}
                    </span>
                    {sideOpen
                      ? (
                          <span className="hidden flex-none items-center gap-0.5 pr-1 group-hover:flex">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              className="size-5 [&_svg]:size-3"
                              aria-label={`重命名分组 ${group.name}`}
                              title="重命名"
                              onClick={(event) => {
                                event.stopPropagation()
                                onStartRename()
                              }}
                            >
                              <Pencil size={12} />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              className="size-5 text-faint hover:bg-danger-soft hover:text-danger-text [&_svg]:size-3"
                              aria-label={`删除分组 ${group.name}`}
                              title="删除"
                              onClick={(event) => {
                                event.stopPropagation()
                                onRequestDelete()
                              }}
                            >
                              <Trash2 size={12} />
                            </Button>
                          </span>
                        )
                      : null}
                  </>
                )
          )
        : null}
    </div>
  )
}

interface GroupListRowProps {
  ariaAttributes: RowAriaAttributes
  index: number
  style: React.CSSProperties
  groups: Group[]
  groupCounts: Map<string, number>
  activeGroupId: string | null
  view: string
  sideOpen: boolean
  editingId: string | null
  editName: string
  pendingDelete: string | null
  focusedGroupId: string | null
  keyboardGroupId: string | null
  onOpenGroup: (groupId: string) => void
  onFocusGroup: (groupId: string) => void
  onRowKeyDown: (groupId: string, index: number, event: React.KeyboardEvent<HTMLDivElement>) => void
  onHandleKeyDown: (groupId: string, index: number, event: React.KeyboardEvent<HTMLSpanElement>) => void
  onStartRename: (groupId: string, name: string) => void
  onEditNameChange: (value: string) => void
  onCommitRename: () => void
  onCancelRename: () => void
  onRequestDelete: (groupId: string) => void
  onConfirmDelete: (groupId: string) => void
  onCancelDelete: () => void
}

/**
 * @description 将虚拟行槽位映射为一条分组行。
 */
function GroupListRow({
  ariaAttributes,
  index,
  style,
  groups,
  groupCounts,
  activeGroupId,
  view,
  sideOpen,
  editingId,
  editName,
  pendingDelete,
  focusedGroupId,
  keyboardGroupId,
  onOpenGroup,
  onFocusGroup,
  onRowKeyDown,
  onHandleKeyDown,
  onStartRename,
  onEditNameChange,
  onCommitRename,
  onCancelRename,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: GroupListRowProps) {
  const group = groups[index]
  if (!group)
    return null

  return (
    <div {...ariaAttributes} style={style} className="absolute overflow-hidden">
      <GroupRow
        group={group}
        memberCount={groupCounts.get(group.id) ?? 0}
        active={view === 'group' && activeGroupId === group.id}
        sideOpen={sideOpen}
        editing={editingId === group.id}
        editName={editName}
        confirming={pendingDelete === group.id}
        focused={focusedGroupId === group.id || (!focusedGroupId && index === 0)}
        keyboardSorting={keyboardGroupId === group.id}
        onOpen={() => onOpenGroup(group.id)}
        onFocus={() => onFocusGroup(group.id)}
        onRowKeyDown={event => onRowKeyDown(group.id, index, event)}
        onHandleKeyDown={event => onHandleKeyDown(group.id, index, event)}
        onStartRename={() => onStartRename(group.id, group.name)}
        onEditNameChange={onEditNameChange}
        onCommitRename={onCommitRename}
        onCancelRename={onCancelRename}
        onRequestDelete={() => onRequestDelete(group.id)}
        onConfirmDelete={() => onConfirmDelete(group.id)}
        onCancelDelete={onCancelDelete}
      />
    </div>
  )
}

/**
 * @description 分组侧栏：支持隐藏区块、隔离分组操作状态并虚拟化平铺分组列表。
 */
export default function GroupsSection({
  groups,
  groupCounts,
  view,
  activeGroupId,
  sideOpen,
  groupsCollapsed,
  onHide,
  onExpandRail,
  onToggleCollapsed,
  openGroup,
  addGroup,
  renameGroup,
  deleteGroup,
  reorderGroups,
  previewGroupsOrder,
}: GroupSectionProps) {
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const [focusedGroupIdState, setFocusedGroupIdState] = useState<string | null>(null)
  const [keyboardSession, setKeyboardSession] = useState<SortSession | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const [renderedRange, setRenderedRange] = useState({ startIndex: 0, stopIndex: -1 })
  const [pointerGroupId, setPointerGroupId] = useState<string | null>(null)
  const listRef = useListRef(null!)
  const rowHeight = useRailRowHeight()
  const keyboardSessionRef = useRef<SortSession | null>(null)
  const pointerSessionRef = useRef<SortSession | null>(null)
  const pendingFocusIdRef = useRef<string | null>(null)
  const rowIndexById = useMemo(
    () => new Map(groups.map((group, index) => [group.id, index])),
    [groups],
  )
  const focusedGroupId = focusedGroupIdState && rowIndexById.has(focusedGroupIdState)
    ? focusedGroupIdState
    : groups[0]?.id ?? null
  const groupIds = useMemo(() => groups.map(group => group.id), [groups])
  const canReorder = sideOpen && !groupsCollapsed
  const showGroupsPlaceholder = canReorder && groups.length === 0 && !creating

  const commitCreate = useCallback(async () => {
    const trimmed = name.trim() || '未命名分组'
    try {
      await addGroup(trimmed)
      setName('')
      setCreating(false)
    }
    catch (error) {
      toast.error(String((error as Error)?.message ?? error))
    }
  }, [addGroup, name])

  const startRename = useCallback((groupId: string, groupName: string) => {
    setPendingDelete(null)
    setEditingId(groupId)
    setEditName(groupName)
  }, [])

  const commitRename = useCallback(() => {
    const groupId = editingId
    if (!groupId)
      return
    const trimmed = editName.trim()
    const currentName = groups.find(group => group.id === groupId)?.name
    setEditingId(null)
    setEditName('')
    if (!trimmed || trimmed === currentName)
      return
    void renameGroup(groupId, trimmed).catch((error: unknown) => {
      toast.error(String((error as Error)?.message ?? error))
    })
  }, [
    editName,
    editingId,
    groups,
    renameGroup,
  ])

  const cancelRename = useCallback(() => {
    setEditingId(null)
    setEditName('')
  }, [])

  const confirmDelete = useCallback(
    (groupId: string) => {
      setPendingDelete(null)
      void deleteGroup(groupId).catch((error: unknown) => {
        toast.error(String((error as Error)?.message ?? error))
      })
    },
    [deleteGroup],
  )

  const handleOpenGroup = useCallback(
    (groupId: string) => {
      setPendingDelete(null)
      openGroup(groupId)
    },
    [openGroup],
  )

  const persistOrder = useCallback(
    (ids: string[]) => {
      void reorderGroups(ids).catch((error: unknown) => {
        toast.error(String((error as Error)?.message ?? error))
      })
    },
    [reorderGroups],
  )

  const focusGroup = useCallback(
    (index: number) => {
      const group = groups[index]
      if (!group)
        return
      pendingFocusIdRef.current = group.id
      setFocusedGroupIdState(group.id)
      listRef.current.scrollToRow({ index, align: 'smart' })
    },
    [groups, listRef],
  )

  const setKeyboardSort = useCallback((session: SortSession | null) => {
    keyboardSessionRef.current = session
    setKeyboardSession(session)
  }, [])

  const cancelKeyboardSort = useCallback((restoreFocus = true) => {
    const session = keyboardSessionRef.current
    if (!session)
      return
    previewGroupsOrder(session.originalIds)
    pendingFocusIdRef.current = restoreFocus ? session.groupId : null
    if (restoreFocus)
      setFocusedGroupIdState(session.groupId)
    setAnnouncement('已取消分组排序')
    setKeyboardSort(null)
  }, [previewGroupsOrder, setKeyboardSort])

  const commitKeyboardSort = useCallback(() => {
    const session = keyboardSessionRef.current
    if (!session)
      return
    if (!sameOrder(groupIds, session.originalIds))
      persistOrder(groupIds)
    pendingFocusIdRef.current = session.groupId
    setFocusedGroupIdState(session.groupId)
    setAnnouncement('分组排序已保存')
    setKeyboardSort(null)
  }, [groupIds, persistOrder, setKeyboardSort])

  const startKeyboardSort = useCallback(
    (groupId: string) => {
      if (groupIds.length < 2) {
        setAnnouncement('至少需要两个分组才能排序')
        return
      }
      const session = { groupId, originalIds: groupIds }
      setFocusedGroupIdState(groupId)
      const groupName = groups.find(group => group.id === groupId)?.name ?? '分组'
      setAnnouncement(`开始移动 ${groupName}，使用上下方向键调整，空格保存，Escape 取消`)
      setKeyboardSort(session)
      scrollElement?.focus()
    },
    [
      groupIds,
      groups,
      scrollElement,
      setKeyboardSort,
    ],
  )

  const moveKeyboardSort = useCallback(
    (direction: -1 | 1) => {
      const session = keyboardSessionRef.current
      if (!session)
        return
      const ids = groups.map(group => group.id)
      const from = ids.indexOf(session.groupId)
      const to = from + direction
      if (from < 0 || to < 0 || to >= ids.length)
        return
      previewGroupsOrder(arrayMove(ids, from, to))
      const groupName = groups[from]?.name ?? '分组'
      setAnnouncement(`${groupName}，第 ${to + 1} 项，共 ${ids.length} 项`)
    },
    [groups, previewGroupsOrder],
  )

  const handleViewportKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const session = keyboardSessionRef.current
      if (session) {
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
        else if (event.key === 'Tab') {
          cancelKeyboardSort(false)
        }
        return
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
        return
      event.preventDefault()
      const index = focusedGroupId
        ? rowIndexById.get(focusedGroupId) ?? -1
        : -1
      focusGroup(index + (event.key === 'ArrowDown'
        ? 1
        : -1))
    },
    [
      cancelKeyboardSort,
      commitKeyboardSort,
      focusGroup,
      focusedGroupId,
      moveKeyboardSort,
      rowIndexById,
    ],
  )

  const handleRowKeyDown = useCallback(
    (groupId: string, index: number, event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget || keyboardSessionRef.current)
        return
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        event.stopPropagation()
        focusGroup(index + (event.key === 'ArrowDown'
          ? 1
          : -1))
      }
      else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        event.stopPropagation()
        setFocusedGroupIdState(groupId)
        handleOpenGroup(groupId)
      }
    },
    [focusGroup, handleOpenGroup],
  )

  const handleHandleKeyDown = useCallback(
    (groupId: string, index: number, event: React.KeyboardEvent<HTMLSpanElement>) => {
      if (!canReorder || keyboardSessionRef.current)
        return
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        startKeyboardSort(groupId)
      }
      else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        event.stopPropagation()
        focusGroup(index + (event.key === 'ArrowDown'
          ? 1
          : -1))
      }
    },
    [canReorder, focusGroup, startKeyboardSort],
  )

  const onRowsRendered = useCallback((visible: { startIndex: number, stopIndex: number }) => {
    setRenderedRange(current =>
      current.startIndex === visible.startIndex && current.stopIndex === visible.stopIndex
        ? current
        : visible,
    )
  }, [])

  useEffect(() => {
    const groupId = pendingFocusIdRef.current
    if (!groupId)
      return
    const index = rowIndexById.get(groupId)
    if (index == null || index < renderedRange.startIndex || index > renderedRange.stopIndex)
      return
    const target = sideOpen && editingId !== groupId
      ? document.getElementById(`group-handle-${groupId}`)
      : document.getElementById(`group-row-${groupId}`)
    if (target instanceof HTMLElement) {
      target.focus()
      pendingFocusIdRef.current = null
    }
  }, [
    editingId,
    focusedGroupId,
    keyboardSession,
    renderedRange,
    rowIndexById,
    sideOpen,
  ])

  useEffect(() => {
    const session = keyboardSession
    if (!session)
      return
    const index = rowIndexById.get(session.groupId)
    if (index != null)
      listRef.current.scrollToRow({ index, align: 'smart' })
  }, [
    groups,
    keyboardSession,
    listRef,
    rowIndexById,
  ])

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      pointerSessionRef.current = {
        groupId: String(event.active.id),
        originalIds: groupIds,
      }
      setPointerGroupId(String(event.active.id))
    },
    [groupIds],
  )

  const handleDragOver = useCallback(
    (event: DragOverEvent) => {
      const { active, over } = event
      if (!over || active.id === over.id)
        return
      const ids = groups.map(group => group.id)
      const from = ids.indexOf(String(active.id))
      const to = ids.indexOf(String(over.id))
      if (from < 0 || to < 0 || from === to)
        return
      previewGroupsOrder(arrayMove(ids, from, to))
    },
    [groups, previewGroupsOrder],
  )

  const finishPointerSort = useCallback(
    (restore: boolean) => {
      const session = pointerSessionRef.current
      pointerSessionRef.current = null
      setPointerGroupId(null)
      if (!session)
        return
      if (restore) {
        previewGroupsOrder(session.originalIds)
        return
      }
      persistOrder(groups.map(group => group.id))
    },
    [groups, persistOrder, previewGroupsOrder],
  )

  const handleDragEnd = useCallback(
    (_event: DragEndEvent) => finishPointerSort(false),
    [finishPointerSort],
  )
  const handleDragCancel = useCallback(() => finishPointerSort(true), [finishPointerSort])

  useEffect(() => {
    if (canReorder)
      return
    cancelKeyboardSort()
    if (pointerSessionRef.current)
      finishPointerSort(true)
  }, [canReorder, cancelKeyboardSort, finishPointerSort])

  const collisionDetection = useCallback<CollisionDetection>(args => closestCenter(args), [])
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    }),
  )
  const rowKey = useCallback((index: number, data: { groups: Group[] }) => {
    return data.groups[index]?.id ?? index
  }, [])
  const rowProps = useMemo(
    () => ({
      groups,
      groupCounts,
      activeGroupId,
      view,
      sideOpen,
      editingId,
      editName,
      pendingDelete,
      focusedGroupId,
      keyboardGroupId: keyboardSession?.groupId ?? null,
      onOpenGroup: handleOpenGroup,
      onFocusGroup: setFocusedGroupIdState,
      onRowKeyDown: handleRowKeyDown,
      onHandleKeyDown: handleHandleKeyDown,
      onStartRename: startRename,
      onEditNameChange: setEditName,
      onCommitRename: commitRename,
      onCancelRename: cancelRename,
      onRequestDelete: (groupId: string) => setPendingDelete(groupId),
      onConfirmDelete: confirmDelete,
      onCancelDelete: () => setPendingDelete(null),
    }),
    [
      activeGroupId,
      cancelRename,
      commitRename,
      confirmDelete,
      editName,
      editingId,
      groupCounts,
      groups,
      handleHandleKeyDown,
      handleOpenGroup,
      handleRowKeyDown,
      pendingDelete,
      sideOpen,
      startRename,
      view,
      focusedGroupId,
      keyboardSession?.groupId,
    ],
  )

  const activePointerGroup = pointerGroupId
    ? groups.find(group => group.id === pointerGroupId)
    : undefined

  return (
    <section
      className={cn(
        'relative flex flex-col gap-0.5 px-2',
        groupsCollapsed ? 'flex-none' : 'min-h-0 flex-1',
      )}
      aria-label="分组"
    >
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>
          <div className="flex h-[1.625rem] items-center justify-between">
            <div className={cn('flex min-w-0 items-center gap-0.5', !sideOpen && 'hidden')}>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="size-5 flex-none [&_svg]:size-3"
                aria-label={groupsCollapsed ? '展开分组' : '收起分组'}
                aria-expanded={!groupsCollapsed}
                title={groupsCollapsed ? '展开分组' : '收起分组'}
                onClick={onToggleCollapsed}
              >
                {groupsCollapsed
                  ? <ChevronRight size={13} />
                  : <ChevronDown size={13} />}
              </Button>
              <span className="truncate pl-0.5 text-xs font-medium uppercase tracking-wide text-faint">
                分组
              </span>
            </div>
            <Button
              variant="ghost"
              type="button"
              className={cn(
                'flex flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted transition-colors hover:bg-hover hover:text-text',
                !sideOpen
                  ? 'mx-auto h-[2.125rem] w-8'
                  : 'h-6 w-6',
              )}
              aria-label={!sideOpen
                ? '分组'
                : '新建分组'}
              title={!sideOpen
                ? '分组'
                : '新建分组'}
              onClick={() => {
                if (!sideOpen) {
                  onExpandRail()
                  return
                }
                setCreating(true)
                setName('')
              }}
            >
              {!sideOpen
                ? <Folder size={17} className="shrink-0" />
                : <Plus size={14} />}
            </Button>
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className={MENU_PANEL_CLS}>
            <ContextMenu.Item className={menuItemCls(false)} onSelect={onHide}>
              隐藏
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>

      {!groupsCollapsed && creating
        ? (
            <div className="flex h-[1.875rem] items-center px-1">
              <input
                className={INLINE_INPUT_CLS}
                placeholder="分组名…"
                value={name}
                autoFocus
                onChange={event => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (isImeComposing(event))
                    return
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void commitCreate()
                  }
                  else if (event.key === 'Escape') {
                    event.preventDefault()
                    setCreating(false)
                  }
                }}
                onBlur={() => setCreating(false)}
              />
            </div>
          )
        : null}

      {showGroupsPlaceholder
        ? <RailEmptyCard icon={Folder} label="暂无分组" />
        : null}

      {!groupsCollapsed && !showGroupsPlaceholder
        ? (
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
                className="h-full min-h-0 flex-1 overflow-y-auto no-scrollbar"
                aria-label="分组列表"
                tabIndex={0}
                onKeyDown={handleViewportKeyDown}
              >
                {scrollElement && groups.length > 0
                  ? (
                      <SortableContext items={groupIds} strategy={verticalListSortingStrategy}>
                        <ListAny
                          listRef={listRef}
                          scrollElement={scrollElement}
                          rowComponent={GroupListRow}
                          rowCount={groups.length}
                          rowHeight={rowHeight}
                          rowProps={rowProps}
                          rowKey={rowKey}
                          defaultHeight={600}
                          overscanCount={8}
                          onRowsRendered={onRowsRendered}
                        />
                      </SortableContext>
                    )
                  : null}
                <div className="sr-only" aria-live="assertive" aria-atomic="true">
                  {announcement}
                </div>
              </div>
              <DragOverlay dropAnimation={null}>
                {activePointerGroup
                  ? (
                      <div className="flex h-[2.125rem] items-center gap-2 rounded-md bg-panel px-2 text-sm text-text shadow-pb">
                        {sideOpen
                          ? <Folder size={15} />
                          : <span>{groupInitial(activePointerGroup.name)}</span>}
                        {sideOpen
                          ? <span className="max-w-56 truncate">{activePointerGroup.name}</span>
                          : null}
                      </div>
                    )
                  : null}
              </DragOverlay>
            </DndContext>
          )
        : null}
    </section>
  )
}

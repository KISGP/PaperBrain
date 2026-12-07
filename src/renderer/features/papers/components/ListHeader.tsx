/**
 * @description 列表表头：右键列显隐菜单 + 表头拖拽整列换位（列体随拖实时跟随）+ 每列排序气泡。
 * 拖拽为 pointer 自绘：位移写入列配置 store，表头与行单元格共用同一几何函数（columnShift）；
 * 落位提交与位移清除在同一事件批次内完成，两者逐像素相等故无跳变。
 */

import type { ColumnDef, ColumnDrag, ColumnId } from '@renderer/features/papers/store/listColumns'
import type React from 'react'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { Button } from '@renderer/components/ui/Button'
import { useTrackSpace } from '@renderer/features/papers/components/ListPane'
import {
  COLUMN_SHIFT_TRANSITION,

  COLUMNS,
  columnShift,
  FALLBACK_MIN_WIDTH,
  gridTemplate,
  settleOffset,
  useListColumnsStore,
  visibleColumns,
} from '@renderer/features/papers/store/listColumns'
import { cn } from '@renderer/lib/cn'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronRight,
  Columns3,
  GripVertical,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'

/**
 * @description 激活拖拽所需的指针位移阈值（px）；阈值内松手视为普通点击，不进入拖拽。
 */
const ACTIVATE_PX = 6
/**
 * @description 收尾两段之间的帧间隔（ms）：确保瞬时对齐帧先成为过渡的起始状态。
 */
const SETTLE_DELAY = 20
/**
 * @description 收尾过渡的清理时刻（ms）。
 */
const SETTLE_MS = 200

const MENU_CLS
  = 'z-50 min-w-[9.25rem] rounded-md border border-panel-border bg-panel p-1 text-base text-text shadow-pb-float'
const ITEM_CLS
  = 'flex cursor-pointer select-none items-center gap-2 rounded px-2 py-1.5 outline-none data-[highlighted]:bg-hover'

export default function ListHeader() {
  const order = useListColumnsStore(s => s.order)
  const hidden = useListColumnsStore(s => s.hidden)
  const widths = useListColumnsStore(s => s.widths)
  const drag = useListColumnsStore(s => s.drag)
  const settle = useListColumnsStore(s => s.settle)
  const resize = useListColumnsStore(s => s.resize)
  const sortKey = useListColumnsStore(s => s.sortKey)
  const sortDir = useListColumnsStore(s => s.sortDir)
  const trackSpace = useTrackSpace()
  const visible = useMemo(() => visibleColumns(order, hidden), [order, hidden])
  // 显隐菜单条目：全部可隐藏列常驻（含已隐藏，未勾选态），按当前列序排列
  const menuCols = useMemo(
    () =>
      order
        .map(id => COLUMNS.find(c => c.id === id))
        .filter((c): c is ColumnDef => c != null && !c.locked),
    [order],
  )
  const template = useMemo(
    () => gridTemplate(visible, widths, trackSpace, resize?.eff),
    [visible, widths, trackSpace, resize],
  )
  /** 可见列 id 序（拖拽槽位空间与落位提交的基准，含题名） */
  const visibleIds = useMemo(() => visible.map(c => c.id), [visible])

  const gridRef = useRef<HTMLDivElement | null>(null)
  /** 按压/拖拽进行态：active=false 为未达激活阈值的普通按压 */
  const pointerStateRef = useRef<{
    id: ColumnId
    slot: number
    startX: number
    pointerId: number
    active: boolean
  } | null>(null)
  /** 拖拽期间的 Esc 取消监听（捕获级，避免被浮层拦截） */
  const escRef = useRef<((e: KeyboardEvent) => void) | null>(null)

  /** 清理 Esc 监听与指针捕获，复位按压态 */
  const detach = (pointerId?: number) => {
    if (escRef.current) {
      document.removeEventListener('keydown', escRef.current, true)
      escRef.current = null
    }
    if (pointerId != null)
      gridRef.current?.releasePointerCapture(pointerId)
    pointerStateRef.current = null
  }

  /**
   * @description 三段收尾序列：先无过渡瞬时偏移对齐（与列位/位移变化互相抵消，视觉连续），
   * 再过渡归零补完剩余距离，最后清除收尾态。
   * 不依赖「transform 从 dx 动画归零」——布局跳变后该起始值不对应视觉位置，
   * 且 React 重排 DOM 时被拖列节点是否重挂会改变过渡是否触发，两个方向表现不一致。
   */
  const settleTimersRef = useRef<[number, number] | null>(null)
  const startSettle = (id: ColumnId, offset: number) => {
    // 上一轮收尾的定时器先撤：连续两次落位时旧 clearSettle 会截断新一轮 glide 段
    if (settleTimersRef.current) {
      clearTimeout(settleTimersRef.current[0])
      clearTimeout(settleTimersRef.current[1])
    }
    useListColumnsStore.getState().beginSettle({ id, offset, glide: false })
    const t1 = window.setTimeout(() => {
      useListColumnsStore
        .getState()
        .beginSettle({ id, offset: 0, glide: true })
    }, SETTLE_DELAY)
    const t2 = window.setTimeout(
      () => useListColumnsStore.getState().clearSettle(),
      SETTLE_DELAY + SETTLE_MS,
    )
    settleTimersRef.current = [t1, t2]
  }
  useEffect(
    () => () => {
      if (settleTimersRef.current) {
        clearTimeout(settleTimersRef.current[0])
        clearTimeout(settleTimersRef.current[1])
      }
    },
    [],
  )

  /** 落位提交：预览槽位写回列序（持久化）；被拖列以视觉差值收尾，其余列无过渡瞬时落位 */
  const commit = (dragNow: ColumnDrag) => {
    const s = useListColumnsStore.getState()
    const next = visibleIds.slice()
    next.splice(dragNow.from, 1)
    next.splice(dragNow.to, 0, dragNow.id)
    s.applyVisibleOrder(next)
    s.endDrag()
    startSettle(dragNow.id, settleOffset(dragNow))
  }

  /** 取消拖拽：列序还原不动，被拖列从当前位移过渡回原位 */
  const cancel = () => {
    const dragNow = useListColumnsStore.getState().drag
    useListColumnsStore.getState().endDrag()
    if (dragNow)
      startSettle(dragNow.id, dragNow.dx)
  }

  /** 列头点击循环排序：无关列→升序→降序→取消（恢复默认序） */
  const cycleSort = (id: ColumnId) => {
    const s = useListColumnsStore.getState()
    if (s.sortKey !== id)
      s.setSort(id, 'asc')
    else if (s.sortDir === 'asc')
      s.setSort(id, 'desc')
    else s.clearSort()
  }

  /** 结束按压/拖拽：按住未达阈值即松手视为点击→循环排序；达阈值则提交或取消换位 */
  const finish = (doCommit: boolean) => {
    const s = pointerStateRef.current
    if (!s)
      return
    /* 先复位按压态，防止 releasePointerCapture 触发的 lostpointercapture 再次进入 */
    pointerStateRef.current = null
    const dragNow = useListColumnsStore.getState().drag
    if (s.active && dragNow) {
      if (doCommit)
        commit(dragNow)
      else cancel()
    }
    else if (!s.active && doCommit) {
      cycleSort(s.id)
    }
    detach(s.pointerId)
  }

  /** 表头按压：重置排序按钮与调宽把手不进入拖拽；记录起点并对容器开指针捕获 */
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0)
      return
    const target = e.target as HTMLElement
    if (target.closest('[data-reset-sort]'))
      return
    if (target.closest('[data-resizer]'))
      return
    const cell = target.closest<HTMLElement>('[data-col]')
    const id = cell?.dataset.col as ColumnId | undefined
    if (!id)
      return
    const slot = visibleIds.indexOf(id)
    if (slot < 0)
      return
    pointerStateRef.current = {
      id,
      slot,
      startX: e.clientX,
      pointerId: e.pointerId,
      active: false,
    }
    gridRef.current?.setPointerCapture(e.pointerId)
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const s = pointerStateRef.current
    if (!s)
      return
    const store = useListColumnsStore.getState()
    const dx = e.clientX - s.startX
    if (!s.active) {
      if (Math.abs(dx) < ACTIVATE_PX)
        return
      /* 激活瞬间实测各列宽作快照（transform 不改布局宽，读数即静态宽） */
      const widths = visibleIds.map((cid) => {
        const node = gridRef.current?.querySelector<HTMLElement>(
          `[data-col="${cid}"]`,
        )
        return node?.getBoundingClientRect().width ?? 0
      })
      store.beginDrag({
        id: s.id,
        dx,
        from: s.slot,
        to: s.slot,
        widths,
      })
      s.active = true
      escRef.current = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape')
          finish(false)
      }
      document.addEventListener('keydown', escRef.current, true)
    }
    else if (store.drag) {
      store.updateDrag(dx)
    }
  }

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div
          ref={gridRef}
          className="relative grid h-8.5 flex-none items-stretch border-b border-chipborder bg-panel pr-3 pl-pane-label text-xs text-muted"
          style={{ gridTemplateColumns: template }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={() => finish(true)}
          onPointerCancel={() => finish(false)}
          onLostPointerCapture={() => {
            if (pointerStateRef.current)
              finish(true)
          }}
        >
          {visible.map((col, slot) => {
            const shift = drag
              ? columnShift(drag, slot)
              : 0
            const dragged = drag?.id === col.id
            const settleInfo = settle?.id === col.id
              ? settle
              : null
            const cellStyle: React.CSSProperties | undefined
              = drag || settleInfo
                ? {
                    transform:
                      !drag && settleInfo
                        ? `translate3d(${settleInfo.glide ? 0 : settleInfo.offset}px,0,0)`
                        : shift
                          ? `translate3d(${shift}px,0,0)`
                          : undefined,
                    /* 被拖列跟手无过渡；让位列拖拽中滑移；收尾列在 glide 帧起过渡归零。落位提交时其余列的 transition 必须随 transform 同帧清除，否则 transform 归零被动画化，叠加静态列位变化形成窜动闪烁 */
                    transition:
                      drag && !dragged
                        ? COLUMN_SHIFT_TRANSITION
                        : !drag && settleInfo?.glide
                            ? COLUMN_SHIFT_TRANSITION
                            : undefined,
                    ...(dragged || settleInfo
                      ? {
                          position: 'relative',
                          zIndex: 10,
                          backgroundColor: 'var(--color-panel)',
                          boxShadow: 'var(--shadow-pb-float)',
                        }
                      : {}),
                  }
                : undefined
            return (
              <div
                key={col.id}
                data-col={col.id}
                style={cellStyle}
                title={`点击按「${col.label}」排序`}
                className={cn(
                  'group/cell relative flex min-w-0 items-center gap-1 pr-3 select-none ',
                  slot > 0
                    ? 'border-l border-hairline pl-3 '
                    : '',
                  dragged ? 'cursor-grabbing' : 'cursor-grab',
                )}
              >
                <span className="min-w-0 truncate">{col.label}</span>
                {sortKey === col.id
                  ? (
                      sortDir === 'asc'
                        ? (
                            <ArrowUp size={11} className="flex-none text-accent" />
                          )
                        : (
                            <ArrowDown size={11} className="flex-none text-accent" />
                          )
                    )
                  : null}
                {slot < visible.length - 1
                  ? <WidthResizer col={col} />
                  : null}
              </div>
            )
          })}
          {sortKey
            ? (
                <Button
                  variant="ghost"
                  type="button"
                  size="xs"
                  data-reset-sort
                  onPointerDown={e => e.stopPropagation()}
                  onClick={() => useListColumnsStore.getState().clearSort()}
                  title="重置全部排序"
                  className="absolute top-1/2 right-2 z-20 -translate-y-1/2 px-1.5"
                >
                  <ArrowUpDown />
                  重置排序
                </Button>
              )
            : null}
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className={MENU_CLS}>
          <ContextMenu.Sub>
            <ContextMenu.SubTrigger
              className={cn(ITEM_CLS, 'data-[state=open]:bg-hover')}
            >
              <Columns3 size={13} className="text-muted" />
              列
              <ChevronRight size={12} className="ml-auto text-faint" />
            </ContextMenu.SubTrigger>
            <ContextMenu.Portal>
              <ContextMenu.SubContent className={MENU_CLS} sideOffset={4}>
                {menuCols.map(col => (
                  <ContextMenu.CheckboxItem
                    key={col.id}
                    checked={!hidden.includes(col.id)}
                    onCheckedChange={() =>
                      useListColumnsStore.getState().toggleColumn(col.id)}
                    /* 勾选后菜单保持打开，便于连续调整显隐 */
                    onSelect={e => e.preventDefault()}
                    className={ITEM_CLS}
                  >
                    <span className="flex w-3 flex-none items-center justify-center">
                      <ContextMenu.ItemIndicator>
                        <Check size={12} className="text-accent" />
                      </ContextMenu.ItemIndicator>
                    </span>
                    <span className="min-w-0 truncate">{col.label}</span>
                  </ContextMenu.CheckboxItem>
                ))}
              </ContextMenu.SubContent>
            </ContextMenu.Portal>
          </ContextMenu.Sub>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}

/**
 * @description 表头列右缘调宽把手：仅调整相邻两列。
 *
 * 拖第 i 与 i+1 之间分隔符时两者等量增减、宽度之和不变，其余列完全不动；题名（flex）列参与时
 * 其「弹性撑满」就此转为显式宽度。拖拽中以各列实测宽快照做整表覆盖预览（保证布局稳定），
 * 松手只把这两列的目标宽提交为偏好；双击复位该列默认宽。
 */
function WidthResizer({ col }: { col: ColumnDef }) {
  const [resizing, setResizing] = useState(false)
  const trackSpace = useTrackSpace()
  /** 拖拽进行态：起点指针、可见列 id 序与实测宽、被拖槽位、是否已移动、待提交的两列目标宽 */
  const resizeStateRef = useRef<{
    startX: number
    ids: ColumnId[]
    measured: number[]
    i: number
    moved: boolean
    commitLeft: number | null
    commitRight: number | null
  } | null>(null)

  /** 某列调宽下限 */
  const minOf = (id: ColumnId): number =>
    COLUMNS.find(c => c.id === id)?.minWidth ?? FALLBACK_MIN_WIDTH

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0)
      return
    const cell = e.currentTarget.parentElement
    const grid = cell?.parentElement
    if (!cell || !grid)
      return
    const cells = Array.from(grid.querySelectorAll<HTMLElement>('[data-col]'))
    const ids = cells.map(c => c.dataset.col as ColumnId)
    const measured = cells.map(c => c.getBoundingClientRect().width)
    const i = ids.indexOf(col.id)
    if (i < 0)
      return
    resizeStateRef.current = {
      startX: e.clientX,
      ids,
      measured,
      i,
      moved: false,
      commitLeft: null,
      commitRight: null,
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    setResizing(true)
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const s = resizeStateRef.current
    if (!s)
      return
    const leftId = s.ids[s.i]
    const rightId = s.ids[s.i + 1] ?? null
    const leftStart = s.measured[s.i]
    const delta = e.clientX - s.startX
    if (!s.moved) {
      if (Math.abs(delta) < 1)
        return
      s.moved = true
    }
    let newLeft: number
    let newRight: number | null = null
    if (rightId) {
      /* 两列联动：和不变，各自不跌破下限 */
      const total = leftStart + s.measured[s.i + 1]
      newLeft = Math.min(
        Math.max(leftStart + delta, minOf(leftId)),
        total - minOf(rightId),
      )
      newRight = total - newLeft
    }
    else {
      /* 末列无右邻：仅改自身，按可用轨道空间封顶 */
      const othersSum = s.measured.reduce(
        (sum, w, j) => (j === s.i
          ? sum
          : sum + w),
        0,
      )
      const cap
        = trackSpace == null
          ? Number.POSITIVE_INFINITY
          : Math.max(minOf(leftId), trackSpace - othersSum)
      newLeft = Math.min(Math.max(leftStart + delta, minOf(leftId)), cap)
    }
    /* 以实测快照覆盖整表预览：其余列维持当前视觉宽，只有相邻两列变化 */
    const eff: Partial<Record<ColumnId, number>> = {}
    s.ids.forEach((id, j) => (eff[id] = s.measured[j]))
    eff[leftId] = newLeft
    if (rightId && newRight != null)
      eff[rightId] = newRight
    useListColumnsStore.getState().beginResize(eff)
    s.commitLeft = newLeft
    s.commitRight = newRight
  }

  /** 松手：拖拽过则仅提交这两列的目标宽，未拖动仅复位 */
  const finish = () => {
    const s = resizeStateRef.current
    if (!s)
      return
    resizeStateRef.current = null
    setResizing(false)
    const store = useListColumnsStore.getState()
    if (s.moved && s.commitLeft != null) {
      const rightId = s.ids[s.i + 1] ?? null
      store.commitResizePair(
        s.ids[s.i],
        s.commitLeft,
        rightId,
        rightId ? s.commitRight : null,
      )
    }
    else {
      store.endResize()
    }
  }

  /** 系统取消（pointercancel）：丢弃快照不提交 */
  const cancel = () => {
    if (!resizeStateRef.current)
      return
    resizeStateRef.current = null
    setResizing(false)
    useListColumnsStore.getState().endResize()
  }

  return (
    <span
      data-resizer
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={cancel}
      onDoubleClick={() =>
        useListColumnsStore.getState().resetColumnWidth(col.id)}
      className="group/resizer absolute inset-y-0 -right-1.5 z-20 flex w-3 cursor-col-resize items-center justify-center"
    >
      <span
        className={cn(
          'h-full w-px transition-colors',
          resizing
            ? 'bg-accent'
            : 'bg-transparent group-hover/resizer:bg-accent',
        )}
      />
      <GripVertical
        size={10}
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute top-1/2 left-1/2 -translate-1/2 rounded bg-panel text-accent transition-opacity',
          resizing
            ? 'opacity-100'
            : 'opacity-0 group-hover/resizer:opacity-100',
        )}
      />
    </span>
  )
}

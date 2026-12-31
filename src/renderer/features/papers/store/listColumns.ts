/**
 * @description 列表列配置的唯一事实源：列定义、列序/显隐状态与持久化、grid 模板派生、列排序比较器。
 * 库列表（PaperList）与分组成员列表（GroupView）的表头与行都从这里派生，
 * 全局共享同一份列序/显隐/排序状态，视图自身不再持有列相关状态。
 */

import { logger } from '@renderer/lib/logger'
import { isPaperSortKey } from '@shared/lib/paperOrder'
import { PAPER_SORT_KEYS, type PaperSortDir, type PaperSortKey } from '@shared/types'
import { create } from 'zustand'

/**
 * @description 阅读记录只展示趋势，不参与排序。
 */
export type ColumnId = PaperSortKey | 'readingDays'

/**
 * @description 单列定义与宽度策略。
 */
export interface ColumnDef {
  id: ColumnId
  label: string
  /** 默认宽度 px（被手动调宽覆盖） */
  width?: number
  /** 可见时占满剩余宽度。 */
  flex?: boolean
  /** 调宽下限 px（全列统一，保证压缩态下表头标签仍可读） */
  minWidth?: number
}

const columnOptions: Record<ColumnId, Omit<ColumnDef, 'id'>> = {
  title: {
    label: '标题',
    flex: true,
    width: 180,
    minWidth: 72,
  },
  titleTranslation: {
    label: '标题翻译',
    width: 300,
    minWidth: 110,
  },
  authors: {
    label: '作者',
    width: 190,
    minWidth: 72,
  },
  year: {
    label: '出版日期',
    width: 84,
    minWidth: 72,
  },
  venue: {
    label: '期刊/来源',
    width: 140,
    minWidth: 72,
  },
  tags: {
    label: '标签',
    width: 150,
    minWidth: 72,
  },
  addedAt: {
    label: '添加日期',
    width: 110,
    minWidth: 96,
  },
  lastReadAt: {
    label: '最后访问时间',
    width: 160,
    minWidth: 128,
  },
  readingSeconds: {
    label: '阅读时长',
    width: 132,
    minWidth: 90,
  },
  readingDays: {
    label: '阅读记录',
    width: 174,
    minWidth: 100,
  },
}

const columnIds: ColumnId[] = [...PAPER_SORT_KEYS, 'readingDays']
export const COLUMNS: readonly ColumnDef[] = columnIds.map(id => ({ id, ...columnOptions[id] }))

export type SortDir = PaperSortDir

const DEFAULT_ORDER: ColumnId[] = COLUMNS.map(c => c.id)
const DEFAULT_HIDDEN: ColumnId[] = ['addedAt', 'titleTranslation']
const STORAGE_KEY = 'pb:listColumns'
const COLUMN_BY_ID = new Map(COLUMNS.map(c => [c.id, c] as const))

/**
 * @description 默认调宽下限（列定义未标 minWidth 时使用）。
 */
export const FALLBACK_MIN_WIDTH = 40

/**
 * @description 某列的调宽下限（列未标 minWidth 时回退统一兜底值）。
 */
function minWidthOf(id: ColumnId): number {
  return COLUMN_BY_ID.get(id)?.minWidth ?? FALLBACK_MIN_WIDTH
}

interface StoredColumns {
  order: ColumnId[]
  hidden: ColumnId[]
  widths: Partial<Record<ColumnId, number>>
}

/**
 * @description 丢弃未知键与非正有限数的宽度覆盖，剩余按列最小宽度下限收敛。
 */
function sanitizeWidths(value: unknown): Partial<Record<ColumnId, number>> {
  if (!value || typeof value !== 'object')
    return {}
  const out: Partial<Record<ColumnId, number>> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const col = COLUMN_BY_ID.get(k as ColumnId)
    if (!col || typeof v !== 'number' || !Number.isFinite(v) || v <= 0)
      continue
    out[col.id] = Math.max(col.minWidth ?? FALLBACK_MIN_WIDTH, v)
  }
  return out
}

/**
 * @description 丢弃未知列并去重，保持入参相对顺序。
 */
function sanitizeIds(value: unknown): ColumnId[] {
  if (!Array.isArray(value))
    return []
  const out: ColumnId[] = []
  for (const v of value as unknown[]) {
    if ((isPaperSortKey(v) || v === 'readingDays') && !out.includes(v))
      out.push(v)
  }
  return out
}

/**
 * @description 读取持久化的列配置（localStorage）。
 * @returns 校验后的列序与显隐集合；缺省或损坏时回退默认并记日志。
 * @remarks 旧配置缺少标题翻译列时，在标题后插入并默认隐藏。
 */
function readStored(): StoredColumns {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw)
      return { order: DEFAULT_ORDER, hidden: DEFAULT_HIDDEN, widths: {} }
    const parsed = JSON.parse(raw) as { order?: unknown, hidden?: unknown, widths?: unknown }
    const rawOrder = Array.isArray(parsed.order)
      ? parsed.order
      : []
    const order = sanitizeIds(rawOrder)
    if (!order.length) {
      logger().warn('[listColumns] 列序配置损坏，回退默认', raw)
      return { order: DEFAULT_ORDER, hidden: DEFAULT_HIDDEN, widths: {} }
    }
    const hidden = sanitizeIds(parsed.hidden)
    if (!order.includes('titleTranslation')) {
      order.splice(order.indexOf('title') + 1, 0, 'titleTranslation')
      if (!hidden.includes('titleTranslation'))
        hidden.push('titleTranslation')
    }
    // 已保存的自定义列序中，新增列跟随最后访问时间，保留其他列的相对位置。
    if (order.includes('lastReadAt') && !order.includes('readingSeconds') && !order.includes('readingDays'))
      order.splice(order.indexOf('lastReadAt') + 1, 0, 'readingSeconds', 'readingDays')
    return {
      order: order.concat(DEFAULT_ORDER.filter(id => !order.includes(id))),
      hidden,
      widths: sanitizeWidths(parsed.widths),
    }
  }
  catch (e) {
    logger().warn('[listColumns] 列配置读取失败，回退默认', e)
    return { order: DEFAULT_ORDER, hidden: DEFAULT_HIDDEN, widths: {} }
  }
}

/**
 * @description 写回 localStorage；写失败只记日志，不阻断状态更新。
 */
function persistStored(s: StoredColumns): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s))
  }
  catch (e) {
    logger().warn('[listColumns] 列配置写入失败', e)
  }
}

interface ListColumnsState {
  /** 全部列的当前顺序（含隐藏列） */
  order: ColumnId[]
  /** 当前隐藏的列 id 集合。 */
  hidden: ColumnId[]
  /** 手动调宽覆盖表（id→px）；缺条目用列默认宽，标题宽度为优先预留值，仍可吸收剩余空间 */
  widths: Partial<Record<ColumnId, number>>
  /** 当前排序列（null = 按添加或最后访问时间的较新者降序；会话级，不持久化）。 */
  sortKey: PaperSortKey | null
  /** 排序方向 */
  sortDir: SortDir

  /** 提交可见列的新顺序，隐藏列保持原锚位，同步持久化。 */
  applyVisibleOrder: (nextVisible: ColumnId[]) => void
  /** 切换一列显隐并同步持久化。 */
  toggleColumn: (id: ColumnId) => void
  /** 气泡选择排序：激活某列即独占排序 */
  setSort: (key: PaperSortKey, dir: SortDir) => void
  /** 恢复按最近活动时间排列的默认顺序。 */
  clearSort: () => void

  /** 调宽拖拽中的冻结快照（null=无）：其他列固定于当前实际宽，被拖列实时宽由把手写入 */
  resize: { eff: Partial<Record<ColumnId, number>> } | null
  /** 写入调宽快照（覆盖式，每次跟手更新调用） */
  beginResize: (eff: Partial<Record<ColumnId, number>>) => void
  /** 提交两列调宽：把相邻列目标宽写入偏好并落盘，清除调宽态 */
  commitResizePair: (
    a: ColumnId,
    aWidth: number,
    b: ColumnId | null,
    bWidth: number | null,
  ) => void
  /** 取消调宽：清除快照不提交 */
  endResize: () => void
  /** 重置一列为默认宽（题名回到弹性）并落盘 */
  resetColumnWidth: (id: ColumnId) => void

  /** 表头拖拽中的几何状态（null=无拖拽；会话级） */
  drag: ColumnDrag | null
  /** 落位收尾态（null=无；会话级，由调用方定时清除） */
  settle: ColumnSettle | null

  /** 开始表头拖拽：写入起始几何快照 */
  beginDrag: (drag: ColumnDrag) => void
  /** 跟手更新位移并重算预览落位槽位 */
  updateDrag: (dx: number) => void
  /** 清除拖拽态（列序不动；落位提交走 applyVisibleOrder） */
  endDrag: () => void
  /** 写入收尾态 */
  beginSettle: (settle: ColumnSettle) => void
  /** 清除收尾态 */
  clearSettle: () => void
}

const initial = readStored()

/**
 * @description 列表列管理状态（列序/显隐/宽度偏好；localStorage 持久化单一事实源）。
 */
export const useListColumnsStore = create<ListColumnsState>((set, get) => ({
  order: initial.order,
  hidden: initial.hidden,
  widths: initial.widths,
  sortKey: null,
  sortDir: 'asc',

  applyVisibleOrder: (nextVisible) => {
    const { order, hidden, widths } = get()
    const hiddenSet = new Set(hidden)
    let vi = 0
    const next = order.map(id => (hiddenSet.has(id)
      ? id
      : nextVisible[vi++]))
    if (vi !== nextVisible.length)
      return
    persistStored({ order: next, hidden, widths })
    set({ order: next })
  },

  toggleColumn: (id) => {
    const { order, hidden, widths } = get()
    const nextHidden = hidden.includes(id)
      ? hidden.filter(h => h !== id)
      : hidden.concat([id])
    persistStored({ order, hidden: nextHidden, widths })
    set({ hidden: nextHidden })
  },

  setSort: (key, dir) => set({ sortKey: key, sortDir: dir }),
  clearSort: () => set({ sortKey: null, sortDir: 'asc' }),

  resize: null,

  beginResize: eff => set({
    resize: { eff },
  }),
  commitResizePair: (a, aWidth, b, bWidth) => {
    const { order, hidden, widths } = get()
    const next: Partial<Record<ColumnId, number>> = { ...widths }
    next[a] = Math.max(minWidthOf(a), aWidth)
    if (b && bWidth != null)
      next[b] = Math.max(minWidthOf(b), bWidth)
    persistStored({ order, hidden, widths: next })
    set({ widths: next, resize: null })
  },
  endResize: () => set({ resize: null }),

  resetColumnWidth: (id) => {
    const { order, hidden, widths } = get()
    if (!(id in widths))
      return
    const next = { ...widths }
    delete next[id]
    persistStored({ order, hidden, widths: next })
    set({ widths: next })
  },

  drag: null,
  settle: null,

  beginDrag: drag => set({ drag }),
  updateDrag: (dx) => {
    const d = get().drag
    if (!d)
      return
    set({
      drag: {
        ...d,
        dx,
        to: previewSlot({ ...d, dx }),
      },
    })
  },
  endDrag: () => set({ drag: null }),
  beginSettle: settle => set({ settle }),
  clearSettle: () => set({ settle: null }),
}))

/**
 * @description 计算当前可见列（按列序排列）。
 * @param order 全部列的顺序（含隐藏列）。
 * @param hidden 隐藏列 id 集合。
 */
export function visibleColumns(order: ColumnId[], hidden: ColumnId[]): ColumnDef[] {
  const hiddenSet = new Set(hidden)
  return order.flatMap(id =>
    hiddenSet.has(id)
      ? []
      : COLUMN_BY_ID.has(id)
        ? [
            COLUMN_BY_ID.get(id)!,
          ]
        : [],
  )
}

/**
 * @description 根据列偏好生成响应式网格，百分比由浏览器按每行扣除内边距后的宽度解析。
 * @param cols 当前可见列。
 * @param widths 手动调整的偏好宽度。
 * @param override 拖动分隔线时的实测快照。
 * @returns 表头和行共用的 CSS 轨道定义。
 * @remarks 先保留所有列下限，再依次分给标题、手动调整的列、日期列和其他列。隐藏原题时译文接替标题。
 * 同级按可增长量分配。每段增长总量不超过新增空间，标题吸收余量，极窄时保留下限并裁切。
 */
export function gridTemplate(
  cols: ColumnDef[],
  widths: Partial<Record<ColumnId, number>>,
  override?: Partial<Record<ColumnId, number>>,
): string {
  const titleColumn = cols.find(col => col.flex) ?? cols.find(col => col.id === 'titleTranslation')
  const tracks = new Map<ColumnId, string>()
  let reserved = 0
  const manual: ColumnDef[] = []
  const dates: ColumnDef[] = []
  const other: ColumnDef[] = []
  for (const col of cols) {
    const min = minWidthOf(col.id)
    if (col === titleColumn) {
      reserved += widths[col.id] ?? col.width ?? min
      tracks.set(col.id, `minmax(${min}px, 1fr)`)
      continue
    }
    reserved += min
    tracks.set(col.id, `${override?.[col.id] ?? min}px`)
    if (override)
      continue
    if (widths[col.id] != null)
      manual.push(col)
    else if (col.id === 'addedAt' || col.id === 'lastReadAt' || col.id === 'year')
      dates.push(col)
    else
      other.push(col)
  }

  for (const group of [manual, dates, other]) {
    const growth = group.map(({ id, width }) => ({
      id,
      room: (widths[id] ?? width ?? minWidthOf(id)) - minWidthOf(id),
    }))
    const total = growth.reduce((sum, col) => sum + col.room, 0)
    for (const { id, room } of growth) {
      if (room <= 0)
        continue
      const available = `clamp(0px, 100% - ${reserved}px, ${total}px)`
      tracks.set(id, `calc(${minWidthOf(id)}px + ${available} * ${room / total})`)
    }
    reserved += total
  }
  return cols.map(col => tracks.get(col.id)).join(' ')
}

/**
 * @description 拖拽让位与落位收尾共用的 transform 过渡（表头与行一致）。
 */
export const COLUMN_SHIFT_TRANSITION = 'transform 160ms ease-out'

/**
 * @description 表头拖拽期间共享的几何状态（槽位为可见列空间，宽度为拖拽起点实测快照）。
 */
export interface ColumnDrag {
  /** 被拖列 id */
  id: ColumnId
  /** 指针自拖拽起点的水平位移 */
  dx: number
  /** 起始槽位 */
  from: number
  /** 当前预览落位槽位 */
  to: number
  /** 各可见列的实测宽度（下标=槽位） */
  widths: number[]
}

/**
 * @description 可见列槽位 k 的左缘 x（px，由宽度快照累加）。
 */
function slotX(widths: number[], k: number): number {
  let x = 0
  for (let i = 0; i < k; i++) x += widths[i]
  return x
}

/**
 * @description 由指针位移推算被拖列的预览落位槽位：被拖列中心点每越过一列的中点计一位。
 * @param drag 含最新 dx 的拖拽状态。
 */
function previewSlot(drag: ColumnDrag): number {
  const center = slotX(drag.widths, drag.from) + drag.widths[drag.from] / 2 + drag.dx
  let to = 0
  for (let k = 0; k < drag.widths.length; k++) {
    if (k !== drag.from && center > slotX(drag.widths, k) + drag.widths[k] / 2)
      to++
  }
  return to
}

/**
 * @description 计算拖拽期间某可见槽位列的水平位移（表头与行单元格共用同一几何）。
 * @param drag 当前拖拽状态。
 * @param slot 目标列的可见槽位。
 * @returns 位移 px：被拖列=指针位移；让位列=±被拖列宽度；其余=0。
 * @remarks 让位位移与落位后的静态位置逐像素相等，落位提交与清除位移处于同一渲染批次时无跳变。
 */
export function columnShift(drag: ColumnDrag, slot: number): number {
  if (slot === drag.from)
    return drag.dx
  if (drag.from < drag.to && slot > drag.from && slot <= drag.to)
    return -drag.widths[drag.from]
  if (drag.from > drag.to && slot >= drag.to && slot < drag.from)
    return drag.widths[drag.from]
  return 0
}

/**
 * @description 落位收尾态（被拖列补位动画）：glide=false 为无过渡瞬时对齐帧，true 起过渡归零。
 */
export interface ColumnSettle {
  /** 收尾中的列 */
  id: ColumnId
  /** 相对落位后静态位置的偏移 px */
  offset: number
  /** 是否已进入过渡归零阶段 */
  glide: boolean
}

/**
 * @description 计算落位收尾偏移：被拖列松手瞬间的视觉位置与落位后静态位置的差值。
 * @param drag 松手时的拖拽状态。
 * @returns 偏移 px（提交帧被拖列先无过渡偏移该值保持视觉连续，随后过渡归零）。
 * @remarks 新列序中被拖列前方的列 = 原槽位 [0, to) 去掉自身（from < to 时自身在其中）。
 */
export function settleOffset(drag: ColumnDrag): number {
  // 落位后被拖列在新静态位置的左缘：向右拖时其前方列 = 原 [0..from-1]∪[from+1..to]，共 to 列，
  // 宽度和 = slotX(widths, to+1) - widths[from]（不能只取 slotX(widths, to)，那样漏掉 widths[to]）。
  const newX
    = drag.from < drag.to
      ? slotX(drag.widths, drag.to + 1) - drag.widths[drag.from]
      : slotX(drag.widths, drag.to)
  return slotX(drag.widths, drag.from) + drag.dx - newX
}

/**
 * @description 单列排序取值：缺失（空串/空/null）返回 null，排序时恒沉底。
 */

/**
 * @description 列表列配置的唯一事实源：列定义、列序/显隐状态与持久化、grid 模板派生、列排序比较器。
 * 库列表（PaperList）与分组成员列表（GroupView）的表头与行都从这里派生，
 * 全局共享同一份列序/显隐/排序状态，视图自身不再持有列相关状态。
 */

import { logger } from '@renderer/lib/logger'
import { type PaperSortKey } from '@shared/types'
import { create } from 'zustand'

/**
 * @description 可排序列键（与主进程窗口排序共用同一值域）。
 */
export type ColumnId = PaperSortKey

/**
 * @description 单列定义：宽度策略 + 是否锁定（锁定=不可隐藏，但可拖动换位）。
 */
export interface ColumnDef {
  id: ColumnId
  label: string
  /** 默认宽度 px（被手动调宽覆盖） */
  width?: number
  /** 弹性占满剩余宽度；恒以此列吸收容器剩余空间，任何时刻列表都会被填满（同一时刻至多一列） */
  flex?: boolean
  /** 锁定列：不出现在显隐菜单（主标识列且默认承载弹性宽度） */
  locked?: boolean
  /** 调宽下限 px（全列统一，保证压缩态下表头标签仍可读） */
  minWidth?: number
}

export const COLUMNS: readonly ColumnDef[] = [
  {
    id: 'title',
    label: '标题',
    flex: true,
    locked: true,
    minWidth: 72,
  },
  {
    id: 'authors',
    label: '作者',
    width: 190,
    minWidth: 72,
  },
  {
    id: 'year',
    label: '出版日期',
    width: 84,
    minWidth: 72,
  },
  {
    id: 'venue',
    label: '期刊/来源',
    width: 140,
    minWidth: 72,
  },
  {
    id: 'tags',
    label: '标签',
    width: 150,
    minWidth: 72,
  },
  {
    id: 'addedAt',
    label: '添加日期',
    width: 110,
    minWidth: 96,
  },
  {
    id: 'lastReadAt',
    label: '最后阅读时间',
    width: 160,
    minWidth: 128,
  },
]

export type SortDir = 'asc' | 'desc'

const LOCKED_ID: ColumnId = 'title'
const DEFAULT_ORDER: ColumnId[] = COLUMNS.map(c => c.id)
// 添加日期默认隐藏；最后阅读时间默认显示。
const DEFAULT_HIDDEN: ColumnId[] = ['addedAt']
const STORAGE_KEY = 'pb:listColumns'
const KNOWN_IDS = new Set<string>(COLUMNS.map(c => c.id as string))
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
    out[k as ColumnId] = Math.max(col.minWidth ?? FALLBACK_MIN_WIDTH, v)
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
  for (const v of value) {
    if (typeof v === 'string' && KNOWN_IDS.has(v) && !out.includes(v as ColumnId))
      out.push(v as ColumnId)
  }
  return out
}

/**
 * @description 读取持久化的列配置（localStorage）。
 * @returns 校验后的列序与显隐集合；缺省或损坏时回退默认并记日志。
 * @remarks 旧配置仅缺最后阅读时间列时保留其余偏好并补入新列；其它列序损坏时回退默认。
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
    const missing = COLUMNS
      .map(c => c.id)
      .filter(id => !order.includes(id))
    const olderOrder
      = missing.length === 1
        && missing[0] === 'lastReadAt'
        && rawOrder.length === order.length
        && order.length === COLUMNS.length - 1
    if (!order.length || (order.length !== COLUMNS.length && !olderOrder)) {
      logger().warn('[listColumns] 列序配置损坏，回退默认', raw)
      return { order: DEFAULT_ORDER, hidden: DEFAULT_HIDDEN, widths: {} }
    }
    const hidden = sanitizeIds(parsed.hidden).filter(id => id !== LOCKED_ID)
    return {
      order: olderOrder
        ? [...order, 'lastReadAt']
        : order,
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
  /** 当前隐藏的列 id 集合（不含题名） */
  hidden: ColumnId[]
  /** 手动调宽覆盖表（id→px）；缺条目用列默认宽，弹性列始终以 1fr 吸收剩余、忽略此表 */
  widths: Partial<Record<ColumnId, number>>
  /** 当前排序列（null = 按添加或最后阅读时间的较新者降序；会话级，不持久化）。 */
  sortKey: ColumnId | null
  /** 排序方向 */
  sortDir: SortDir

  /** 提交可见列的新顺序（槽位=可见列空间，含题名）；隐藏列保持原锚位，同步持久化 */
  applyVisibleOrder: (nextVisible: ColumnId[]) => void
  /** 切换一列显隐（题名不可隐藏）；同步持久化 */
  toggleColumn: (id: ColumnId) => void
  /** 气泡选择排序：激活某列即独占排序 */
  setSort: (key: ColumnId, dir: SortDir) => void
  /** 恢复按最近活动时间排列的默认顺序。 */
  clearSort: () => void

  /** 调宽拖拽中的冻结快照（null=无）：其他列固定于当前实际宽，被拖列实时宽由把手写入 */
  resize: { eff: Partial<Record<ColumnId, number>> } | null
  /** 写入调宽快照（覆盖式，每次跟手更新调用） */
  beginResize: (eff: Partial<Record<ColumnId, number>>) => void
  /** 提交两列调宽：把非弹性的相邻列目标宽写入偏好并落盘（弹性列不写、恒 1fr），清除调宽态 */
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
    if (id === LOCKED_ID)
      return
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
    /* 弹性列不接受固定宽：始终由 1fr 吸收剩余，故不写入（并清掉历史残留），只固定另一列 */
    if (COLUMN_BY_ID.get(a)?.flex)
      delete next[a]
    else next[a] = Math.max(minWidthOf(a), aWidth)
    if (b && bWidth != null) {
      if (COLUMN_BY_ID.get(b)?.flex)
        delete next[b]
      else next[b] = Math.max(minWidthOf(b), bWidth)
    }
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
 * @description 压缩自适应：由偏好宽度计算实际轨道宽度，保证固定列宽总和不超过可用空间。
 * @param cols 可见列集合（visibleColumns 的结果）。
 * @param widths 偏好宽度覆盖表（缺条目用列默认宽；入参不改动，压缩只作用于返回值）。
 * @param trackSpace 可用轨道空间 px（null=未测量，不压缩原样返回）。
 * @returns 各固定列的实际宽度（不含弹性列——它由模板的 minmax 下限表达）。
 * @remarks 压缩分两优先级：先按比例收回超出列默认宽的富余（不跌破默认值），仍超出再按可让空间（现宽−下限）比例把全部固定列压到各自下限；下限之和仍超出时保持下限接受溢出，仅极窄窗口可达。
 */
export function fitWidths(
  cols: ColumnDef[],
  widths: Partial<Record<ColumnId, number>>,
  trackSpace: number | null,
): Partial<Record<ColumnId, number>> {
  const eff: Partial<Record<ColumnId, number>> = {}
  const floors: Partial<Record<ColumnId, number>> = {}
  const defaults: Partial<Record<ColumnId, number>> = {}
  const fixed: ColumnDef[] = []
  let flexMin = 0
  for (const c of cols) {
    /* 弹性列恒以 minmax 吸收剩余空间，不参与固定列压缩（即便存有宽度也忽略） */
    if (c.flex) {
      flexMin = c.minWidth ?? FALLBACK_MIN_WIDTH
      continue
    }
    fixed.push(c)
    eff[c.id] = widths[c.id] ?? c.width ?? FALLBACK_MIN_WIDTH
    floors[c.id] = c.minWidth ?? FALLBACK_MIN_WIDTH
    defaults[c.id] = c.width ?? FALLBACK_MIN_WIDTH
  }
  if (trackSpace == null)
    return eff
  const total = fixed.reduce((s, c) => s + (eff[c.id] ?? 0), 0)
  const budget = trackSpace - flexMin
  let over = total - budget
  if (over <= 0)
    return eff
  /* 第一优先：收回超出列默认宽的富余（按超出比例分摊，不跌破默认值） */
  const excessPool = fixed.reduce(
    (s, c) => s + Math.max(0, (eff[c.id] ?? 0) - (defaults[c.id] ?? 0)),
    0,
  )
  if (excessPool > 0) {
    const cut = Math.min(over, excessPool)
    const k = cut / excessPool
    for (const c of fixed) {
      const excess = Math.max(0, (eff[c.id] ?? 0) - (defaults[c.id] ?? 0))
      if (excess > 0)
        eff[c.id] = (eff[c.id] ?? 0) - excess * k
    }
    over -= cut
  }
  /* 第二优先：全部固定列按可让空间（现宽−下限）比例分摊，压到下限为止 */
  if (over > 0) {
    const givePool = fixed.reduce(
      (s, c) => s + Math.max(0, (eff[c.id] ?? 0) - (floors[c.id] ?? 0)),
      0,
    )
    if (givePool > 0) {
      const k = Math.min(1, over / givePool)
      for (const c of fixed) {
        const give = Math.max(0, (eff[c.id] ?? 0) - (floors[c.id] ?? 0))
        if (give > 0)
          eff[c.id] = (eff[c.id] ?? 0) - give * k
      }
    }
  }
  return eff
}

/**
 * @description 由可见列派生行的 grid 模板串（表头与行共用同一模板保证对齐）。
 * @param cols 可见列集合（visibleColumns 的结果）。
 * @param widths 偏好宽度覆盖表（缺条目用列默认宽；弹性列忽略覆盖）。
 * @param trackSpace 可用轨道空间 px（null=未测量，不压缩）。
 * @param override 调宽拖拽中的冻结快照（传入时跳过压缩，各列直接取快照宽；弹性列仍取 1fr）。
 * @returns 模板串；列宽总和经 fitWidths 保证不超过可用空间，横向永不溢出。
 *          弹性列恒以 minmax(下限,1fr) 吸收剩余空间，故列表始终填满、右侧不残留空白。
 */
export function gridTemplate(
  cols: ColumnDef[],
  widths: Partial<Record<ColumnId, number>>,
  trackSpace: number | null,
  override?: Partial<Record<ColumnId, number>> | null,
): string {
  if (override) {
    return cols
      .map((c) => {
        if (c.flex)
          return `minmax(${c.minWidth ?? FALLBACK_MIN_WIDTH}px,1fr)`
        return `${override[c.id] ?? widths[c.id] ?? c.width}px`
      })
      .join(' ')
  }
  const eff = fitWidths(cols, widths, trackSpace)
  return cols
    .map((c) => {
      if (c.flex)
        return `minmax(${c.minWidth ?? FALLBACK_MIN_WIDTH}px,1fr)`
      return `${eff[c.id] ?? c.width}px`
    })
    .join(' ')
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

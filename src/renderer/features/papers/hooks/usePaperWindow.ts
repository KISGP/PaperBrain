/**
 * @description 论文窗口取数：按可视区请求区段页并缓存已加载页，滚动条与行数按全库总数（total）撑开。
 */

import { usePaperWindowRev } from '@renderer/features/papers/store/windowRev'
import { type Paper, type PaperFilter, type PaperPage, type PaperSortDir, type PaperSortKey } from '@shared/types'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 单页行数（窗口请求粒度）。
 */
export const PAPER_PAGE_SIZE = 200

/**
 * @description 依赖最近阅读时间的论文页缓存前缀，用于在顺序变化时结束在途取数。
 */
export const READING_PAPER_PAGE_KEY = ['paperPage', 'reading'] as const
/** 按累计阅读时长排列的页缓存。 */
export const DURATION_PAPER_PAGE_KEY = ['paperPage', 'duration'] as const

/**
 * @description 预取边界：可视区外额外保持一页。
 */
const PREFETCH_PAGES = 1

/**
 * @description 窗口查询条件（排序列/方向/筛选）。
 */
export interface PaperWindowQuery {
  sort: PaperSortKey | null
  dir: PaperSortDir
  filter?: PaperFilter | null
}

/**
 * @description 窗口取数状态：总数、按索引取行、按可视区补页。
 */
export interface PaperWindow {
  /** 当前排序、筛选和数据纪元组成的窗口标识。 */
  queryKey: string
  /** 筛选后的全库总数（首次加载完成前为 0）。 */
  total: number
  /** 首屏是否仍在加载。 */
  loading: boolean
  /** 首屏查询失败信息；成功或无请求时为空串。 */
  error: string
  /** 取某索引的论文行；尚未加载返回 null。 */
  paperAt: (index: number) => Paper | null
  /** 已加载论文的位置，键为论文 id。 */
  paperIndexes: ReadonlyMap<string, number>
  /** 已加载且有数据的论文位置，按查询顺序排列。 */
  loadedIndexes: readonly number[]
  /** 判断当前显示的行号与主进程查询顺序是否属于同一数据版本。 */
  isOrderCurrent: () => boolean
  /** 更新取数范围，顺序待刷新时等待新版统一取页。 */
  ensureRange: (start: number, end: number) => void
}

/**
 * @description 可视区及预取边界覆盖的页序范围。
 */
interface PageRange {
  first: number
  last: number
}

/**
 * @description 当前显示的论文窗口及最近请求的可视区。
 */
interface PagesState {
  key: string
  refresh: number
  readingOrder: number | null
  pages: number[]
  range: PageRange | null
}

function pagesForRange(range: PageRange | null): number[] {
  const pages = [0]
  if (range) {
    for (let page = Math.max(1, range.first - PREFETCH_PAGES); page <= range.last; page++)
      pages.push(page)
  }
  return pages
}

/**
 * @description 查询条件或重置版本变化时回到首屏，后台刷新时保留当前窗口直至首页与可视区都取齐。
 * @param query 排序列、方向与筛选条件。
 * @returns 窗口状态与补页函数。
 * @remarks 依赖最近阅读时间的窗口在主窗口获焦时处理待更新顺序，期间暂停向待替换窗口补页。
 */
export function usePaperWindow({ sort, dir, filter }: PaperWindowQuery): PaperWindow {
  const { groupId = null, tagId = null, excludeGroupId = null, text = null } = filter ?? {}
  const queryClient = useQueryClient()
  const rev = usePaperWindowRev(s => s.rev)
  const refresh = usePaperWindowRev(s => s.refresh)
  const patchRev = usePaperWindowRev(s => s.patch)
  const orderField = sort === 'readingSeconds'
    ? 'durationOrder'
    : 'readingOrder'
  const usesReadingOrder = sort === null || sort === 'lastReadAt' || sort === 'readingSeconds'
  const readingOrder = usePaperWindowRev(s => usesReadingOrder ? s[orderField] : null)
  const mainWindowFocused = usePaperWindowRev(s => usesReadingOrder && s.mainWindowFocused)
  /** 上一次已知全库总数：纪元重置后首屏返回前用它撑住行数与滚动条，避免列表闪空 */
  const lastTotalRef = useRef(0)
  const key = JSON.stringify([
    sort,
    dir,
    groupId,
    tagId,
    excludeGroupId,
    text,
    rev,
  ])

  const [state, setState] = useState<PagesState>({
    key,
    refresh,
    readingOrder,
    pages: [0],
    range: null,
  })
  // 查询键变化（排序/筛选/纪元）：本次渲染即重置为首屏，避免沿用上一查询的页序
  if (state.key !== key) {
    setState({
      key,
      refresh,
      readingOrder,
      pages: [0],
      range: null,
    })
  }

  const { range } = state
  const refreshPending = state.refresh !== refresh
  const readingOrderPending = state.readingOrder !== readingOrder
  const orderPending = refreshPending || readingOrderPending
  const refreshing = refreshPending || (readingOrderPending && mainWindowFocused)
  const isOrderCurrent = useCallback((): boolean => {
    const current = usePaperWindowRev.getState()
    return current.rev === rev && state.refresh === current.refresh
      && (state.readingOrder === null || state.readingOrder === current[orderField])
  }, [
    rev,
    state.refresh,
    state.readingOrder,
    orderField,
  ])
  const pageQuery = useCallback((version: number, readVersion: number | null, page: number) => ({
    gcTime: 5000,
    queryKey: readVersion === null
      ? ['paperPage', key, version, page]
      : [
          ...sort === 'readingSeconds'
            ? DURATION_PAPER_PAGE_KEY
            : READING_PAPER_PAGE_KEY,
          key,
          version,
          readVersion,
          page,
        ],
    queryFn: (): Promise<PaperPage> => window.api.papersQuery({
      offset: page * PAPER_PAGE_SIZE,
      limit: PAPER_PAGE_SIZE,
      sort,
      dir,
      filter: { groupId, tagId, excludeGroupId, text },
    }),
  }), [
    key,
    sort,
    dir,
    groupId,
    tagId,
    excludeGroupId,
    text,
  ])

  const results = useQueries({
    queries: state.pages.map(page => ({
      ...pageQuery(state.refresh, state.readingOrder, page),
      enabled: !orderPending && isOrderCurrent,
    })),
  })

  useEffect(() => {
    if (!refreshing)
      return
    let disposed = false
    const isLatest = (): boolean => {
      const current = usePaperWindowRev.getState()
      return current.rev === rev && current.refresh === refresh
        && (readingOrder === null || current[orderField] === readingOrder)
    }
    if (!isLatest())
      return
    const load = async (): Promise<void> => {
      const requested = pagesForRange(range)
      const fetchPage = (page: number): Promise<PaperPage> => queryClient.fetchQuery(pageQuery(refresh, readingOrder, page))
      const [first] = await Promise.all(requested.map(fetchPage))
      if (disposed || !isLatest())
        return

      // 结果缩短时视口会向上收回，切换前补齐收回后可能显示的尾页。
      const lastPage = Math.max(0, Math.ceil(first.total / PAPER_PAGE_SIZE) - 1)
      const shift = range
        ? Math.max(0, range.last - lastPage)
        : 0
      const pages = shift && range
        ? pagesForRange({ first: range.first - shift, last: lastPage })
        : requested
      const missing = pages.filter(page => !requested.includes(page))
      if (missing.length)
        await Promise.all(missing.map(fetchPage))
      if (!disposed && isLatest()) {
        setState(current => isLatest() && current.key === key && current.range === range
          ? {
              ...current,
              refresh,
              readingOrder,
              pages,
            }
          : current)
      }
    }
    void load().catch((error: unknown) => {
      if (!disposed && isLatest())
        toast.error(`刷新论文列表失败：${String((error as Error)?.message ?? error)}`, { id: 'paper-window-refresh' })
    })
    return () => {
      disposed = true
    }
  }, [
    key,
    pageQuery,
    orderField,
    queryClient,
    range,
    readingOrder,
    refresh,
    refreshing,
    rev,
  ])

  /** 数据签名：页集合或任一页数据版本变化时重建行映射 */
  const signature = results.map(r => `${r.dataUpdatedAt}:${r.status}`).join('|')
  const { rows, paperIndexes, loadedIndexes } = useMemo(() => {
    const map = new Map<number, Paper>()
    const paperIndexes = new Map<string, number>()
    state.pages.forEach((page, i) => {
      const data = results[i]?.data
      if (!data)
        return
      data.rows.forEach((p, j) => {
        const index = page * PAPER_PAGE_SIZE + j
        map.set(index, p)
        paperIndexes.set(p.id, index)
      })
    })
    return {
      rows: map,
      paperIndexes,
      loadedIndexes: [
        ...map.keys(),
      ],
    }
    // eslint-disable-next-line react/exhaustive-deps -- signature 覆盖 results 的数据与页集合变化，patchRev 覆盖就地补丁
  }, [
    signature,
    state.pages,
    state.refresh,
    state.readingOrder,
    patchRev,
  ])

  const freshTotal = useMemo(() => {
    for (const r of results) {
      if (r.data)
        return (r.data).total
    }
    return null
    // eslint-disable-next-line react/exhaustive-deps -- signature 覆盖 results 的数据变化
  }, [signature, state.refresh, state.readingOrder])
  if (freshTotal !== null)
    lastTotalRef.current = freshTotal
  const total = freshTotal ?? lastTotalRef.current

  const loading = results[0]?.isLoading === true || (orderPending && results[0]?.isPending === true)
  const firstError = results.find(r => r.error)?.error
  const error = firstError
    ? String((firstError)?.message ?? firstError)
    : ''

  const paperAt = useCallback((index: number): Paper | null => rows.get(index) ?? null, [rows])

  const ensureRange = useCallback((start: number, end: number): void => {
    const first = Math.max(0, Math.floor(start / PAPER_PAGE_SIZE))
    const last = Math.max(0, Math.floor(end / PAPER_PAGE_SIZE) + PREFETCH_PAGES)
    setState((prev) => {
      if (prev.range?.first === first && prev.range.last === last)
        return prev
      const range = { first, last }
      const current = usePaperWindowRev.getState()
      if (prev.refresh !== current.refresh || (prev.readingOrder !== null && prev.readingOrder !== current[orderField]))
        return { ...prev, range }
      return {
        ...prev,
        range,
        pages: pagesForRange(range),
      }
    })
  }, [orderField])

  return {
    queryKey: key,
    total,
    loading,
    error,
    paperAt,
    paperIndexes,
    loadedIndexes,
    isOrderCurrent,
    ensureRange,
  }
}

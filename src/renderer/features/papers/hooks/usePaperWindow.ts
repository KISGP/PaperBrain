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
  /** 保证覆盖 [start, end] 的页已请求（含预取边界）。 */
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
  pages: number[]
  range: PageRange | null
}

function pagesForRange(range: PageRange | null): number[] {
  const pages = [0]
  if (range) {
    for (let page = Math.max(1, range.first); page <= range.last; page++)
      pages.push(page)
  }
  return pages
}

/**
 * @description 查询条件或重置版本变化时回到首屏，后台刷新时保留当前窗口直至首页与可视区都取齐。
 * @param query 排序列、方向与筛选条件。
 * @returns 窗口状态与补页函数。
 * @remarks 后台刷新的页按版本隔离，滚动补页只读当前显示版本。
 */
export function usePaperWindow({ sort, dir, filter }: PaperWindowQuery): PaperWindow {
  const { groupId = null, tagId = null, excludeGroupId = null, text = null } = filter ?? {}
  const queryClient = useQueryClient()
  const rev = usePaperWindowRev(s => s.rev)
  const refresh = usePaperWindowRev(s => s.refresh)
  const patchRev = usePaperWindowRev(s => s.patch)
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
    pages: [0],
    range: null,
  })
  // 查询键变化（排序/筛选/纪元）：本次渲染即重置为首屏，避免沿用上一查询的页序
  if (state.key !== key) {
    setState({
      key,
      refresh,
      pages: [0],
      range: null,
    })
  }

  const { range } = state
  const refreshing = state.refresh !== refresh
  const pageQuery = useCallback((version: number, page: number) => ({
    queryKey: ['paperPage', key, version, page],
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
      ...pageQuery(state.refresh, page),
      enabled: !refreshing,
    })),
  })

  useEffect(() => {
    if (!refreshing)
      return
    let disposed = false
    const isLatest = (): boolean => {
      const current = usePaperWindowRev.getState()
      return current.rev === rev && current.refresh === refresh
    }
    const load = async (): Promise<void> => {
      const requested = pagesForRange(range)
      const fetchPage = (page: number): Promise<PaperPage> => queryClient.fetchQuery(pageQuery(refresh, page))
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
          ? { ...current, refresh, pages }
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
    queryClient,
    range,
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
    patchRev,
  ])

  const freshTotal = useMemo(() => {
    for (const r of results) {
      if (r.data)
        return (r.data).total
    }
    return null
    // eslint-disable-next-line react/exhaustive-deps -- signature 覆盖 results 的数据变化
  }, [signature, state.refresh])
  if (freshTotal !== null)
    lastTotalRef.current = freshTotal
  const total = freshTotal ?? lastTotalRef.current

  const loading = results[0]?.isLoading === true
  const firstError = results.find(r => r.error)?.error
  const error = firstError
    ? String((firstError)?.message ?? firstError)
    : ''

  const paperAt = useCallback((index: number): Paper | null => rows.get(index) ?? null, [rows])

  const ensureRange = useCallback((start: number, end: number): void => {
    const first = Math.max(0, Math.floor(start / PAPER_PAGE_SIZE))
    const last = Math.max(0, Math.floor(end / PAPER_PAGE_SIZE) + PREFETCH_PAGES)
    const { refresh } = usePaperWindowRev.getState()
    setState((prev) => {
      if (prev.range?.first === first && prev.range.last === last)
        return prev
      const range = { first, last }
      if (prev.refresh !== refresh)
        return { ...prev, range }
      const missing = pagesForRange(range).filter(page => !prev.pages.includes(page))
      return {
        ...prev,
        range,
        pages: missing.length
          ? [
              ...prev.pages,
              ...missing,
            ].sort((a, b) => a - b)
          : prev.pages,
      }
    })
  }, [])

  return {
    queryKey: key,
    total,
    loading,
    error,
    paperAt,
    paperIndexes,
    loadedIndexes,
    ensureRange,
  }
}

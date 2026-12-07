/**
 * @description 论文窗口取数：按可视区请求区段页并缓存已加载页，滚动条与行数按全库总数（total）撑开。
 */

import { usePaperWindowRev } from '@renderer/features/papers/store/windowRev'
import { type Paper, type PaperFilter, type PaperPage, type PaperSortDir, type PaperSortKey } from '@shared/types'
import { useQueries } from '@tanstack/react-query'
import { useCallback, useMemo, useRef, useState } from 'react'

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

interface PagesState {
  /** 状态所属查询键（键变化即重置为首屏） */
  key: string
  /** 已请求的页序号（升序） */
  pages: number[]
}

/**
 * @description 论文窗口 hook：查询键（排序列/方向/筛选/纪元的组合）变化时重置为首屏，滚动补页只追加已请求页。
 * @param query 排序列、方向与筛选条件。
 * @returns 窗口状态与补页函数。
 * @remarks 纪元由结构性变更（增删、成员关系、批量操作）递增；行级编辑走缓存补丁，不重置已加载页。
 */
export function usePaperWindow(query: PaperWindowQuery): PaperWindow {
  const filter = query.filter ?? null
  const filterKey = JSON.stringify(filter)
  const rev = usePaperWindowRev(s => s.rev)
  const patchRev = usePaperWindowRev(s => s.patch)
  /** 上一次已知全库总数：纪元重置后首屏返回前用它撑住行数与滚动条，避免列表闪空 */
  const lastTotalRef = useRef(0)
  const key = JSON.stringify([query.sort, query.dir, filterKey, rev])

  const [state, setState] = useState<PagesState>({
    key,
    pages: [0],
  })
  // 查询键变化（排序/筛选/纪元）：本次渲染即重置为首屏，避免沿用上一查询的页序
  if (state.key !== key) {
    setState({
      key,
      pages: [0],
    })
  }

  const results = useQueries({
    queries: state.pages.map(page => ({
      queryKey: ['paperPage', key, page],
      queryFn: async (): Promise<PaperPage> =>
        window.api.papersQuery({
          offset: page * PAPER_PAGE_SIZE,
          limit: PAPER_PAGE_SIZE,
          sort: query.sort,
          dir: query.dir,
          filter,
        }),
    })),
  })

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
  }, [signature, state.pages, patchRev])

  const freshTotal = useMemo(() => {
    for (const r of results) {
      if (r.data)
        return (r.data).total
    }
    return null
    // eslint-disable-next-line react/exhaustive-deps -- signature 覆盖 results 的数据变化
  }, [signature])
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
    setState((prev) => {
      const missing: number[] = []
      for (let i = first; i <= last; i++) {
        if (!prev.pages.includes(i))
          missing.push(i)
      }
      if (!missing.length)
        return prev
      return {
        key: prev.key,
        pages: [
          ...prev.pages,
          ...missing,
        ].sort((a, b) => a - b),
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

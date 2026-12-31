import { type BulkPaperSpec, type PaperFilter } from '@shared/types'
import { useCallback, useMemo, useState } from 'react'

export type PaperSelection = ReturnType<typeof usePaperSelection>

/**
 * @description 管理当前列表的多选状态。普通模式记录选中的论文，全选模式只记录排除项。
 * @param filter 当前列表的查询范围。
 * @param total 当前查询的论文总数。
 * @returns 供工具栏、论文行和批量操作共用的选择状态与操作。
 */
export function usePaperSelection(filter: PaperFilter | null, total: number) {
  const [selectMode, setSelectMode] = useState(false)
  const [selectAll, setSelectAll] = useState(false)
  const [ids, setIds] = useState(() => new Set<string>())

  const clearSelect = useCallback(() => {
    setIds(new Set())
    setSelectAll(false)
  }, [])

  function toggleSelectMode() {
    if (selectMode)
      clearSelect()
    setSelectMode(!selectMode)
  }

  function toggleSelectAll() {
    setIds(new Set())
    setSelectAll(!selectAll)
  }

  const toggleSelect = useCallback((id: string) => {
    setIds((prev) => {
      const next = new Set(prev)
      if (next.has(id))
        next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const removeFromSelection = useCallback((id: string) => {
    setIds((prev) => {
      if (!prev.has(id))
        return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }, [])

  const isRowSelected = useCallback((id: string) => selectAll !== ids.has(id), [selectAll, ids])
  const bulkSpec = useMemo<BulkPaperSpec>(() => selectAll
    ? {
        scope: 'filter',
        filter,
        excludeIds: [...ids],
      }
    : {
        scope: 'ids',
        ids: [...ids],
      }, [filter, ids, selectAll])

  return {
    selectMode,
    selectAll,
    toggleSelectMode,
    toggleSelectAll,
    toggleSelect,
    clearSelect,
    removeFromSelection,
    isRowSelected,
    bulkSpec,
    selectCount: selectAll
      ? Math.max(0, total - ids.size)
      : ids.size,
  }
}

/**
 * @description 统一的应用上下文 Hook：组合 Zustand（UI 状态）+ TanStack Query（字典与窗口数据）。
 */

import { DURATION_PAPER_PAGE_KEY, READING_PAPER_PAGE_KEY } from '@renderer/features/papers/hooks/usePaperWindow'
import { paperToListItem } from '@renderer/features/papers/lib/paper'
import { bumpPaperPatch, refreshPaperWindow, updateReadingDates, usePaperWindowRev } from '@renderer/features/papers/store/windowRev'
import { useIpcEvents } from '@renderer/hooks/useIpcEvents'
import { useUiStore } from '@renderer/store/store'
import {
  type BulkPaperSpec,
  type DictPayload,
  type Group,
  type Paper,
  type PaperDetail,
  type PaperPage,
  type PaperPatch,
  type Settings,
  type Tag,
  type Venue,
} from '@shared/types'
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 显示行与 patch 契约的合并：文本字段 null 表示清空，与重取的出库行一致（显示类型未标注 null）。
 */
function mergeRow<T extends Paper>(row: T, patch: PaperPatch | Paper): T {
  return {
    ...row,
    ...patch,
  }
}

/**
 * @description 在所有已加载的窗口页缓存里按 id 打补丁；未命中任何页时不产生缓存写入。
 * @param qc 查询客户端。
 * @param id 论文 id。
 * @param patch 待合并字段（patch 契约或完整行）。
 */
function patchWindowRows(qc: QueryClient, id: string, patch: PaperPatch | Paper): void {
  qc.setQueriesData<PaperPage>({
    queryKey: ['paperPage'],
  }, (old) => {
    if (!old?.rows.some(row => row.id === id))
      return undefined
    return {
      ...old,
      rows: old.rows.map(r => (r.id === id
        ? mergeRow(r, patch)
        : r)),
    }
  })
  const detail = qc.getQueryData<PaperDetail>(['paperDetail', id])
  if (detail && detail.id === id) {
    qc.setQueryData(['paperDetail', id], mergeRow(detail, patch))
  }
  bumpPaperPatch()
}

/**
 * @description 在主窗口根部订阅阅读变更，并跟踪窗口何时可以刷新阅读顺序。
 */
export function usePaperReadingEvents(): void {
  const qc = useQueryClient()
  useEffect(() => {
    let midnight: number
    const schedule = (): void => {
      window.clearTimeout(midnight)
      updateReadingDates()
      const next = new Date()
      next.setHours(24, 0, 0, 0)
      midnight = window.setTimeout(schedule, Math.max(1, next.getTime() - Date.now()))
    }
    schedule()
    const onFocus = (): void => {
      schedule()
      usePaperWindowRev.setState({ mainWindowFocused: true })
    }
    const onBlur = (): void => usePaperWindowRev.setState({ mainWindowFocused: false })
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    usePaperWindowRev.setState({
      mainWindowFocused: document.hasFocus(),
    })
    return () => {
      window.clearTimeout(midnight)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
    }
  }, [])
  useIpcEvents(() => [
    window.api.on('paper-title-translated', ({ payload }) => {
      patchWindowRows(qc, payload.paperId, { titleTranslation: payload.titleTranslation })
      if (!payload.batch)
        refreshPaperWindow()
    }),
    window.api.on('title-batch-progress', ({ payload }) => {
      if (payload.state !== 'running')
        refreshPaperWindow()
    }),
    window.api.on('reading-progress-changed', ({ payload }) => {
      if (!payload?.paperId || typeof payload.progress !== 'number')
        return
      patchWindowRows(qc, payload.paperId, { progress: payload.progress, progressSource: payload.progressSource })
    }),
    window.api.on('reading-stats-changed', ({ payload }) => {
      const { paperId, readingSeconds, readingDays } = payload
      void qc.cancelQueries({ queryKey: DURATION_PAPER_PAGE_KEY })
      usePaperWindowRev.setState(s => ({ durationOrder: s.durationOrder + 1 }))
      patchWindowRows(qc, paperId, { id: paperId, readingSeconds, readingDays })
    }),
    window.api.on('reading-last-read-changed', ({ payload }) => {
      if (!payload?.paperId || !payload.lastReadAt)
        return
      void qc.invalidateQueries({
        queryKey: ['recentPapers'],
      })
      // 主进程已使排序缓存失效，结束旧版本的在途请求再更新缓存字段。
      void qc.cancelQueries({ queryKey: READING_PAPER_PAGE_KEY })
      usePaperWindowRev.setState(s => ({ readingOrder: s.readingOrder + 1 }))
      patchWindowRows(qc, payload.paperId, { lastReadAt: payload.lastReadAt })
    }),
  ])
}

/**
 * @description 应用级数据门面 hook：字典查询、窗口刷新与论文/分组/标签动作的统一入口。
 * @returns 字典数据、配置和稳定动作，界面状态由调用方按字段订阅。
 */
export function useApp() {
  const ui = useUiStore.getState()
  const qc = useQueryClient()

  const dictQuery = useQuery({
    queryKey: ['dict'],
    queryFn: () => window.api.dictLoad(),
  })
  const configQuery = useQuery({
    queryKey: ['config'],
    queryFn: () => window.api.getConfig(),
    retry: false,
  })

  const dict = dictQuery.data
  const tags = useMemo<Tag[]>(() => (Array.isArray(dict?.tags)
    ? dict.tags
    : []), [dict])
  const groups = useMemo<Group[]>(
    () => (Array.isArray(dict?.groups)
      ? dict.groups
      : []),
    [dict],
  )
  const venues = useMemo<Venue[]>(
    () => (Array.isArray(dict?.venues)
      ? dict.venues
      : []),
    [dict],
  )
  const groupCounts = useMemo<Record<string, number>>(() => dict?.groupCounts ?? {}, [dict])
  const tagCounts = useMemo<Record<string, number>>(() => dict?.tagCounts ?? {}, [dict])
  const tagDirectCounts = useMemo<Record<string, number>>(() => dict?.tagDirectCounts ?? {}, [dict])
  const inheritedTagIds = useMemo<Set<string>>(
    () => new Set(Array.isArray(dict?.inheritedTagIds)
      ? dict.inheritedTagIds
      : []),
    [dict],
  )

  const settings = useMemo<Settings>(() => configQuery.data ?? {}, [configQuery.data])
  const loaded = dictQuery.isFetched || dictQuery.isError
  const error = dictQuery.error
    ? `加载失败：${String((dictQuery.error)?.message ?? dictQuery.error)}`
    : ''

  /** 刷新字典与图谱载荷（标签/分组/来源/计数与论文挂接同源变化） */
  const reloadDict = useCallback(() => {
    void qc.invalidateQueries({
      queryKey: ['dict'],
    })
    void qc.invalidateQueries({
      queryKey: ['graph'],
    })
  }, [qc])

  /** 刷新整包数据：字典重取，并在新窗口数据到齐后切换列表。 */
  const reload = useCallback(() => {
    reloadDict()
    refreshPaperWindow()
  }, [reloadDict])

  const patchPaper = useCallback(
    async (id: string, patch: PaperPatch) => {
      if (!patch.tagChange)
        patchWindowRows(qc, id, patch)
      try {
        const updated = await window.api.updatePaper(id, patch)
        if (updated && updated.id) {
          void qc.invalidateQueries({
            queryKey: ['recentPapers'],
          })
          // 写命令返回完整行：详情缓存直存，窗口缓存投影成列表行（剥摘要/附件重字段）
          if (patch.tagChange) {
            void qc.cancelQueries({
              queryKey: ['paperDetail', id],
              exact: true,
            })
          }
          qc.setQueryData(['paperDetail', id], updated)
          patchWindowRows(qc, id, paperToListItem(updated))
          // 标签与来源写入由主进程广播统一刷新字典、图谱和窗口。
          // 排序相关字段可能改变行序；后台取齐当前窗口后再切换，避免新旧页序混用。
          if (!('tags' in patch || 'venue' in patch || 'tagChange' in patch) && ('pinned' in patch || 'title' in patch))
            refreshPaperWindow()
        }
      }
      catch (e) {
        toast.error(`保存修改失败：${String((e as Error)?.message ?? e)}`)
        if (!patch.tagChange) {
          refreshPaperWindow()
          reloadDict()
        }
      }
    },
    [qc, reloadDict],
  )

  /* ---------- 分组（名义集合；字典与计数随 dict 下发，列表在新数据到齐后切换） ---------- */

  /** 新建分组；重名等错误向上抛给调用方提示 */
  const addGroup = useCallback(
    async (name: string): Promise<Group> => {
      const g = await window.api.addGroup(name)
      reloadDict()
      return g
    },
    [reloadDict],
  )

  /** 重命名分组；重名等错误向上抛给调用方提示 */
  const renameGroup = useCallback(
    async (id: string, name: string): Promise<Group> => {
      const g = await window.api.renameGroup(id, name)
      reloadDict()
      return g
    },
    [reloadDict],
  )

  /** 删除分组（成员论文保留）；删的是当前打开的分组时退回列表视图 */
  const deleteGroup = useCallback(
    async (id: string): Promise<boolean> => {
      const ok = await window.api.deleteGroup(id)
      reloadDict()
      if (ok)
        refreshPaperWindow()
      if (ok && useUiStore.getState().activeGroupId === id) {
        useUiStore.getState().setView('list')
        useUiStore.setState({ activeGroupId: null })
      }
      return ok
    },
    [reloadDict],
  )

  /** 批量把条目加入分组（已在内的跳过）；完成后重取字典与窗口 */
  const addToGroup = useCallback(
    async (groupId: string, itemIds: string[]): Promise<void> => {
      await window.api.addToGroup(groupId, itemIds)
      reloadDict()
      refreshPaperWindow()
    },
    [reloadDict],
  )

  /** 把条目移出分组（论文本体不动）；完成后重取字典与窗口 */
  const removeFromGroup = useCallback(
    async (groupId: string, itemId: string): Promise<void> => {
      await window.api.removeFromGroup(groupId, itemId)
      reloadDict()
      refreshPaperWindow()
    },
    [reloadDict],
  )

  /** 按筛选范围批量加入分组；完成后重取字典与窗口 */
  const bulkAddGroup = useCallback(
    async (groupId: string, spec: BulkPaperSpec): Promise<number> => {
      const r = await window.api.bulkAddGroup(groupId, spec)
      reloadDict()
      refreshPaperWindow()
      return r.added
    },
    [reloadDict],
  )

  /** 按筛选范围批量套用标签；完成后重取字典与窗口 */
  const bulkAddTag = useCallback(
    async (tagId: string, spec: BulkPaperSpec): Promise<number> => {
      const r = await window.api.bulkAddTag(tagId, spec)
      reloadDict()
      refreshPaperWindow()
      return r.added
    },
    [reloadDict],
  )

  /** 出处改名/并入（目标名已存在则合并）；完成后重取字典与窗口 */
  const renameVenue = useCallback(
    async (id: string, name: string): Promise<{ merged: boolean, moved: number }> => {
      const r = await window.api.renameVenue(id, name)
      reloadDict()
      return r
    },
    [reloadDict],
  )

  /** 删除零引用出处条目；完成后重取字典（论文行不受影响，不刷窗口） */
  const deleteVenue = useCallback(
    async (id: string): Promise<void> => {
      await window.api.deleteVenue(id)
      reloadDict()
    },
    [reloadDict],
  )

  /** 新建出处（名字折大小写幂等，已存在返回现有行）；完成后重取字典（论文行不受影响，不刷窗口） */
  const addVenue = useCallback(
    async (name: string): Promise<{ id: string, name: string }> => {
      const r = await window.api.addVenue(name)
      reloadDict()
      return r
    },
    [reloadDict],
  )

  /** 标签改名（支持 a/b 路径：跨级并入或移动+改名）；完成后重取字典与窗口 */
  const renameTag = useCallback(
    async (id: string, name: string): Promise<{ merged: boolean, moved: number }> => {
      const r = await window.api.renameTag(id, name)
      reloadDict()
      return r
    },
    [reloadDict],
  )

  /** 批量删除标签（摘除式，含子树）；完成后重取字典与窗口 */
  const deleteTag = useCallback(
    async (ids: string[]): Promise<{ removed: number, affected: number }> => {
      const r = await window.api.deleteTags(ids)
      reloadDict()
      return r
    },
    [reloadDict],
  )

  /** 设标签显式色（HEX，无清除入口）；仅展示变化，重取字典不刷窗口 */
  const setTagColor = useCallback(
    async (id: string, color: string): Promise<void> => {
      await window.api.setTagColor(id, color)
      reloadDict()
    },
    [reloadDict],
  )

  /** 按传入 id 顺序重排缓存中的 groups（仅内存，不落盘）；拖拽实时预览用 */
  const previewGroupsOrder = useCallback(
    (ids: string[]): void => {
      qc.setQueryData<DictPayload>(['dict'], (old) => {
        if (!old)
          return old
        const byId = new Map((old.groups ?? []).map(g => [g.id, g]))
        const ordered = ids.map(id => byId.get(id)).filter((g): g is Group => !!g)
        const rest = (old.groups ?? []).filter(g => !ids.includes(g.id))
        return {
          ...old,
          groups: [
            ...ordered,
            ...rest,
          ],
        }
      })
    },
    [qc],
  )

  /** 按传入 id 顺序重排分组：先乐观更新字典顺序，再持久化并重取字典 */
  const reorderGroups = useCallback(
    async (ids: string[]): Promise<void> => {
      previewGroupsOrder(ids)
      try {
        await window.api.reorderGroups(ids)
      }
      finally {
        reloadDict()
      }
    },
    [previewGroupsOrder, reloadDict],
  )

  /* ---------- 标签排序（仅同父兄弟；字典随 dict 载荷下发） ---------- */

  /** 按传入 id 顺序重排同父标签的 sortOrder（仅内存，不落盘）；拖拽实时预览用 */
  const previewTagsOrder = useCallback(
    (parentId: string | null, ids: string[]): void => {
      qc.setQueryData<DictPayload>(['dict'], (old) => {
        if (!old || !Array.isArray(old.tags))
          return old
        const rank = new Map(ids.map((id, i) => [id, i] as const))
        return {
          ...old,
          tags: old.tags.map((t) => {
            if ((t.parentId ?? null) !== parentId)
              return t
            const i = rank.get(t.id)
            return i == null
              ? t
              : { ...t, sortOrder: i }
          }),
        }
      })
    },
    [qc],
  )

  /** 按传入 id 顺序重排同父标签：先乐观更新 sortOrder，再持久化并重取字典 */
  const reorderTags = useCallback(
    async (parentId: string | null, ids: string[]): Promise<void> => {
      previewTagsOrder(parentId, ids)
      try {
        await window.api.reorderTags(parentId, ids)
      }
      finally {
        reloadDict()
      }
    },
    [previewTagsOrder, reloadDict],
  )

  const deletePaper = useCallback(
    async (id: string) => {
      try {
        await window.api.deletePaper(id)
      }
      catch (e) {
        // 删除失败保留行（乐观移除会让论文「消失后复活」）
        toast.error(`删除论文失败：${String((e as Error)?.message ?? e)}`)
        return false
      }
      useUiStore.getState().deactivatePaper(id)
      return true
    },
    [],
  )

  /** 按筛选范围批量删除（排除 id 生效）；返回实际删除条数 */
  const bulkDelete = useCallback(
    async (spec: BulkPaperSpec): Promise<number> => {
      const r = await window.api.bulkDelete(spec)
      useUiStore.getState().clearPaperRows()
      return r.deleted
    },
    [],
  )

  const addPaper = useCallback(
    async (payload: Record<string, unknown>): Promise<{ paper?: PaperDetail, error?: string, duplicate?: boolean, paperId?: string }> => {
      try {
        const saved = await window.api.addPaper(payload)
        if (saved && saved.duplicate)
          return { duplicate: true, paperId: saved.paperId }
        if (saved && saved.error)
          return { error: saved.error }
        const paper = saved.paper
        if (!paper)
          return { error: '入库失败' }
        qc.setQueryData(['paperDetail', paper.id], paper)
        useUiStore.getState().setSelId(paper.id)
        return { paper }
      }
      catch (e) {
        return {
          error: String((e as Error)?.message ?? e),
        }
      }
    },
    [qc],
  )

  return useMemo(() => ({
    tags,
    groups,
    venues,
    groupCounts,
    tagCounts,
    tagDirectCounts,
    inheritedTagIds,
    settings,
    loaded,
    error,
    setSelId: ui.setSelId,
    clearPaperRows: ui.clearPaperRows,
    setView: ui.setView,
    toggleSettings: ui.toggleSettings,
    setPopOpen: ui.setPopOpen,
    setSideOpen: ui.setSideOpen,
    setInspectorOpen: ui.setInspectorOpen,
    setGraphSettingsOpen: ui.setGraphSettingsOpen,
    toggleGroupsCollapsed: ui.toggleGroupsCollapsed,
    toggleTagsCollapsed: ui.toggleTagsCollapsed,
    toggleRecentCollapsed: ui.toggleRecentCollapsed,
    toggleTagExpanded: ui.toggleTagExpanded,
    toggleRailProgressCollapsed: ui.toggleRailProgressCollapsed,
    openGroup: ui.openGroup,
    openTag: ui.openTag,
    // 动作
    patchPaper,
    deletePaper,
    bulkDelete,
    addPaper,
    addGroup,
    renameGroup,
    deleteGroup,
    addToGroup,
    removeFromGroup,
    bulkAddGroup,
    bulkAddTag,
    renameVenue,
    deleteVenue,
    addVenue,
    reorderGroups,
    previewGroupsOrder,
    reorderTags,
    renameTag,
    deleteTag,
    setTagColor,
    previewTagsOrder,
    reload,
    reloadDict,
  }), [
    tags,
    groups,
    venues,
    groupCounts,
    tagCounts,
    tagDirectCounts,
    inheritedTagIds,
    settings,
    loaded,
    error,
    ui.setSelId,
    ui.clearPaperRows,
    ui.setView,
    ui.toggleSettings,
    ui.setPopOpen,
    ui.setSideOpen,
    ui.setInspectorOpen,
    ui.setGraphSettingsOpen,
    ui.toggleGroupsCollapsed,
    ui.toggleTagsCollapsed,
    ui.toggleRecentCollapsed,
    ui.toggleTagExpanded,
    ui.toggleRailProgressCollapsed,
    ui.openGroup,
    ui.openTag,
    patchPaper,
    deletePaper,
    bulkDelete,
    addPaper,
    addGroup,
    renameGroup,
    deleteGroup,
    addToGroup,
    removeFromGroup,
    bulkAddGroup,
    bulkAddTag,
    renameVenue,
    deleteVenue,
    addVenue,
    reorderGroups,
    previewGroupsOrder,
    reorderTags,
    renameTag,
    deleteTag,
    setTagColor,
    previewTagsOrder,
    reload,
    reloadDict,
  ])
}

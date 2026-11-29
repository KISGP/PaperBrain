// 网络检索面板卸载后保留本次会话的输入、来源、筛选和查询结果。
// 结果缓存统一在主进程（runSearch 的 TTL 结果缓存，同词同筛选同游标命中秒回），本层每次动作都发
// search_papers，不做二次判定。纯内存态：重启即清，不落库；历史 LRU 上限 20，条目 = 词 + 提交时筛选快照。

import type { SearchSourceId } from '@shared/search-net/sources'
import type { SearchItem as SharedSearchItem } from '@shared/search-net/types'
import type { SearchFilters, SearchSort } from '../../../../shared/arxiv/domain'
import { sourceCapabilities, sourceConsumesFilters, sourceSupportsSort } from '@shared/search-net/capabilities'
import toast from 'react-hot-toast'
import { create } from 'zustand'
import {
  filtersKey,
  hasActiveFilters,
  normalizeFilters,

  SORT_OPTIONS,
} from '../../../../shared/arxiv/domain'
import { SEARCH_SOURCES } from '../lib/sources'

export type SearchItem = SharedSearchItem

/**
 * @description 源 id → 显示名（错误提示用；与注册表同源）。
 */
const SOURCE_LABEL: Record<string, string> = Object.fromEntries(
  SEARCH_SOURCES.map(d => [d.id, d.label]),
)

const PAGE = 20
const HISTORY_MAX = 20

/**
 * @description 历史条目：词 + 提交时的筛选快照（点击完整还原）。
 */
export interface SearchHistoryEntry {
  word: string
  filters: SearchFilters
}

export interface SourceSearchState {
  /** 该源状态对应的词（请求身份的一部分；词不同 = 不同结果） */
  word: string
  /** 该源状态对应的筛选快照（请求身份的一部分；与 word 一起构成结果归属） */
  filters: SearchFilters | null
  items: SearchItem[]
  /** 下一页游标（null = 无后续页；由响应 next 透传，消费方不感知各源分页机制） */
  cursor: string | null
  hasMore: boolean
  loading: boolean
  error: string
  started: boolean
  /** 请求代数：任何新一轮动作递增，旧响应按代数丢弃（防快速连搜串词覆盖） */
  reqId: number
}

function emptySource(): SourceSearchState {
  return {
    word: '',
    filters: null,
    items: [],
    cursor: null,
    hasMore: false,
    loading: false,
    error: '',
    started: false,
    reqId: 0,
  }
}

function emptySources(): Record<string, SourceSearchState> {
  const m: Record<string, SourceSearchState> = {}
  for (const id of Object.keys(SOURCE_LABEL)) m[id] = emptySource()
  return m
}

interface SearchStore {
  /** 输入框内容（未 trim 原文） */
  q: string
  /** 当前结果对应的词（trim 后；纯筛选检索时为空串） */
  cur: string
  started: boolean
  /** 来源选择（"all" 或单源 id；会话内保留，切视图不重置） */
  sel: SearchSourceId | 'all'
  // 高级筛选面板开合状态。
  advancedOpen: boolean
  /** 高级面板当前筛选（编辑态，提交时生效；切视图/切源保留，重启清空） */
  filters: SearchFilters
  sources: Record<string, SourceSearchState>
  /** 当前结果实际检索的源（能力过滤后的注册表顺序；聚合与分页共用） */
  queryIds: string[]
  /** 当前结果提交时的排序键（编辑态改动待提交生效） */
  querySort?: SearchSort
  /** 最近搜索（LRU，新词在前） */
  history: SearchHistoryEntry[]
  setQ: (q: string) => void
  setSel: (sel: SearchSourceId | 'all') => void
  setAdvancedOpen: (open: boolean) => void
  setFilters: (f: SearchFilters) => void
  /** 搜索动作（提交/历史词共用）：能力过滤后逐源重搜覆盖（结果缓存在主进程，命中即秒回） */
  runSearch: (word: string, activeIds: string[], filters?: SearchFilters) => void
  /** 分页加载（与缓存无关，按指定源或当前参与来源的 cursor 续拉） */
  loadMore: (ids?: string[]) => void
  /** 重试指定源的失败页（首屏失败后可重新发起） */
  retry: (ids?: string[]) => void
  fetchSource: (source: string, query: string, cursor: string | null, filters?: SearchFilters) => Promise<void>
}

/**
 * @description 检索页状态（查询词、游标、加载态、高级面板与历史快照）。
 */
export const useSearchStore = create<SearchStore>((set, get) => ({
  q: '',
  cur: '',
  started: false,
  sel: 'all',
  advancedOpen: false,
  filters: {},
  sources: emptySources(),
  queryIds: [],
  querySort: undefined,
  history: [],

  setQ: q => set({ q }),
  setSel: sel => set({ sel }),
  setAdvancedOpen: advancedOpen => set({ advancedOpen }),
  setFilters: f => set({
    filters: normalizeFilters(f),
  }),

  fetchSource: async (source, query, cursor, filters) => {
    const prev = get().sources[source] || emptySource()
    const rid = prev.reqId + 1
    set(st => ({
      sources: {
        ...st.sources,
        [source]: {
          ...(st.sources[source] || emptySource()),
          loading: true,
          error: '',
          started: true,
          reqId: rid,
        },
      },
    }))
    try {
      if (!window.api || !window.api.searchPapers)
        throw new Error('搜索接口不可用')
      const res = await window.api.searchPapers(query, source, cursor, PAGE, filters)
      const items = (res && res.items) || []
      set((st) => {
        const s = st.sources[source]
        // 过期响应（期间有新动作递增 reqId / 换词换筛选）丢弃，防止串词覆盖
        if (!s || s.reqId !== rid || s.word !== query || filtersKey(s.filters) !== filtersKey(filters))
          return {}
        return {
          sources: {
            ...st.sources,
            [source]: {
              ...s,
              items: s.items.concat(items),
              cursor: res?.next ?? null,
              hasMore: !!(res && res.has_more),
              loading: false,
              error: '',
              started: true,
            },
          },
        }
      })
    }
    catch (err) {
      const msg = (err as Error)?.message || String(err || '搜索失败')
      const label = SOURCE_LABEL[source] || source
      set((st) => {
        const s = st.sources[source]
        if (!s || s.reqId !== rid)
          return {}
        return {
          sources: {
            ...st.sources,
            [source]: {
              ...s,
              loading: false,
              error: msg,
              started: true,
            },
          },
        }
      })
      toast.error(`${label} 搜索失败：${msg}`)
    }
  },

  runSearch: (word, activeIds, filters) => {
    const w = word.trim()
    const f = normalizeFilters(filters ?? get().filters)
    // 词与筛选至少其一（纯筛选检索；无任何条件不动作）
    if (!w && !hasActiveFilters(f))
      return
    // 能力过滤：不支持的排序不派发；纯筛选只派发给真正消费至少一项筛选的源
    const caps = activeIds.flatMap((id) => {
      const c = sourceCapabilities(id)
      return c
        ? [
            { id, caps: c },
          ]
        : []
    })
    const sort = f.sort
    const sortOk = sort
      ? caps.filter(x => sourceSupportsSort(x.caps, sort))
      : caps
    const ids = (w
      ? sortOk
      : sortOk.filter(x => sourceConsumesFilters(x.caps, f))).map(x => x.id)
    if (!ids.length) {
      const label = sort
        ? (SORT_OPTIONS.find(o => o.v === sort)?.label ?? sort)
        : ''
      if (sort && !sortOk.length)
        toast.error(`所选来源均不支持${label}排序`)
      else if (!w)
        toast.error('所选来源均不支持当前筛选条件')
      else toast.error('没有可用的搜索来源')
      return
    }
    const st = get()
    const fk = filtersKey(f)
    const sources = { ...st.sources }
    for (const id of ids) {
      sources[id] = {
        ...(st.sources[id] || emptySource()),
        word: w,
        filters: f,
        items: [],
        cursor: null,
        hasMore: false,
        loading: true,
        error: '',
        started: true,
        reqId: (st.sources[id]?.reqId ?? 0) + 1, // 使进行中的旧请求过期
      }
    }
    const key = `${w}\n${fk}`
    set({
      q: word,
      cur: w,
      started: true,
      queryIds: ids,
      querySort: f.sort,
      history: [
        { word: w, filters: f },
        ...st.history.filter(h => `${h.word}\n${filtersKey(h.filters)}` !== key),
      ].slice(0, HISTORY_MAX),
      sources,
    })
    for (const id of ids) void get().fetchSource(id, w, null, f)
  },

  loadMore: (ids) => {
    const st = get()
    for (const id of ids ?? st.queryIds) {
      const s = st.sources[id]
      if (s && s.hasMore && s.cursor != null && !s.loading && !s.error) {
        void get().fetchSource(id, st.cur, s.cursor, s.filters ?? undefined)
      }
    }
  },

  retry: (ids) => {
    const st = get()
    for (const id of ids ?? st.queryIds) {
      const s = st.sources[id]
      if (!s?.error || s.loading)
        continue
      void get().fetchSource(id, st.cur, s.cursor, s.filters ?? st.filters ?? undefined)
    }
  },
}))

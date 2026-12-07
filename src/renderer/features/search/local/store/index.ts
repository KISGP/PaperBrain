import { type LibrarySearchItem, type LibrarySearchProgress } from '@shared/search/local/types'
import { create } from 'zustand'

/**
 * @description 本地文库检索输入、查询结果与索引状态。
 */
interface LocalSearchState {
  input: string
  query: string
  items: LibrarySearchItem[]
  loading: boolean
  error: string
  cursor: string | null
  progress: LibrarySearchProgress
  setInput: (input: string) => void
  setProgress: (progress: LibrarySearchProgress) => void
  refreshIndex: () => Promise<void>
  search: (query: string, cursor?: string | null) => Promise<void>
}

/**
 * @description 保留本次会话的本地检索结果，查询以最后发出的请求为准。
 */
export const useLocalSearchStore = create<LocalSearchState>((set, get) => {
  let requestId = 0
  return {
    input: '',
    query: '',
    items: [],
    loading: false,
    error: '',
    cursor: null,
    progress: {
      indexing: false,
      total: 0,
      completed: 0,
      failed: 0,
    },
    setInput: input => set({ input }),
    setProgress: progress => set({ progress }),
    refreshIndex: async () => {
      try {
        set({ progress: await window.api.refreshLibrarySearch() })
      }
      catch (error) {
        const progress = get().progress
        set({
          progress: {
            ...progress,
            indexing: false,
            error: error instanceof Error
              ? error.message
              : String(error),
          },
        })
      }
    },
    search: async (word, cursor = null) => {
      const query = word.trim()
      if (!query)
        return

      const id = ++requestId
      const sameQuery = query === get().query
      set({
        query,
        loading: true,
        error: '',
        ...(sameQuery
          ? {}
          : { items: [], cursor: null }),
      })
      try {
        const result = await window.api.searchLibrary(query, cursor, 20)
        if (id !== requestId)
          return
        set((state) => {
          const seen = new Set(state.items.map(({ paper }) => paper.id))
          return {
            items: cursor === null
              ? result.items
              : state.items.concat(result.items.filter(({ paper }) => !seen.has(paper.id))),
            cursor: result.has_more ? result.next : null,
            progress: result.progress,
            loading: false,
          }
        })
      }
      catch (error) {
        if (id !== requestId)
          return
        set({
          error: error instanceof Error
            ? error.message
            : String(error),
          loading: false,
        })
      }
    },
  }
})

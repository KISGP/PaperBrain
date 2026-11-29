import type { LibrarySearchProgress } from '@shared/search-local/types'
import { useEffect } from 'react'
import { listen } from '@/lib/ipc'
import { useUiStore } from '@/store/store'
import { useLocalSearchStore } from '../store'

/**
 * @description 常驻接收本地索引进度，并在本地检索页刷新正在查看的查询。
 */
export function useLocalSearchIndexEvents(): void {
  useEffect(() => {
    let lastSearchedCount = 0
    return listen<LibrarySearchProgress>('library-search-index-progress', ({ payload }) => {
      const searchStore = useLocalSearchStore.getState()
      searchStore.setProgress(payload)
      if (payload.indexing && payload.completed === 0)
        lastSearchedCount = 0
      const ui = useUiStore.getState()
      if (
        searchStore.query
        && ui.view === 'search'
        && ui.searchTab === 'local'
        && (!payload.indexing || payload.completed - lastSearchedCount >= 50)
      ) {
        lastSearchedCount = payload.completed
        void searchStore.search(searchStore.query)
      }
    })
  }, [])
}

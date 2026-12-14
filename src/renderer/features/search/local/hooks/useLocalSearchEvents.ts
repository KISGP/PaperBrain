import { useLocalSearchStore } from '@renderer/features/search/local/store'
import { listen } from '@renderer/lib/ipc'
import { useUiStore } from '@renderer/store/store'
import { useEffect } from 'react'

/**
 * @description 常驻接收本地索引进度，并在本地检索页刷新正在查看的查询。
 */
export function useLocalSearchIndexEvents(): void {
  useEffect(() => {
    let lastSearchedCount = 0
    return listen('library-search-index-progress', ({ payload }) => {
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

/**
 * @description 检索页挂载期间监听文库变更（题录/附件写路径）：在有查询时重发当前检索。
 */
export function useLocalSearchLibraryEvents(): void {
  useEffect(() => {
    const refresh = (): void => {
      const store = useLocalSearchStore.getState()
      if (store.query)
        void store.search(store.query)
    }
    const stopServer = listen('server-changed', refresh)
    const stopPapers = listen('papers-changed', refresh)
    const stopAttachments = listen('attachments-changed', refresh)
    void useLocalSearchStore.getState().refreshIndex()
    refresh()
    return () => {
      stopServer()
      stopPapers()
      stopAttachments()
    }
  }, [])
}

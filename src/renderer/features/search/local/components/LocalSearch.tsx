import { Button } from '@renderer/components/ui/Button'
import { SearchField } from '@renderer/components/ui/SearchField'
import LocalSearchResults from '@renderer/features/search/local/components/LocalSearchResults'
import { useLocalSearchLibraryEvents } from '@renderer/features/search/local/hooks/useLocalSearchEvents'
import { openMatch, openPaper } from '@renderer/features/search/local/lib/openTarget'
import { useLocalSearchStore } from '@renderer/features/search/local/store'
import { cn } from '@renderer/lib/cn'
import { LocalSearch as skin } from '@renderer/themes/parts/search'
import { Search as SearchIcon } from 'lucide-react'
import { type FormEvent, type ReactNode, useEffect } from 'react'

export default function LocalSearch({ tabs }: { tabs: ReactNode }) {
  const { input, query, items, loading, error, cursor, progress, setInput, refreshIndex, search } = useLocalSearchStore()
  useLocalSearchLibraryEvents()
  useEffect(() => {
    // 输入停顿即搜；与回车重复的同词查询由 query 比对跳过，在途旧请求由 store requestId 作废
    const timer = setTimeout(() => {
      const word = input.trim()
      if (word && word !== useLocalSearchStore.getState().query)
        void search(word)
    }, 300)
    return () => clearTimeout(timer)
  }, [input, search])

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void search(input)
  }
  const started = Boolean(query)
  const searchForm = (
    <form onSubmit={submit} role="search">
      <SearchField
        size="hero"
        value={input}
        onChange={event => setInput(event.target.value)}
        placeholder="搜索题名、标签、期刊、分组或 PDF 正文…"
        aria-label="搜索本地文库"
      >
        <Button
          type="submit"
          size="icon"
          className={cn('flex-none', skin.action)}
          aria-label="搜索"
          title="搜索"
        >
          <SearchIcon />
        </Button>
      </SearchField>
    </form>
  )

  return (
    <div className={cn('absolute inset-0 overflow-auto', skin.panel)}>
      <div className={cn(`relative box-border min-h-full max-w-205 ${skin.container}`, started && skin.pb16)}>
        {started
          ? (
              <>
                <div className={skin.container2}>{tabs}</div>
                {searchForm}
                <LocalSearchResults
                  query={query}
                  items={items}
                  loading={loading}
                  error={error}
                  progress={progress}
                  hasMore={cursor !== null}
                  onLoadMore={() => {
                    const current = useLocalSearchStore.getState()
                    if (!current.loading && current.cursor !== null)
                      void search(current.query, current.cursor)
                  }}
                  onRetry={() => void search(query)}
                  onRetryIndex={() => void refreshIndex()}
                  onOpenPaper={openPaper}
                  onOpenMatch={openMatch}
                />
              </>
            )
          : (
              <div className={cn('absolute inset-x-6 top-1/2 -translate-y-1/2 max-[700px]:static max-[700px]:translate-y-0', skin.container3)}>
                <div className="relative">
                  <div className="absolute inset-x-0 bottom-[calc(100%+0.75rem)] max-[700px]:bottom-[calc(100%+0.5rem)]">
                    {tabs}
                  </div>
                  {searchForm}
                </div>
              </div>
            )}
      </div>
    </div>
  )
}

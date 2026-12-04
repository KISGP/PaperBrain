import type { FormEvent, ReactNode } from 'react'
import { Search as SearchIcon } from 'lucide-react'
import { useEffect } from 'react'
import { Button } from '@/components/ui/Button'
import { cn } from '@/lib/cn'
import { useLocalSearchLibraryEvents } from '../hooks/useLocalSearchEvents'
import { openMatch, openPaper } from '../lib/openTarget'
import { useLocalSearchStore } from '../store'
import LocalSearchResults from './LocalSearchResults'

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
    <form
      className="relative flex h-[3.375rem] items-center gap-2 rounded-full border border-panel-border bg-panel px-2 pl-4 shadow-sm transition focus-within:border-accent-line"
      onSubmit={submit}
      role="search"
    >
      <SearchIcon size={19} className="shrink-0 text-muted" aria-hidden="true" />
      <input
        className="h-full min-w-0 flex-1 bg-transparent font-pb text-lg text-text outline-none placeholder:text-faint"
        value={input}
        onChange={event => setInput(event.target.value)}
        placeholder="搜索题名、标签、期刊、分组或 PDF 正文…"
        aria-label="搜索本地文库"
      />
      <Button
        type="submit"
        variant="ghost"
        size="icon"
        className="size-10 flex-none rounded-full bg-accent p-0 text-white hover:bg-accent/90 hover:text-white active:bg-accent/80"
        aria-label="搜索"
        title="搜索"
      >
        <SearchIcon size={18} />
      </Button>
    </form>
  )

  return (
    <div className="absolute inset-0 overflow-auto bg-panel">
      <div className={cn('relative mx-auto box-border min-h-full max-w-205 px-6', started && 'pb-16 pt-14')}>
        {started
          ? (
              <>
                <div className="mb-3">{tabs}</div>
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
              <div className="absolute left-6 right-6 top-1/2 -translate-y-1/2 max-[700px]:static max-[700px]:mt-[calc(50vh-1.6875rem)] max-[700px]:translate-y-0">
                <div className="relative">
                  <div className="absolute bottom-[calc(100%+0.75rem)] left-0 right-0 max-[700px]:bottom-[calc(100%+0.5rem)]">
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

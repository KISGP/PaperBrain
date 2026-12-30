import { Button } from '@renderer/components/ui/Button'
import SearchSkeleton from '@renderer/features/search/components/SearchSkeleton'
import { highlightRanges } from '@renderer/features/search/local/lib/highlight'
import { LOCAL_SOURCE_LABELS } from '@renderer/features/search/local/lib/labels'
import { cn } from '@renderer/lib/cn'
import { LocalSearchResults as skin } from '@renderer/themes/parts/search'
import { authorsSummary } from '@shared/lib/paperOrder'
import { type LibrarySearchItem, type LibrarySearchMatch, type LibrarySearchProgress } from '@shared/search/local/types'
import { ChevronDown, Loader, RefreshCw, Search as SearchIcon } from 'lucide-react'
import { type ReactNode } from 'react'

/**
 * @description 把摘录中所有命中词的出现位置加上高亮底色。
 * @returns 包含高亮标记的摘录节点。
 */
function HighlightedExcerpt({ excerpt, terms }: { excerpt: string, terms: string[] }) {
  const marks = highlightRanges(excerpt, terms)
  if (!marks.length)
    return <>{excerpt}</>
  const nodes: ReactNode[] = []
  let from = 0
  marks.forEach(([start, end]) => {
    if (start > from)
      nodes.push(excerpt.slice(from, start))
    nodes.push(
      <mark className={skin.mark} key={`${start}-${end}`}>
        {excerpt.slice(start, end)}
      </mark>,
    )
    from = end
  })
  if (from < excerpt.length)
    nodes.push(excerpt.slice(from))
  return <>{nodes}</>
}

export default function LocalSearchResults({
  query,
  items,
  loading,
  error,
  progress,
  hasMore,
  onLoadMore,
  onRetry,
  onRetryIndex,
  onOpenPaper,
  onOpenMatch,
}: {
  query: string
  items: LibrarySearchItem[]
  loading: boolean
  error: string
  progress: LibrarySearchProgress
  hasMore: boolean
  onLoadMore: () => void
  onRetry: () => void
  onRetryIndex: () => void
  onOpenPaper: (paperId: string) => void
  onOpenMatch: (item: LibrarySearchItem, match: LibrarySearchMatch) => void
}) {
  return (
    <>
      {progress.error && !progress.indexing
        ? (
            <div className={cn('flex items-center', skin.divTextDangerText)} role="status">
              <span>
                本地索引更新失败：
                {progress.error}
              </span>
              <Button variant="ghost" type="button" size="xs" onClick={onRetryIndex}>
                <RefreshCw />
                重试索引
              </Button>
            </div>
          )
        : null}
      {error
        ? (
            <div className={cn('flex items-center', skin.secondary)}>
              <span>
                检索失败：
                {error}
              </span>
              <Button variant="ghost" type="button" size="sm" onClick={onRetry}>
                <RefreshCw />
                重试
              </Button>
            </div>
          )
        : progress.indexing
          ? (
              <div className={cn('flex flex-col items-center text-center', skin.pb16)} role="status">
                <span className={skin.spanAnimateSpin} aria-hidden="true" />
                <div className={skin.secondary2}>正在建立本地索引…</div>
                <div className={skin.hint}>进度见左下角 Rail</div>
              </div>
            )
          : loading && !items.length
            ? (
                <SearchSkeleton />
              )
            : items.length
              ? (
                  <>
                    <div className={skin.hint2}>
                      共
                      {' '}
                      {items.length}
                      {hasMore ? '+' : ''}
                      {' '}
                      篇命中
                    </div>
                    <ul className={cn('list-none', skin.ul)}>
                      {items.map((item) => {
                        const fileNames = new Set(item.matches.flatMap(match => (match.fileName
                          ? [match.fileName]
                          : [])))
                        const multiFile = fileNames.size > 1
                        const seenFiles = new Set<string>()
                        const namedRows = new Set<number>()
                        if (multiFile) {
                          item.matches.forEach((match, index) => {
                            // attachment_name 行的摘录就是文件名本身，标签里不再重复一遍。
                            if (match.fileName && match.sourceKind !== 'attachment_name' && !seenFiles.has(match.fileName)) {
                              seenFiles.add(match.fileName)
                              namedRows.add(index)
                            }
                          })
                        }
                        return (
                          <li className={skin.li} key={item.paper.id}>
                            <Button
                              variant="ghost"
                              type="button"
                              className={cn('flex h-auto w-full flex-col items-start text-left whitespace-normal', skin.ButtonFontPb)}
                              onClick={() => onOpenPaper(item.paper.id)}
                            >
                              <span className={cn('flex w-full items-start', skin.label)}>
                                <span className={cn('min-w-0 flex-1', skin.label2)}>
                                  {item.paper.title || '（无题名）'}
                                </span>
                                {item.approximate
                                  ? (
                                      <span className={cn('flex-none', skin.label3)}>
                                        模糊匹配
                                      </span>
                                    )
                                  : null}
                              </span>
                              <span className={skin.secondary3}>
                                {[
                                  authorsSummary(item.paper.authors),
                                  item.paper.venue,
                                  item.paper.year,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </span>
                            </Button>
                            <div className={cn('flex flex-col', skin.pb2)}>
                              {item.matches.map((match, index) => {
                                const showName = namedRows.has(index)
                                return (
                                  <Button
                                    variant="ghost"
                                    type="button"
                                    className={cn('flex h-auto min-w-0 items-center text-left', skin.ButtonFontPb2)}
                                    key={JSON.stringify([
                                      match.sourceKind,
                                      match.sourceId,
                                      match.fileName,
                                      match.page,
                                      match.excerpt,
                                    ])}
                                    onClick={() => onOpenMatch(item, match)}
                                  >
                                    <span className={cn('max-w-[55%] flex-none', skin.hint3)}>
                                      {LOCAL_SOURCE_LABELS[match.sourceKind] ?? '库内文字'}
                                      {match.page
                                        ? ` · 第 ${match.page} 页`
                                        : ''}
                                      {showName
                                        ? ` · ${match.fileName}`
                                        : ''}
                                    </span>
                                    <span className={cn('min-w-0 flex-1', skin.label4)}>
                                      <HighlightedExcerpt excerpt={match.excerpt} terms={match.matchedTerms} />
                                    </span>
                                  </Button>
                                )
                              })}
                            </div>
                          </li>
                        )
                      })}
                    </ul>
                    {hasMore
                      ? (
                          <div className={cn('flex justify-center', skin.pb05)}>
                            <Button
                              variant="ghost"
                              type="button"
                              onClick={onLoadMore}
                              disabled={loading}
                            >
                              {loading
                                ? <Loader className={skin.Loader} />
                                : <ChevronDown />}
                              {loading ? '加载中…' : '加载更多'}
                            </Button>
                          </div>
                        )
                      : null}
                  </>
                )
              : query
                ? (
                    <div className={cn('flex flex-col items-center text-center', skin.pb16)}>
                      <SearchIcon size={30} strokeWidth={1.6} className={skin.SearchIcon} aria-hidden="true" />
                      <div className={skin.secondary4}>
                        没有找到与「
                        {query}
                        」匹配的本地论文
                      </div>
                      <div className={skin.hint4}>试试更完整的关键词，或到网络检索找一找</div>
                    </div>
                  )
                : (
                    <div className={skin.secondary5}>输入关键词检索本地文库。</div>
                  )}
    </>
  )
}

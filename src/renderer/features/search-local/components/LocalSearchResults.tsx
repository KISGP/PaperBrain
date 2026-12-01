import type { LibrarySearchItem, LibrarySearchMatch, LibrarySearchProgress } from '@shared/search-local/types'
import type { ReactNode } from 'react'
import { Search as SearchIcon } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import SearchSkeleton from '@/components/widget/SearchSkeleton'

const LOCAL_SOURCE_LABELS: Record<string, string> = {
  title: '题名',
  authors: '作者',
  abstract: '摘要',
  bibliographic: '书目信息',
  attachment_name: '附件文件名',
  venue: '期刊',
  tag: '标签',
  group: '分组',
  annotation: '批注',
  figure: '图表题注',
  formula: '公式',
  reference: '参考文献',
  outline: '大纲',
  pdf: 'PDF 正文',
  attachment: '附件文字',
}

/**
 * @description 把摘录中所有命中词的出现位置加上高亮底色。
 * @returns 包含高亮标记的摘录节点。
 */
function HighlightedExcerpt({ excerpt, terms }: { excerpt: string, terms: string[] }) {
  const lower = excerpt.toLowerCase()
  const needles = [
    ...new Set(terms.map(term => term.trim().toLowerCase()).filter(Boolean)),
  ]
  if (!needles.length)
    return <>{excerpt}</>
  const ranges: Array<[number, number]> = []
  for (const needle of needles) {
    let at = lower.indexOf(needle)
    while (at !== -1) {
      ranges.push([at, at + needle.length])
      at = lower.indexOf(needle, at + needle.length)
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const marks: Array<[number, number]> = []
  for (const range of ranges) {
    const last = marks[marks.length - 1]
    if (last && range[0] <= last[1])
      last[1] = Math.max(last[1], range[1])
    else marks.push([range[0], range[1]])
  }
  const nodes: ReactNode[] = []
  let from = 0
  marks.forEach(([start, end]) => {
    if (start > from)
      nodes.push(excerpt.slice(from, start))
    nodes.push(
      <mark className="bg-accent/20 px-0.5 text-text" key={`${start}-${end}`}>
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
            <div className="mx-0.5 mb-1 mt-3 flex items-center gap-2 text-sm text-danger-text" role="status">
              <span>
                本地索引更新失败：
                {progress.error}
              </span>
              <Button variant="link" type="button" size="xs" onClick={onRetryIndex}>
                重试索引
              </Button>
            </div>
          )
        : null}
      {error
        ? (
            <div className="mx-0.5 my-1.5 flex items-center gap-2 text-base text-muted">
              <span>
                检索失败：
                {error}
              </span>
              <Button variant="outline" type="button" className="h-[1.75rem] rounded-md px-2 text-sm" onClick={onRetry}>
                重试
              </Button>
            </div>
          )
        : progress.indexing
          ? (
              <div className="flex flex-col items-center pb-16 pt-20 text-center" role="status">
                <span className="size-[18px] animate-spin rounded-full border-2 border-hairline border-t-accent" aria-hidden="true" />
                <div className="mt-3 text-sm text-muted">正在建立本地索引…</div>
                <div className="mt-1 text-xs text-faint">进度见左下角 Rail</div>
              </div>
            )
          : loading && !items.length
            ? (
                <SearchSkeleton />
              )
            : items.length
              ? (
                  <>
                    <div className="mx-0.5 mb-1 mt-3 text-sm text-faint">
                      共
                      {' '}
                      {items.length}
                      {hasMore ? '+' : ''}
                      {' '}
                      篇命中
                    </div>
                    <ul className="m-0 list-none p-0">
                      {items.map((item) => {
                        const authors = Array.isArray(item.paper.authors)
                          ? item.paper.authors
                          : typeof item.paper.authors === 'string'
                            ? item.paper.authors.split(/[;,]/u).map(value => value.trim()).filter(Boolean)
                            : []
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
                          <li className="rounded-md border-t border-hairline first:border-t-0 hover:bg-hover" key={item.paper.id}>
                            <Button
                              variant="ghost"
                              type="button"
                              className="flex h-auto w-full flex-col items-start gap-1 whitespace-normal p-[0.625rem] text-left font-pb"
                              onClick={() => onOpenPaper(item.paper.id)}
                            >
                              <span className="flex w-full items-start gap-2">
                                <span className="min-w-0 flex-1 text-md leading-[1.4] text-text">
                                  {item.paper.title || '（无题名）'}
                                </span>
                                {item.approximate
                                  ? (
                                      <span className="mt-px flex-none rounded bg-hover px-1.5 py-0.5 text-xs text-muted">
                                        模糊匹配
                                      </span>
                                    )
                                  : null}
                              </span>
                              <span className="text-sm leading-[1.4] text-muted">
                                {[authors.slice(0, 3).join(', ') + (authors.length > 3
                                  ? ' 等'
                                  : ''), item.paper.venue, item.paper.year]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </span>
                            </Button>
                            <div className="flex flex-col gap-1 px-2.5 pb-2">
                              {item.matches.map((match, index) => {
                                const showName = namedRows.has(index)
                                return (
                                  <Button
                                    variant="ghost"
                                    type="button"
                                    className="flex h-auto min-w-0 items-center gap-2 px-2 py-1 text-left font-pb text-sm"
                                    key={JSON.stringify([
                                      match.sourceKind,
                                      match.sourceId,
                                      match.fileName,
                                      match.page,
                                      match.excerpt,
                                    ])}
                                    onClick={() => onOpenMatch(item, match)}
                                  >
                                    <span className="max-w-[55%] flex-none truncate text-faint">
                                      {LOCAL_SOURCE_LABELS[match.sourceKind] ?? '库内文字'}
                                      {match.page
                                        ? ` · 第 ${match.page} 页`
                                        : ''}
                                      {showName
                                        ? ` · ${match.fileName}`
                                        : ''}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate">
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
                          <div className="flex justify-center pb-0.5 pt-[0.625rem]">
                            <Button
                              variant="outline"
                              type="button"
                              className="h-[1.875rem] cursor-pointer rounded-md border border-panel-border bg-transparent px-[0.875rem] font-pb text-base text-muted hover:bg-hover active:bg-active disabled:cursor-default disabled:opacity-60"
                              onClick={onLoadMore}
                              disabled={loading}
                            >
                              {loading ? '加载中…' : '加载更多'}
                            </Button>
                          </div>
                        )
                      : null}
                  </>
                )
              : query
                ? (
                    <div className="flex flex-col items-center pb-16 pt-20 text-center">
                      <SearchIcon size={30} strokeWidth={1.6} className="text-faint" aria-hidden="true" />
                      <div className="mt-3 text-md text-muted">
                        没有找到与「
                        {query}
                        」匹配的本地论文
                      </div>
                      <div className="mt-1 text-sm text-faint">试试更完整的关键词，或到网络检索找一找</div>
                    </div>
                  )
                : (
                    <div className="mx-0.5 my-1.5 text-base text-muted">输入关键词检索本地文库。</div>
                  )}
    </>
  )
}

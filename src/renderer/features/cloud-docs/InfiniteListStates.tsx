import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import { InfiniteListStates as skin } from '@renderer/themes/parts/cloudDocs'
import { type UseInfiniteQueryResult } from '@tanstack/react-query'
import { ChevronDown, Loader, RefreshCw } from 'lucide-react'
import { type ReactNode } from 'react'

export default function InfiniteListStates({
  query,
  hasItems,
  loadingText,
  emptyText,
  errorText,
  pageText = '加载更多',
  enabled = true,
  as: Row = 'div',
  children,
}: {
  query: Pick<UseInfiniteQueryResult, 'error' | 'isError' | 'isPending' | 'refetch' | 'hasNextPage' | 'fetchNextPage' | 'isFetching' | 'isFetchingNextPage' | 'isFetchNextPageError'>
  hasItems: boolean
  loadingText: string
  emptyText: string
  errorText?: string | true
  pageText?: string
  enabled?: boolean
  as?: 'div' | 'li'
  children: ReactNode
}) {
  if (!enabled)
    return <>{children}</>
  const { isError, isFetchNextPageError, isFetching, isFetchingNextPage, isPending, hasNextPage } = query
  const message = errorText === true
    ? query.error?.message
    : errorText
  return (
    <>
      {isPending
        ? <Row className={skin.Row}><span role="status">{loadingText}</span></Row>
        : null}
      {isError && !isFetchNextPageError
        ? (
            <Row className={cn('flex flex-wrap items-center', skin.Row2)}>
              {message
                ? <span role="alert" className={skin.spanTextDangerText}>{message}</span>
                : null}
              <Button size="sm" variant="ghost" disabled={isFetching} onClick={() => void query.refetch()}>
                <RefreshCw />
                重试读取
              </Button>
            </Row>
          )
        : null}
      {children}
      {!isPending && !isError && !hasItems && !hasNextPage
        ? <Row className={skin.Row}>{emptyText}</Row>
        : null}
      {hasNextPage || isFetchNextPageError
        ? (
            <Row className={cn('flex flex-wrap items-center', skin.Row2)}>
              {isFetchNextPageError && message
                ? <span role="alert" className={skin.spanTextDangerText}>{message}</span>
                : null}
              <Button size="sm" variant="ghost" disabled={isFetching} onClick={() => void query.fetchNextPage()}>
                {isFetchingNextPage
                  ? <Loader className={skin.Loader} />
                  : <ChevronDown />}
                {isFetchingNextPage
                  ? '正在加载…'
                  : isFetchNextPageError ? '重试加载更多' : pageText}
              </Button>
            </Row>
          )
        : null}
    </>
  )
}

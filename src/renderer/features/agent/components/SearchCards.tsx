import type { ChatCardItem, ChatCardState } from '../store/chat'
import { authorsSummary } from '@shared/lib/paperOrder'
// MCP 搜索结果的结构化渲染：题录卡片列表 + 逐篇入库操作（判重/已在库/列表定位）。
import { BookPlus, Check, Loader, LocateFixed } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { cn } from '@/lib/cn'

/**
 * @description 从工具输出文本解析搜索结果 JSON；形状不符返回 null（按普通工具输出兜底渲染）。
 */
export function parseSearchCards(text: string): { results: ChatCardItem[], source: string } | null {
  try {
    const v = JSON.parse(text) as { results?: unknown, source?: unknown }
    if (!Array.isArray(v.results))
      return null
    const results = v.results.filter(
      (r): r is ChatCardItem =>
        !!r && typeof r === 'object' && typeof (r as ChatCardItem).title === 'string',
    )
    return {
      results,
      source: typeof v.source === 'string'
        ? v.source
        : '',
    }
  }
  catch {
    return null
  }
}

/**
 * @description 单张题录卡片：标题/作者/年份/出处/标识符/摘要 + 入库操作。
 */
function SearchCard({
  card,
  state,
  onAdd,
  onLocate,
}: {
  card: ChatCardItem
  state: ChatCardState | undefined
  onAdd: () => void
  onLocate: (paperId: string) => void
}) {
  const st = state?.state
  const ids = [
    card.doi
      ? `DOI ${card.doi}`
      : '',
    card.pmid
      ? `PMID ${card.pmid}`
      : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="rounded-xl border border-panel-border bg-panel-soft p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-base font-medium leading-snug text-text">{card.title}</div>
          <div className="mt-0.5 truncate text-xs text-faint">
            {[
              authorsSummary(card.authors),
              card.year ?? '',
              card.venue ?? '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
          {ids && <div className="mt-0.5 truncate text-xs text-faint">{ids}</div>}
        </div>
        <div className="flex flex-none items-center gap-1">
          {st === 'exists' && state?.paperId
            ? (
                <Button
                  variant="outline"
                  type="button"
                  onClick={() => onLocate(state.paperId!)}
                  className="flex cursor-pointer items-center gap-1 rounded-md border border-panel-border px-2 py-1 text-xs text-muted transition-colors hover:bg-hover hover:text-text"
                >
                  <LocateFixed size={12} />
                  在列表中定位
                </Button>
              )
            : (
                <Button
                  variant="ghost"
                  type="button"
                  onClick={onAdd}
                  disabled={st === 'adding' || st === 'added'}
                  className={cn(
                    'flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors disabled:cursor-default',
                    st === 'added'
                      ? 'border-hairline text-green'
                      : 'border-accent/50 text-accent hover:bg-accent/10 disabled:opacity-60',
                  )}
                >
                  {st === 'adding'
                    ? <Loader size={12} className="animate-spin" />
                    : st === 'added'
                      ? <Check size={12} />
                      : <BookPlus size={12} />}
                  {st === 'adding'
                    ? '入库中'
                    : st === 'added'
                      ? '已入库'
                      : '加入论文库'}
                </Button>
              )}
        </div>
      </div>
      {card.abstract && (
        <p className="mt-1.5 line-clamp-3 text-xs leading-relaxed text-muted" title={card.abstract}>
          {card.abstract}
        </p>
      )}
    </div>
  )
}

/**
 * @description 搜索结果卡片列表（search_papers 工具消息的结构化渲染体）。
 */
export function SearchCards({
  cards,
  msgId,
  cardStates,
  onAdd,
  onLocate,
}: {
  cards: ChatCardItem[]
  msgId: number
  cardStates: Record<string, ChatCardState>
  onAdd: (card: ChatCardItem, key: string) => void
  onLocate: (paperId: string) => void
}) {
  return (
    <div className="flex flex-col gap-1.5 self-stretch">
      {cards.map((card, i) => {
        const key = `${msgId}:${i}`
        return <SearchCard key={key} card={card} state={cardStates[key]} onAdd={() => onAdd(card, key)} onLocate={onLocate} />
      })}
    </div>
  )
}

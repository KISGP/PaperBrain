/**
 * @description MCP 搜索结果的结构化渲染：题录卡片列表 + 逐篇入库操作（判重/已在库/列表定位）。
 */

import { Button } from '@renderer/components/ui/Button'
import { type ChatCardItem, type ChatCardState } from '@renderer/features/agent/store/chat'
import { cn } from '@renderer/lib/cn'
import { SearchCards as skin } from '@renderer/themes/parts/agent'
import { authorsSummary } from '@shared/lib/paperOrder'
import { BookPlus, Check, Loader, LocateFixed } from 'lucide-react'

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
    <div className={skin.container}>
      <div className={cn('flex items-start justify-between', skin.container2)}>
        <div className="min-w-0">
          <div className={skin.label}>{card.title}</div>
          <div className={skin.hint}>
            {[
              authorsSummary(card.authors),
              card.year ?? '',
              card.venue ?? '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
          {ids && <div className={skin.hint}>{ids}</div>}
        </div>
        <div className={cn('flex flex-none items-center', skin.container3)}>
          {st === 'exists' && state?.paperId
            ? (
                <Button
                  variant="ghost"
                  type="button"
                  size="xs"
                  onClick={() => onLocate(state.paperId!)}
                >
                  <LocateFixed />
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
                    'flex cursor-pointer items-center disabled:cursor-default',
                    skin.action,
                    st === 'added'
                      ? skin.divider
                      : skin.ButtonBorderAccent,
                  )}
                >
                  {st === 'adding'
                    ? <Loader size={12} className={skin.Loader} />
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
        <p className={skin.secondary} title={card.abstract}>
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
    <div className={cn('flex flex-col self-stretch', skin.container4)}>
      {cards.map((card, i) => {
        const key = `${msgId}:${i}`
        return <SearchCard key={key} card={card} state={cardStates[key]} onAdd={() => onAdd(card, key)} onLocate={onLocate} />
      })}
    </div>
  )
}

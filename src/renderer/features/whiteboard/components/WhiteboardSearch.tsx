import ScrollPane from '@renderer/components/ui/ScrollPane'
import { SEARCH_RESULT_LIMIT, WHITEBOARD_MENU_ITEM_CLASS, WHITEBOARD_TOOL_CLASS } from '@renderer/features/whiteboard/lib/constants'
import { type WhiteboardNode } from '@renderer/features/whiteboard/types'
import { cn } from '@renderer/lib/cn'
import { WhiteboardSearch as skin } from '@renderer/themes/parts/whiteboard'
import Surface from '@renderer/themes/Surface'
import { FilePlus2, FolderPlus, Search, X } from 'lucide-react'
import { type Ref, useMemo, useState } from 'react'

export function WhiteboardSearch({ nodes, inputRef, onPick, onClose }: {
  nodes: WhiteboardNode[]
  inputRef: Ref<HTMLInputElement>
  onPick: (id: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const keyword = query.trim().toLowerCase()
  const { matches, total } = useMemo(() => {
    const matches: Array<{ id: string, group: boolean, excerpt: string }> = []
    let total = 0
    if (!keyword)
      return { matches, total }

    for (const node of nodes) {
      const group = node.type === 'group'
      const text = group ? node.data.label : node.data.text
      const matchAt = text.toLowerCase().indexOf(keyword)
      if (matchAt < 0)
        continue
      total += 1
      if (matches.length >= SEARCH_RESULT_LIMIT)
        continue

      const start = Math.max(0, matchAt - 32)
      const end = Math.min(text.length, matchAt + keyword.length + 64)
      const excerpt = text.slice(start, end).replace(/\s+/g, ' ').trim()
      matches.push({ id: node.id, group, excerpt: `${start > 0
        ? '…'
        : ''}${excerpt}${end < text.length
        ? '…'
        : ''}` })
    }
    return { matches, total }
  }, [keyword, nodes])

  return (
    <div
      role="search"
      aria-label="白板搜索"
      className={cn('canvas-tools absolute top-14 right-3 z-20 w-80 max-w-[calc(100%-1.5rem)]', skin.container)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing)
          return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <Surface variant="toolPanel" />
      <div className={cn('flex items-center', skin.container2)}>
        <Search size={16} className={cn('shrink-0', skin.Search)} aria-hidden />
        <input
          ref={inputRef}
          autoFocus
          type="search"
          aria-label="搜索卡片和分组"
          placeholder="搜索卡片和分组"
          value={query}
          onChange={event => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && matches[0]) {
              event.preventDefault()
              onPick(matches[0].id)
            }
          }}
          className={cn('h-8 min-w-0 grow', skin.input)}
        />
        <button type="button" className={WHITEBOARD_TOOL_CLASS} aria-label="关闭搜索" title="关闭搜索（Esc）" onClick={onClose}><X size={16} /></button>
      </div>
      {keyword && (
        <>
          <div role="status" className={skin.divBorderT}>
            {total === 0
              ? '没有匹配的卡片或分组'
              : total > matches.length
                ? `共 ${total} 项，显示前 ${matches.length} 项`
                : `${total} 项匹配`}
          </div>
          <ScrollPane className="max-h-64 **:data-radix-scroll-area-viewport:max-h-64">
            <ul>
              {matches.map(match => (
                <li key={match.id}>
                  <button type="button" className={WHITEBOARD_MENU_ITEM_CLASS} title={match.excerpt} onClick={() => onPick(match.id)}>
                    {match.group
                      ? <FolderPlus size={15} className={cn('shrink-0', skin.FolderPlus)} aria-label="分组" />
                      : <FilePlus2 size={15} className={cn('shrink-0', skin.FilePlus2)} aria-label="卡片" />}
                    <span className={skin.label}>{match.excerpt}</span>
                  </button>
                </li>
              ))}
            </ul>
          </ScrollPane>
        </>
      )}
    </div>
  )
}

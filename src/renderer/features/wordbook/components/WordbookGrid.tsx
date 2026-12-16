import { Button } from '@renderer/components/ui/Button'
import { VirtualRows } from '@renderer/components/widget/VirtualRows'
import { onUsedRootFontSizeChange, usedRootFontSize } from '@renderer/lib/rootFontSize'
import { useSettledWidth } from '@renderer/lib/useSettledWidth'
import { type WordbookEntry } from '@shared/types'
import { Trash2 } from 'lucide-react'
import { memo, useMemo, useRef, useSyncExternalStore } from 'react'

// 与卡片的 rem 尺寸一致，字号改变时同步重算列数和虚拟行高。
const MIN_WIDTH = 15
const GAP = 0.625
const HEIGHT = 8

interface WordbookGridProps {
  entries: WordbookEntry[]
  onOpen: (id: string, trigger: HTMLButtonElement) => void
  onDelete: (id: string) => Promise<void>
}

/** 按整行虚拟化，避免分组边界截断同一行的卡片。 */
function WordbookGrid({ entries, onOpen, onDelete }: WordbookGridProps) {
  const ref = useRef<HTMLUListElement>(null)
  const width = useSettledWidth(ref)
  const rem = useSyncExternalStore(onUsedRootFontSizeChange, usedRootFontSize)
  const columns = Math.max(1, Math.floor((width / rem + GAP) / (MIN_WIDTH + GAP)))
  const rows = useMemo(() => {
    const result: WordbookEntry[][] = []
    for (let start = 0; start < entries.length; start += columns)
      result.push(entries.slice(start, start + columns))
    return result
  }, [entries, columns])
  const rowHeight = (HEIGHT + GAP) * rem

  return (
    <ul ref={ref} className="flex flex-col contain-[inline-size]">
      <VirtualRows key={`${columns}-${rowHeight}`} items={rows} rowHeight={rowHeight} keep={() => false}>
        {row => (
          <li
            key={row[0].id}
            className="grid"
            style={{
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              columnGap: `${GAP}rem`,
              paddingBlock: `${GAP / 2}rem`,
            }}
          >
            {row.map(entry => (
              <div key={entry.id} className="group relative min-w-0" style={{ height: `${HEIGHT}rem` }}>
                <Button
                  type="button"
                  variant="ghost"
                  aria-haspopup="dialog"
                  onClick={event => onOpen(entry.id, event.currentTarget)}
                  className="flex size-full flex-col items-stretch gap-1.5 overflow-hidden rounded-md border border-hairline bg-panel-soft px-3 py-2.5 text-left whitespace-normal hover:border-chipborder"
                >
                  <span className="line-clamp-2 pr-5 text-md leading-5 font-semibold wrap-anywhere text-text">
                    {entry.text}
                  </span>
                  <span className="line-clamp-3 text-sm leading-4.5 wrap-anywhere text-muted">
                    {entry.meaning || <span className="text-faint">（无释义）</span>}
                  </span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="absolute top-1.5 right-1.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
                  aria-label={`删除 ${entry.text}`}
                  title="删除"
                  onClick={() => void onDelete(entry.id)}
                >
                  <Trash2 />
                </Button>
              </div>
            ))}
          </li>
        )}
      </VirtualRows>
    </ul>
  )
}

export default memo(WordbookGrid)

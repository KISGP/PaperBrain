import { Button } from '@renderer/components/ui/Button'
import VirtualGrid from '@renderer/components/widget/VirtualGrid'
import { cn } from '@renderer/lib/cn'
import { gridLayout } from '@renderer/lib/gridLayout'
import { WordbookGrid as skin } from '@renderer/themes/parts/wordbook'
import { type WordbookEntry } from '@shared/types'
import { Trash2 } from 'lucide-react'
import { memo } from 'react'

const HEIGHT = 8
const GAP = 0.625

function measureWords(width: number, rem: number) {
  return gridLayout(width, {
    minWidth: 15 * rem,
    gap: GAP * rem,
    insetX: 0.625 * rem,
    insetY: 0.375 * rem,
    height: () => (HEIGHT + GAP) * rem,
  })
}

interface WordbookGridProps {
  viewport: HTMLDivElement
  entries: WordbookEntry[]
  previewId: string | null
  onOpen: (id: string, trigger: HTMLButtonElement) => void
  onDelete: (id: string) => Promise<void>
}

function WordbookGrid({ viewport, entries, previewId, onOpen, onDelete }: WordbookGridProps) {
  const previewIndex = previewId === null
    ? -1
    : entries.findIndex(entry => entry.id === previewId)
  return (
    <VirtualGrid
      viewport={viewport}
      count={entries.length}
      measure={measureWords}
      preferredIndex={previewIndex < 0
        ? undefined
        : previewIndex}
      itemKey={index => entries[index].id}
    >
      {(index) => {
        const entry = entries[index]
        return (
          <div className="group relative min-w-0" style={{ height: `${HEIGHT}rem`, marginTop: `${GAP / 2}rem` }}>
            <Button
              type="button"
              variant="ghost"
              aria-haspopup="dialog"
              onClick={event => onOpen(entry.id, event.currentTarget)}
              className={cn('flex size-full flex-col items-stretch overflow-hidden text-left whitespace-normal', skin.action)}
            >
              <span className={cn('wrap-anywhere', skin.heading)}>
                {entry.text}
              </span>
              <span className={cn('wrap-anywhere', skin.secondary)}>
                {entry.meaning || <span className={skin.hint}>（无释义）</span>}
              </span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className={cn('absolute top-1.5 right-1.5', skin.action2)}
              aria-label={`删除 ${entry.text}`}
              onClick={() => void onDelete(entry.id)}
            >
              <Trash2 />
            </Button>
          </div>
        )
      }}
    </VirtualGrid>
  )
}

export default memo(WordbookGrid)

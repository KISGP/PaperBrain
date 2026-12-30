import { Button } from '@renderer/components/ui/Button'
import VirtualGrid from '@renderer/components/widget/VirtualGrid'
import { gridLayout } from '@renderer/lib/gridLayout'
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

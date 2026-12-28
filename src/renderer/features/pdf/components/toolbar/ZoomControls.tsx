import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import { type PdfViewportEngine } from '@renderer/features/pdf/lib/viewportEngine'
import { ChevronLeft, ChevronRight, Minus, MoveHorizontal, MoveVertical, Plus } from 'lucide-react'
import { useStore } from 'zustand'
import { type PdfToolbarProps, TB } from './toolbar'

export function ZoomControls({ pageCount, page, goPage, engine, setScale, onFitWidth, onFitHeight, fitDisabled }: Pick<PdfToolbarProps, 'pageCount' | 'page' | 'goPage' | 'engine' | 'setScale' | 'onFitWidth' | 'onFitHeight' | 'fitDisabled'>) {
  return (
    <>
      <div
        className="flex flex-none items-center gap-1 whitespace-nowrap"
        role="group"
        aria-label="分页"
      >
        <Button
          variant="ghost"
          className={TB}
          aria-label="上一页"
          onClick={() => goPage(page - 1)}
          disabled={!pageCount}
        >
          <ChevronLeft />
        </Button>
        <Input
          className="h-7 w-10 flex-none px-0 text-center text-sm"
          aria-label="当前页码"
          value={page}
          onChange={e => goPage(parseInt(e.target.value || '1', 10))}
        />
        <span className="flex-none text-sm whitespace-nowrap text-faint">
          /
          {' '}
          {pageCount || 0}
        </span>
        <Button
          variant="ghost"
          className={TB}
          aria-label="下一页"
          onClick={() => goPage(page + 1)}
          disabled={!pageCount}
        >
          <ChevronRight />
        </Button>
      </div>
      <div className="mx-2 h-5 w-px bg-hairline" />
      <div className="flex flex-none items-center gap-1">
        <Button
          variant="ghost"
          className={TB}
          aria-label="缩小"
          onClick={() => setScale(s => Math.max(0.4, +(s - 0.2).toFixed(2)))}
        >
          <Minus />
        </Button>
        <span className="w-10 flex-none text-center text-sm text-muted tabular-nums">
          <ScalePercent engine={engine} />
          %
        </span>
        <Button
          variant="ghost"
          className={TB}
          aria-label="放大"
          onClick={() => setScale(s => Math.min(4, +(s + 0.2).toFixed(2)))}
        >
          <Plus />
        </Button>
        <Button
          variant="ghost"
          className={TB}
          aria-label="适应宽度"
          title="适应宽度"
          disabled={fitDisabled}
          onClick={onFitWidth}
        >
          <MoveHorizontal />
        </Button>
        <Button
          variant="ghost"
          className={TB}
          aria-label="适应高度"
          title="适应高度"
          disabled={fitDisabled}
          onClick={onFitHeight}
        >
          <MoveVertical />
        </Button>
      </div>
    </>
  )
}
function ScalePercent({ engine }: { engine: PdfViewportEngine }) {
  const preview = useStore(engine.previewScale)
  const settled = useStore(engine.store, s => s.scale)
  return Math.round((preview ?? settled) * 100)
}

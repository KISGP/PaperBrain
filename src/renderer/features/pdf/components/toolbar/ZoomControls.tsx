import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import { type PdfViewportEngine } from '@renderer/features/pdf/lib/viewportEngine'
import { cn } from '@renderer/lib/cn'
import { ZoomControls as skin } from '@renderer/themes/parts/pdf'
import { ChevronLeft, ChevronRight, Minus, MoveHorizontal, MoveVertical, Plus } from 'lucide-react'
import { useStore } from 'zustand'
import { type PdfToolbarProps, TB } from './toolbar'

export function ZoomControls({ pageCount, page, goPage, engine, setScale, onFitWidth, onFitHeight, fitDisabled }: Pick<PdfToolbarProps, 'pageCount' | 'page' | 'goPage' | 'engine' | 'setScale' | 'onFitWidth' | 'onFitHeight' | 'fitDisabled'>) {
  return (
    <>
      <div
        className="button-group-row whitespace-nowrap"
        role="group"
        aria-label="分页"
      >
        <Button
          variant="ghost"
          className={TB}
          aria-label="上一页"
          title="上一页"
          onClick={() => goPage(page - 1)}
          disabled={!pageCount}
        >
          <ChevronLeft />
        </Button>
        <Input
          className={cn('h-7 w-10 flex-none text-center', skin.Input)}
          aria-label="当前页码"
          value={page}
          onChange={e => goPage(parseInt(e.target.value || '1', 10))}
        />
        <span className={cn('flex-none whitespace-nowrap', skin.hint)}>
          /
          {' '}
          {pageCount || 0}
        </span>
        <Button
          variant="ghost"
          className={TB}
          aria-label="下一页"
          title="下一页"
          onClick={() => goPage(page + 1)}
          disabled={!pageCount}
        >
          <ChevronRight />
        </Button>
      </div>
      <div className={cn('h-5 w-px', skin.divBgHairline)} />
      <div className="button-group-row">
        <Button
          variant="ghost"
          className={TB}
          aria-label="缩小"
          title="缩小"
          onClick={() => setScale(s => Math.max(0.4, +(s - 0.2).toFixed(2)))}
        >
          <Minus />
        </Button>
        <span className={cn('w-10 flex-none text-center', skin.secondary)}>
          <ScalePercent engine={engine} />
          %
        </span>
        <Button
          variant="ghost"
          className={TB}
          aria-label="放大"
          title="放大"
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

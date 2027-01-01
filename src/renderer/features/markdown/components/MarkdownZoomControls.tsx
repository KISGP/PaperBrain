import { Button } from '@renderer/components/ui/Button'
import ButtonGroup from '@renderer/components/ui/ButtonGroup'
import { MARKDOWN_ZOOM_MAX, MARKDOWN_ZOOM_MIN } from '@renderer/features/markdown/tiptap/zoom'
import { cn } from '@renderer/lib/cn'
import { MarkdownZoomControls as skin } from '@renderer/themes/parts/markdown'
import { Minus, Plus } from 'lucide-react'

/**
 * @description Markdown 缩放控件属性。
 */
interface Props {
  /** 当前倍率。 */
  scale: number
  /** 按方向调整倍率。 */
  onStep: (direction: 1 | -1) => void
}

/**
 * @description 显示倍率并提供缩小和放大按钮。
 * @param props 当前倍率与调整回调。
 */
export function MarkdownZoomControls({ scale, onStep }: Props) {
  return (
    <ButtonGroup aria-label="Markdown 缩放" backdrop className={cn('flex-none', skin.container)}>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        title="缩小"
        aria-label="缩小 Markdown"
        disabled={scale <= MARKDOWN_ZOOM_MIN}
        onClick={() => onStep(-1)}
      >
        <Minus aria-hidden="true" />
      </Button>
      <output className={cn('min-w-12 text-center', skin.output)} aria-label={`当前缩放 ${Math.round(scale * 100)}%`}>
        {`${Math.round(scale * 100)}%`}
      </output>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        title="放大"
        aria-label="放大 Markdown"
        disabled={scale >= MARKDOWN_ZOOM_MAX}
        onClick={() => onStep(1)}
      >
        <Plus aria-hidden="true" />
      </Button>
    </ButtonGroup>
  )
}

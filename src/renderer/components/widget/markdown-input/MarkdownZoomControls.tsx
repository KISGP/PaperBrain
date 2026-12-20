import { Button } from '@renderer/components/ui/Button'
import { MARKDOWN_ZOOM_MAX, MARKDOWN_ZOOM_MIN } from '@renderer/components/widget/markdown-input/zoom'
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
    <div role="group" aria-label="Markdown 缩放" className="ml-auto flex items-center gap-1 px-2">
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
      <output className="min-w-12 text-center text-xs font-medium text-muted tabular-nums" aria-label={`当前缩放 ${Math.round(scale * 100)}%`}>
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
    </div>
  )
}

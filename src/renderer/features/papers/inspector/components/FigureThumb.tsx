/**
 * @description 图表缩略格：缩略图走 pbimg://；无缩略图/加载失败则只留空白格，但格子仍可点击开原图预览。
 */

import { Button } from '@renderer/components/ui/Button'
import { figureCaption } from '@renderer/features/papers/inspector/lib/figureUtils'
import { type FigureItem } from '@shared/types'
import { useState } from 'react'

export default function FigureThumb({
  figure,
  src,
  onOpen,
}: {
  figure: FigureItem
  src?: string
  onOpen: () => void
}) {
  const caption = figureCaption(figure)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const showImg = !!src && failedSrc !== src
  return (
    <Button
      variant="ghost"
      type="button"
      className="block h-auto overflow-hidden rounded border border-panel-border bg-panel p-0 text-left hover:border-accent-line"
      onClick={onOpen}
      title={caption}
    >
      {showImg
        ? (
            <img
              src={src}
              alt={caption}
              className="block h-auto w-full"
              draggable={false}
              onError={() => {
                if (src)
                  setFailedSrc(src)
              }}
            />
          )
        : (
            <div className="h-20 w-full bg-win" />
          )}
      <div className="truncate border-t border-hairline px-1.5 py-1 text-2xs leading-snug text-muted">
        {caption}
      </div>
    </Button>
  )
}

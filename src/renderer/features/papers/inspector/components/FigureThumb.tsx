/**
 * @description 图表缩略格：缩略图走 pbimg://；无缩略图/加载失败则只留空白格，但格子仍可点击开原图预览。
 */

import { Button } from '@renderer/components/ui/Button'
import { figureCaption } from '@renderer/features/papers/inspector/lib/figureUtils'
import { cn } from '@renderer/lib/cn'
import { FigureThumb as skin } from '@renderer/themes/parts/papers'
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
      className={cn('block h-auto overflow-hidden text-left', skin.ButtonBorderPanelBorder)}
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
            <div className={cn('h-20 w-full', skin.divBgWin)} />
          )}
      <div className={skin.divBorderT}>
        {caption}
      </div>
    </Button>
  )
}

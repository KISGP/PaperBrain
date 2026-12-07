import type { PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'
import type { KeyboardEvent } from 'react'
import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import { pdfBitmapStyle, pdfSurfaceColor, usePdfTheme } from '@renderer/lib/pdfTheme'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from 'react-window'

const CSS_W = 116
const BUTTON_PADDING = 2
const BUTTON_GAP = 2
const LABEL_HEIGHT = 14
const ROW_GAP = 4
const ROW_EXTRA = 2 * BUTTON_PADDING + BUTTON_GAP + LABEL_HEIGHT + ROW_GAP
const LIST_PADDING = 12
const OVERSCAN = 3

/**
 * @description 查找包含滚动偏移的行，末尾空白归到最后一行。
 */
function rowAt(offsets: number[], top: number): number {
  let low = 0
  let high = offsets.length - 2
  while (low < high) {
    const mid = Math.floor((low + high + 1) / 2)
    if (offsets[mid] <= top)
      low = mid
    else
      high = mid - 1
  }
  return low
}

/**
 * @description 仅滚动缩略图容器，超高行已覆盖视口时保留页内位置。
 */
function revealRow(element: HTMLDivElement, offsets: number[], index: number): void {
  const start = offsets[index]
  const end = offsets[index + 1]
  const { scrollTop: top, clientHeight: height } = element
  if (start <= top && end >= top + height)
    return
  if (start < top || (end > top + height && end - start > height))
    element.scrollTop = start
  else if (end > top + height)
    element.scrollTop = end - height
}

/**
 * @description 将借用的位图复制到该行自己的画布。
 */
function drawThumbnail(canvas: HTMLCanvasElement, bitmap: ImageBitmap): boolean {
  const context = canvas.getContext('2d')
  if (!context)
    return false
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  context.drawImage(bitmap, 0, 0)
  return true
}

const Thumb = memo(({
  client,
  page,
  height,
  canRender,
  viewport,
  start,
  end,
}: {
  client: PdfDocClient
  page: number
  height: number
  canRender: boolean
  viewport: HTMLDivElement | null
  start: number
  end: number
}) => {
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const pdfTheme = usePdfTheme()

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || status !== 'loading')
      return
    const cached = client.getCachedThumbnail(page)
    if (cached) {
      setStatus(drawThumbnail(canvas, cached)
        ? 'ready'
        : 'failed')
      return
    }
    // 程序化跳页后，虚拟列表的可视范围会在滚动事件中补齐。
    if (!canRender || !viewport || !viewport.clientHeight
      || end <= viewport.scrollTop || start >= viewport.scrollTop + viewport.clientHeight) {
      return
    }

    let alive = true
    client.renderThumbnail(page)
      .then((result) => {
        if (!result)
          return
        const { bitmap } = result
        let cachedResult = false
        try {
          if (!alive)
            return
          if (drawThumbnail(canvas, bitmap)) {
            client.cacheThumbnail(page, bitmap)
            cachedResult = true
            setStatus('ready')
          }
          else {
            setStatus('failed')
          }
        }
        finally {
          if (!cachedResult)
            bitmap.close()
        }
      })
      .catch((error) => {
        if (alive) {
          console.warn('渲染 PDF 缩略图失败', error)
          setStatus('failed')
        }
      })
    return () => {
      alive = false
      client.cancel(`thumb:${page}`)
    }
  }, [
    canRender,
    client,
    end,
    page,
    start,
    status,
    viewport,
  ])

  return (
    <div
      className="relative max-w-full flex-none"
      style={{
        width: CSS_W,
        height,
        background: pdfSurfaceColor(pdfTheme),
      }}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className={cn('size-full border border-panel-border', status !== 'ready' && 'invisible')}
        style={pdfBitmapStyle(pdfTheme)}
      />
      {status === 'failed' && (
        <div className="absolute inset-0 flex items-center justify-center border border-panel-border bg-chipbg text-2xs text-faint">
          无法预览
        </div>
      )}
      {status === 'loading' && (
        <div className={cn('absolute inset-0 border border-panel-border bg-chipbg', canRender && 'animate-[skel-pulse_1.6s_ease-in-out_infinite]')} />
      )}
    </div>
  )
})

function Thumbnails({
  active,
  client,
  pageSizes,
  page,
  onJump,
}: {
  active: boolean
  client: PdfDocClient
  pageSizes: { w: number, h: number }[]
  page: number
  onJump: (n: number) => void
}) {
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  const scrollTopRef = useRef(0)
  const pendingFocusRef = useRef<number | null>(null)
  const focusedButtonRef = useRef<HTMLButtonElement | null>(null)
  const { heights, offsets } = useMemo(() => {
    const offsets = [0]
    const heights = pageSizes.map(({ w, h }, index) => {
      const ratio = h / w
      const imageHeight = Math.max(1, Math.round(CSS_W * (Number.isFinite(ratio) && ratio > 0
        ? ratio
        : 1))) + 2
      const edgePadding = (index === 0
        ? LIST_PADDING
        : 0) + (index === pageSizes.length - 1
        ? LIST_PADDING
        : 0)
      offsets.push(offsets[index] + imageHeight + ROW_EXTRA + edgePadding)
      return imageHeight
    })
    return { heights, offsets }
  }, [pageSizes])
  const itemSize = useCallback((index: number) => offsets[index + 1] - offsets[index], [offsets])
  const pageIndex = Math.max(0, Math.min(page - 1, heights.length - 1))
  const { items, visibleRange } = useVirtualizer({
    count: heights.length,
    element,
    itemSize,
    overscanCount: OVERSCAN,
    defaultScrollOffset: offsets[pageIndex],
  })
  const previousRef = useRef<{
    active: boolean
    element: HTMLDivElement
    offsets: number[]
    pageIndex: number
  } | null>(null)

  useLayoutEffect(() => {
    if (!element || heights.length === 0)
      return
    const last = previousRef.current
    previousRef.current = { active, element, offsets, pageIndex }
    if (!active)
      return
    if (!last?.active || last.element !== element || last.pageIndex !== pageIndex) {
      pendingFocusRef.current = null
      revealRow(element, offsets, pageIndex)
    }
    else if (last.offsets !== offsets) {
      const anchor = rowAt(last.offsets, scrollTopRef.current)
      const progress = (scrollTopRef.current - last.offsets[anchor])
        / (last.offsets[anchor + 1] - last.offsets[anchor])
      const index = Math.min(anchor, heights.length - 1)
      element.scrollTop = offsets[index] + Math.max(0, Math.min(progress, 1)) * itemSize(index)
    }
    scrollTopRef.current = element.scrollTop
  }, [
    active,
    element,
    heights.length,
    itemSize,
    offsets,
    pageIndex,
  ])

  useLayoutEffect(() => {
    if (!element || !active) {
      pendingFocusRef.current = null
      focusedButtonRef.current = null
      return
    }
    if (pendingFocusRef.current !== null) {
      const button = element.querySelector<HTMLButtonElement>(`[data-thumb-index="${pendingFocusRef.current}"]`)
      if (button) {
        pendingFocusRef.current = null
        button.focus({ preventScroll: true })
      }
    }
    if (focusedButtonRef.current && !focusedButtonRef.current.isConnected) {
      focusedButtonRef.current = null
      if (element.ownerDocument.activeElement === element.ownerDocument.body)
        element.focus({ preventScroll: true })
    }
  }, [active, element, items])

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!heights.length || event.altKey || event.ctrlKey || event.metaKey)
      return
    const container = event.currentTarget
    const { startIndex, stopIndex } = visibleRange
    const current = pageIndex >= startIndex && pageIndex <= stopIndex
      ? pageIndex
      : startIndex
    const rowIndex = event.target instanceof HTMLButtonElement
      ? event.target.dataset.thumbIndex
      : undefined
    const from = pendingFocusRef.current ?? (rowIndex === undefined
      ? current
      : Number(rowIndex))
    let next: number
    switch (event.key) {
      case 'ArrowUp':
        next = from - 1
        break
      case 'ArrowDown':
        next = from + 1
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = heights.length - 1
        break
      case 'Enter':
      case ' ':
        if (rowIndex === undefined) {
          event.preventDefault()
          event.stopPropagation()
          onJump(from + 1)
        }
        return
      default:
        return
    }
    event.preventDefault()
    event.stopPropagation()
    next = Math.max(0, Math.min(heights.length - 1, next))
    revealRow(container, offsets, next)
    scrollTopRef.current = container.scrollTop
    const button = container.querySelector<HTMLButtonElement>(`[data-thumb-index="${next}"]`)
    pendingFocusRef.current = button ? null : next
    button?.focus({ preventScroll: true })
  }

  return (
    <div
      ref={setElement}
      data-thumbs-root
      className="size-full overflow-x-hidden overflow-y-auto bg-panel [overflow-anchor:none] focus-visible:inset-ring-1 focus-visible:inset-ring-accent"
      role="region"
      aria-label="页面缩略图"
      aria-keyshortcuts="ArrowUp ArrowDown Home End"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onScroll={(event) => {
        scrollTopRef.current = event.currentTarget.scrollTop
      }}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
          pendingFocusRef.current = null
          focusedButtonRef.current = null
        }
      }}
    >
      <div role="list" className="relative mx-auto w-35 max-w-full" style={{ height: offsets[heights.length] }}>
        {items.map(({ index, size, offset }) => {
          const n = index + 1
          const current = n === page
          const visible = index >= visibleRange.startIndex && index <= visibleRange.stopIndex
          return (
            <div
              key={n}
              role="listitem"
              aria-posinset={n}
              aria-setsize={heights.length}
              className="absolute inset-x-0 top-0"
              style={{
                height: size,
                transform: `translateY(${offset}px)`,
                paddingTop: index === 0
                  ? LIST_PADDING
                  : undefined,
                paddingBottom: ROW_GAP + (index === heights.length - 1
                  ? LIST_PADDING
                  : 0),
              }}
            >
              <Button
                data-thumb-index={index}
                variant="ghost"
                type="button"
                tabIndex={-1}
                className={cn(
                  'flex size-full flex-col items-center rounded border-0 bg-transparent focus-visible:ring-2 focus-visible:ring-accent',
                  current ? 'ring-1 ring-accent' : 'hover:bg-hover',
                )}
                style={{ gap: BUTTON_GAP, padding: BUTTON_PADDING }}
                aria-current={current ? 'true' : undefined}
                aria-label={`第 ${n} 页`}
                onFocus={(event) => {
                  focusedButtonRef.current = event.currentTarget
                }}
                onClick={() => onJump(n)}
              >
                <Thumb
                  client={client}
                  page={n}
                  height={heights[index]}
                  canRender={active && visible}
                  viewport={element}
                  start={offset}
                  end={offset + size}
                />
                <span
                  className={cn('text-xs select-none', current ? 'text-accent' : 'text-faint')}
                  style={{ lineHeight: `${LABEL_HEIGHT}px` }}
                >
                  {n}
                </span>
              </Button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default memo(Thumbnails)

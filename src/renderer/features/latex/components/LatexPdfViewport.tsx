import { Button } from '@renderer/components/ui/Button'
import PdfPreviewPage, { type PdfPreviewSynctexPoint } from '@renderer/features/latex/components/PdfPreviewPage'
import { logger } from '@renderer/lib/logger'
import { useSettledWidth } from '@renderer/lib/useSettledWidth'
import { Minus, MoveHorizontal, Plus } from 'lucide-react'
import { type PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

const MIN_SCALE = 0.4
const MAX_SCALE = 4
const SCALE_STEP = 0.2

// 页面内的位置用比例表示，重排后仍可定位同一处内容。
interface PageAnchor {
  page: number
  x: number
  y: number
  offsetX: number
  offsetY: number
}

type Zoom = { mode: 'fit' } | { mode: 'manual', scale: number }

/** @description 记录视口坐标对应的页内位置。 */
function captureAnchor(viewport: HTMLDivElement, clientX: number, clientY: number): PageAnchor | null {
  const pages = viewport.querySelectorAll<HTMLElement>('[data-latex-page]')
  if (!pages.length)
    return null
  let low = 0
  let high = pages.length - 1
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (pages[mid].getBoundingClientRect().bottom < clientY)
      low = mid + 1
    else
      high = mid
  }
  const page = pages[low]
  const rect = page.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0)
    return null
  const x = Math.max(rect.left, Math.min(rect.right, clientX))
  const y = Math.max(rect.top, Math.min(rect.bottom, clientY))
  const viewportRect = viewport.getBoundingClientRect()
  return {
    page: low + 1,
    x: (x - rect.left) / rect.width,
    y: (y - rect.top) / rect.height,
    offsetX: x - viewportRect.left,
    offsetY: y - viewportRect.top,
  }
}

/** @description 在页面布局完成后恢复页内位置。 */
function restoreAnchor(viewport: HTMLDivElement, anchor: PageAnchor): boolean {
  const pages = viewport.querySelectorAll<HTMLElement>('[data-latex-page]')
  const page = pages[Math.min(anchor.page, pages.length) - 1]
  if (!page)
    return false
  const rect = page.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0)
    return false
  const viewportRect = viewport.getBoundingClientRect()
  viewport.scrollLeft += rect.left + anchor.x * rect.width - viewportRect.left - anchor.offsetX
  viewport.scrollTop += rect.top + anchor.y * rect.height - viewportRect.top - anchor.offsetY
  return true
}

/**
 * @description 展示 LaTeX 工作区 PDF，提供适宽、手动缩放和页内定位。
 * @param props PDF 文档、空状态和反查回调。
 */
export default function LatexPdfViewport({
  document,
  empty,
  onSynctexEdit,
}: {
  document: PDFDocumentProxy | null
  empty: ReactNode
  onSynctexEdit?: (point: PdfPreviewSynctexPoint) => void
}) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const width = useSettledWidth(viewportRef, 250)
  const [zoom, setZoom] = useState<Zoom>({ mode: 'fit' })
  const [base, setBase] = useState<{ document: PDFDocumentProxy, width: number, error: string } | null>(null)
  const pendingAnchorRef = useRef<PageAnchor | null>(null)
  const readingAnchorRef = useRef<PageAnchor | null>(null)
  const restoredDocumentRef = useRef<PDFDocumentProxy | null>(null)
  const restoringRef = useRef(false)

  useEffect(() => {
    if (!document)
      return
    let alive = true
    void document.getPage(1).then((page) => {
      if (alive)
        setBase({ document, width: page.getViewport({ scale: 1 }).width, error: '' })
    }).catch((reason: unknown) => {
      if (!alive)
        return
      const error = String((reason as Error)?.message ?? reason)
      logger().warn(`读取 PDF 页面尺寸失败: ${error}`)
      setBase({ document, width: 0, error })
    })
    return () => {
      alive = false
    }
  }, [document])

  const currentBase = base?.document === document
    ? base
    : null
  const fitScale = currentBase && currentBase.width > 0
    ? width / currentBase.width
    : 0
  let scale = 0
  if (currentBase && currentBase.width > 0) {
    scale = zoom.mode === 'fit'
      ? fitScale
      : zoom.scale
  }
  const ready = !!document && scale > 0
  const scaleRef = useRef(scale)
  scaleRef.current = scale

  const captureCenter = useCallback((): PageAnchor | null => {
    const viewport = viewportRef.current
    if (!viewport)
      return null
    const rect = viewport.getBoundingClientRect()
    return captureAnchor(viewport, rect.left + viewport.clientWidth / 2, rect.top + viewport.clientHeight / 2)
  }, [])

  const setManualScale = useCallback((value: number, point?: { x: number, y: number }) => {
    const viewport = viewportRef.current
    if (!viewport || scaleRef.current <= 0)
      return
    if (
      (value < scaleRef.current && scaleRef.current <= MIN_SCALE)
      || (value > scaleRef.current && scaleRef.current >= MAX_SCALE)
    ) {
      return
    }
    const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, +value.toFixed(3)))
    if (Math.abs(next - scaleRef.current) < 0.0005)
      return
    pendingAnchorRef.current = point
      ? captureAnchor(viewport, point.x, point.y)
      : captureCenter()
    scaleRef.current = next
    setZoom({ mode: 'manual', scale: next })
  }, [captureCenter])

  const fitWidth = useCallback(() => {
    if (fitScale <= 0)
      return
    if (Math.abs(fitScale - scaleRef.current) >= 0.0005)
      pendingAnchorRef.current = captureCenter()
    scaleRef.current = fitScale
    setZoom({ mode: 'fit' })
  }, [captureCenter, fitScale])

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport || !ready)
      return
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey)
        return
      event.preventDefault()
      let unit = 1
      if (event.deltaMode === 1)
        unit = 16
      else if (event.deltaMode === 2)
        unit = viewport.clientHeight
      const delta = Math.max(-100, Math.min(100, event.deltaY * unit))
      setManualScale(scaleRef.current * Math.exp(-delta * 0.002), { x: event.clientX, y: event.clientY })
    }
    viewport.addEventListener('wheel', onWheel, { passive: false })
    return () => viewport.removeEventListener('wheel', onWheel)
  }, [ready, setManualScale])

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const anchor = pendingAnchorRef.current
    if (!viewport || !ready || !anchor)
      return
    pendingAnchorRef.current = null
    restoreAnchor(viewport, anchor)
  }, [ready, scale, zoom])

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!document || !ready || !viewport || restoredDocumentRef.current === document)
      return
    restoredDocumentRef.current = document
    const anchor = readingAnchorRef.current
    if (!anchor) {
      viewport.scrollTop = 0
      viewport.scrollLeft = 0
      return
    }
    // 新文档各页尺寸异步就位，等待目标页之前的布局完成。
    restoringRef.current = true
    let frame = 0
    let attempts = 0
    const restore = () => {
      const pages = Array.from(viewport.querySelectorAll<HTMLElement>('[data-latex-page]'))
      const target = Math.min(anchor.page, pages.length)
      const settled = target > 0 && pages.slice(0, target).every((page) => {
        const child = page.firstElementChild
        return child instanceof HTMLElement && child.style.height !== ''
      })
      if (settled && restoreAnchor(viewport, { ...anchor, page: target })) {
        restoringRef.current = false
        return
      }
      if (++attempts < 240)
        frame = requestAnimationFrame(restore)
      else
        restoringRef.current = false
    }
    frame = requestAnimationFrame(restore)
    return () => {
      cancelAnimationFrame(frame)
      if (restoringRef.current)
        restoredDocumentRef.current = null
      restoringRef.current = false
    }
  }, [document, ready])

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-panel-soft">
      {document && (
        <div className="flex h-9 flex-none items-center justify-center gap-1 border-b border-hairline text-sm text-muted">
          <span className="mr-2 tabular-nums">
            共
            {' '}
            {document.numPages}
            {' '}
            页
          </span>
          <Button type="button" variant="ghost" size="icon-xs" aria-label="缩小 PDF" title="缩小" disabled={!ready || scale <= MIN_SCALE} onClick={() => setManualScale(scaleRef.current - SCALE_STEP)}>
            <Minus aria-hidden="true" />
          </Button>
          <output className="min-w-12 text-center tabular-nums" aria-label="当前缩放比例">
            {ready
              ? `${Math.round(scale * 100)}%`
              : '—'}
          </output>
          <Button type="button" variant="ghost" size="icon-xs" aria-label="放大 PDF" title="放大" disabled={!ready || scale >= MAX_SCALE} onClick={() => setManualScale(scaleRef.current + SCALE_STEP)}>
            <Plus aria-hidden="true" />
          </Button>
          <Button type="button" variant="ghost" size="icon-xs" aria-label="适应宽度" title="适应宽度" disabled={!ready} onClick={fitWidth}>
            <MoveHorizontal aria-hidden="true" />
          </Button>
        </div>
      )}
      <div
        ref={viewportRef}
        className="min-h-0 flex-1 overflow-auto p-4"
        style={{ scrollbarGutter: 'stable' }}
        onScroll={() => {
          const viewport = viewportRef.current
          if (!viewport || !ready || restoringRef.current)
            return
          const rect = viewport.getBoundingClientRect()
          readingAnchorRef.current = captureAnchor(viewport, rect.left + viewport.clientWidth / 2, rect.top)
            ?? readingAnchorRef.current
        }}
      >
        {ready && document
          ? (
              <div className="flex w-max min-w-full flex-col items-center gap-4">
                {Array.from({ length: document.numPages }, (_, index) => index + 1).map(pageNumber => (
                  <div key={pageNumber} data-latex-page={pageNumber}>
                    <PdfPreviewPage
                      document={document}
                      pageNumber={pageNumber}
                      scale={scale}
                      root={viewportRef.current}
                      className="flex min-h-24 flex-col items-center bg-white shadow-md"
                      onSynctexEdit={onSynctexEdit}
                    />
                  </div>
                ))}
              </div>
            )
          : document
            ? <div className="flex min-h-48 items-center justify-center text-sm text-muted">{currentBase?.error || '正在加载 PDF 页面…'}</div>
            : empty}
      </div>
    </div>
  )
}

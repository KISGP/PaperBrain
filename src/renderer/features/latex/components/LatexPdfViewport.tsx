import { Button } from '@renderer/components/ui/Button'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import LatexToolbarGlass from '@renderer/features/latex/components/LatexToolbarGlass'
import PdfPreviewPage, { type PdfPreviewSynctexPoint } from '@renderer/features/latex/components/PdfPreviewPage'
import { logger } from '@renderer/lib/logger'
import { useSettledWidth } from '@renderer/lib/useSettledWidth'
import { Check, CircleAlert, LoaderCircle, Minus, MoveHorizontal, Plus } from 'lucide-react'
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
  busy = false,
  failure = '',
  showSuccess,
  initialPlaceholder,
  jump,
  onSynctexEdit,
}: {
  document: PDFDocumentProxy | null
  empty: ReactNode
  busy?: boolean
  failure?: string
  showSuccess?: boolean
  initialPlaceholder?: ReactNode
  jump?: PdfPreviewSynctexPoint
  onSynctexEdit?: (point: PdfPreviewSynctexPoint) => void
}) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const pagesRef = useRef<HTMLDivElement>(null)
  const [currentPage, setCurrentPage] = useState(1)
  const width = useSettledWidth(viewportRef)
  const [zoom, setZoom] = useState<Zoom>({ mode: 'fit' })
  const [base, setBase] = useState<{ width: number, height: number, error: string } | null>(null)
  const pendingAnchorRef = useRef<PageAnchor | null>(null)
  const readingAnchorRef = useRef<PageAnchor | null>(null)
  const restoredDocumentRef = useRef<PDFDocumentProxy | null>(null)
  const restoringRef = useRef(false)
  const [painted, setPainted] = useState<PDFDocumentProxy | null>(null)
  const [failed, setFailed] = useState<PDFDocumentProxy | null>(null)
  const [dismissed, setDismissed] = useState<PDFDocumentProxy | null>(null)
  const onPaint = useCallback((pdf: PDFDocumentProxy, element: HTMLElement, isError: boolean) => {
    const rect = element.getBoundingClientRect()
    const bounds = viewportRef.current?.getBoundingClientRect()
    if (!bounds || rect.bottom <= bounds.top || rect.top >= bounds.bottom)
      return
    if (isError)
      setFailed(pdf)
    else
      setPainted(pdf)
  }, [])
  const updating = busy || painted !== document
  const warning = failure || (failed && failed === document
    ? 'PDF 页面绘制失败'
    : '')
  const confirmed = showSuccess && !updating && !warning && document !== dismissed
  useEffect(() => {
    if (!confirmed)
      return
    const timer = window.setTimeout(setDismissed, 1200, document)
    return () => window.clearTimeout(timer)
  }, [confirmed, document])

  useEffect(() => {
    if (!document)
      return
    let alive = true
    void document.getPage(1).then((page) => {
      if (alive) {
        const { width, height } = page.getViewport({ scale: 1 })
        setBase({ width, height, error: '' })
      }
    }).catch((reason: unknown) => {
      if (!alive)
        return
      const error = String((reason as Error)?.message ?? reason)
      logger().warn(`读取 PDF 页面尺寸失败: ${error}`)
      setBase({ width: 0, height: 0, error })
    })
    return () => {
      alive = false
    }
  }, [document])

  const currentBase = document ? base : null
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
  // 以可视区顶部为缩放原点，避免侧栏动画期间逐帧重排所有页面。
  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const pages = pagesRef.current
    if (!viewport || !pages || !ready || zoom.mode !== 'fit' || !width)
      return
    const resetScale = () => {
      pages.style.removeProperty('transform')
      pages.style.removeProperty('transform-origin')
    }
    const observer = new ResizeObserver(([entry]) => {
      const live = entry.contentRect.width
      if (live <= 0 || Math.abs(live - width) < 0.5) {
        resetScale()
        return
      }
      if (!pages.style.transform && !restoringRef.current) {
        const bounds = viewport.getBoundingClientRect()
        readingAnchorRef.current = captureAnchor(viewport, bounds.left + width / 2, bounds.top)
          ?? readingAnchorRef.current
      }
      pages.style.transformOrigin = `0 ${viewport.scrollTop}px`
      pages.style.transform = `scale(${live / width})`
    })
    observer.observe(viewport)
    return () => {
      observer.disconnect()
      resetScale()
    }
  }, [ready, width, zoom.mode])
  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const anchor = readingAnchorRef.current
    if (viewport && anchor && !restoringRef.current && zoom.mode === 'fit' && !pendingAnchorRef.current)
      restoreAnchor(viewport, anchor)
  }, [width, zoom.mode])
  const scaleRef = useRef(scale)
  scaleRef.current = scale

  const captureCenter = useCallback((): PageAnchor | null => {
    const viewport = viewportRef.current
    if (!viewport)
      return null
    const rect = viewport.getBoundingClientRect()
    return captureAnchor(viewport, rect.left + viewport.clientWidth / 2, rect.top + viewport.clientHeight / 2)
  }, [])

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const pages = pagesRef.current
    if (!ready || !viewport || !pages)
      return
    const updatePage = () => {
      const center = captureCenter()
      if (center)
        setCurrentPage(center.page)
    }
    const observer = new ResizeObserver(updatePage)
    observer.observe(viewport)
    observer.observe(pages)
    viewport.addEventListener('scroll', updatePage, { passive: true })
    return () => {
      observer.disconnect()
      viewport.removeEventListener('scroll', updatePage)
    }
  }, [captureCenter, document, ready])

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
    if (!document || !ready || !viewport)
      return
    const point = jump && jump.pageNumber >= 1 && jump.pageNumber <= document.numPages
      ? jump
      : null
    if (!point && restoredDocumentRef.current === document)
      return
    restoredDocumentRef.current = document
    const anchor = readingAnchorRef.current
    if (!anchor && !point) {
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
      const target = point?.pageNumber ?? Math.min(anchor?.page ?? 1, pages.length)
      const settled = target > 0 && pages.slice(0, target).every((page) => {
        const child = page.firstElementChild
        return child instanceof HTMLElement && child.style.height !== ''
      })
      if (settled && point && pages[target - 1]) {
        const page = pages[target - 1].getBoundingClientRect()
        const bounds = viewport.getBoundingClientRect()
        const x = page.left - bounds.left + point.x * scaleRef.current
        restoringRef.current = false
        viewport.scrollTo({
          top: viewport.scrollTop + page.top - bounds.top + point.y * scaleRef.current - viewport.clientHeight * 0.25,
          left: x < 0 || x > viewport.clientWidth
            ? viewport.scrollLeft + x - viewport.clientWidth / 2
            : viewport.scrollLeft,
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
            ? 'instant'
            : 'smooth',
        })
        return
      }
      if (settled && anchor && restoreAnchor(viewport, { ...anchor, page: target })) {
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
      if (point)
        viewport.scrollTo({ top: viewport.scrollTop, left: viewport.scrollLeft, behavior: 'instant' })
      if (restoringRef.current)
        restoredDocumentRef.current = null
      restoringRef.current = false
    }
  }, [document, jump, ready])

  const showSkeleton = !!initialPlaceholder && !painted && !failed && !currentBase?.error
  return (
    <div className="relative isolate flex h-full min-h-0 flex-col overflow-hidden bg-panel-soft">
      {initialPlaceholder && (
        <div
          aria-hidden={!showSkeleton}
          className="pointer-events-none absolute inset-0 z-10 overflow-hidden bg-panel-soft p-4 aria-hidden:opacity-0 motion-safe:transition-opacity motion-safe:duration-150 motion-safe:ease-out"
        >
          {initialPlaceholder}
        </div>
      )}
      {document && (!initialPlaceholder || painted || warning) && (
        <div className="latex-pdf-toolbar" role="group" aria-label="PDF 预览工具">
          <LatexToolbarGlass>
            {showSuccess !== undefined && (warning || updating || confirmed) && (
              <span role="status" className="grid size-4 place-items-center" title={warning || undefined}>
                {warning
                  ? <CircleAlert size={14} className="text-danger-text" aria-label={warning} />
                  : updating
                    ? <LoaderCircle size={14} className="text-accent motion-safe:animate-spin" aria-label="正在更新 PDF" />
                    : confirmed && <Check size={14} className="text-green" aria-label="编译完成" />}
              </span>
            )}
            <span className="mr-1 shrink-0 border-r border-hairline pr-2">
              {`${Math.min(currentPage, document.numPages)} / ${document.numPages}`}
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
          </LatexToolbarGlass>
        </div>
      )}
      <ScrollPane
        viewportRef={viewportRef}
        horizontal
        className="isolate min-h-0 min-w-0 flex-1"
        viewportClassName="p-4"
        onScroll={() => {
          const viewport = viewportRef.current
          if (!viewport || !ready || restoringRef.current)
            return
          const rect = viewport.getBoundingClientRect()
          readingAnchorRef.current = captureAnchor(viewport, rect.left + viewport.clientWidth / 2, rect.top)
            ?? readingAnchorRef.current
        }}
      >
        {ready && document && currentBase
          ? (
              <div
                ref={pagesRef}
                className="flex w-max min-w-full flex-col items-center gap-7"
                style={zoom.mode === 'fit'
                  ? { minWidth: width }
                  : undefined}
              >
                {Array.from({ length: document.numPages }, (_, index) => index + 1).map(pageNumber => (
                  <div className="relative" key={pageNumber} data-latex-page={pageNumber}>
                    <PdfPreviewPage
                      placeholder={currentBase}
                      document={document}
                      pageNumber={pageNumber}
                      scale={scale}
                      root={viewportRef.current}
                      onPaint={showSuccess === undefined
                        ? undefined
                        : onPaint}
                      className="flex min-h-24 flex-col items-center bg-white shadow-md"
                      onSynctexEdit={onSynctexEdit}
                    />
                  </div>
                ))}
              </div>
            )
          : showSkeleton
            ? null
            : document
              ? <div className="flex min-h-48 items-center justify-center text-sm text-muted">{currentBase?.error || '正在加载 PDF 页面…'}</div>
              : empty}
      </ScrollPane>
    </div>
  )
}

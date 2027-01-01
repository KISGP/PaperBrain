import { Button } from '@renderer/components/ui/Button'
import ButtonGroup from '@renderer/components/ui/ButtonGroup'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import PdfPreviewPage, { type PdfPreviewSynctexPoint } from '@renderer/features/latex/components/PdfPreviewPage'
import { type LatexPdfDocument } from '@renderer/features/latex/hooks/useLatexPdfDocument'
import { useViewport } from '@renderer/features/pdf/hooks/useViewport'
import { PdfViewportEngine, type ViewportInputs } from '@renderer/features/pdf/lib/viewportEngine'
import { type PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'
import { cn } from '@renderer/lib/cn'
import { useLatexPaddingTop, useThemeLayout } from '@renderer/themes/layout'
import { LatexPdfViewport as skin } from '@renderer/themes/parts/latex'
import { Check, CircleAlert, LoaderCircle, Maximize2, Minimize2, Minus, MoveHorizontal, Plus } from 'lucide-react'
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useStore } from 'zustand'

const MIN_SCALE = 0.4
const MAX_SCALE = 4
const SCALE_STEP = 0.2
const PADDING = 16
const EMPTY: ViewportInputs = {
  pageSizes: [],
  pageCount: 0,
  client: null,
  annotationsVisible: false,
}

export interface LatexPreviewPosition {
  documentKey: string
  page: number
  ratio: number
  left: number
  fit: boolean
  scale: number
}

function capturePosition(engine: PdfViewportEngine, el: HTMLDivElement | null, documentKey: string | undefined, fit: boolean) {
  const { layout } = engine.store.getState()
  if (!documentKey || !el?.clientHeight || !layout.count)
    return null
  const row = layout.rowAt(el.scrollTop)
  return {
    documentKey,
    page: row.pages[0],
    ratio: (el.scrollTop - row.offset) / row.height,
    left: el.scrollLeft,
    fit,
    scale: layout.scale,
  }
}

function fitScale(width: number, pageWidth: number, inset: number) {
  return Math.max(0.2, Math.min(6, (width - 2 * inset) / pageWidth))
}

// 连续缩放期间只有数字订阅临时比例，页面由引擎直接变换。
function ZoomLabel({ engine, scale }: { engine: PdfViewportEngine, scale: number }) {
  const preview = useStore(engine.previewScale)
  return (
    <output className={cn('min-w-12 text-center', skin.output)} aria-label="当前缩放比例">
      {scale
        ? `${Math.round((preview ?? scale) * 100)}%`
        : '—'}
    </output>
  )
}

/**
 * @description 在虚拟视口展示编译输出或项目内的 PDF，保留专注切换和源码定位。
 */
export default function LatexPdfViewport({
  document: display,
  documentKey,
  positionRef,
  empty,
  busy = false,
  failure = '',
  showSuccess,
  initialPlaceholder,
  transitionFocus,
  jump,
  onSynctexEdit,
}: {
  document: LatexPdfDocument | null
  documentKey?: string
  positionRef?: RefObject<LatexPreviewPosition | null>
  empty: ReactNode
  busy?: boolean
  failure?: string
  showSuccess?: boolean
  initialPlaceholder?: ReactNode
  transitionFocus?: (update: () => void) => void
  jump?: PdfPreviewSynctexPoint
  onSynctexEdit?: (point: PdfPreviewSynctexPoint) => void
}) {
  const [engine] = useState(() => new PdfViewportEngine())
  const editorPaddingTop = useLatexPaddingTop()
  const { previewInset } = useThemeLayout().latex
  const viewportRef = useRef<HTMLDivElement>(null)
  const clientRef = useRef<PdfDocClient | null>(null)
  const layout = useViewport(engine, s => s.layout)
  const width = useViewport(engine, s => s.containerW)
  const height = useViewport(engine, s => s.containerH)
  const currentPage = useViewport(engine, s => s.page)
  const pages = useViewport(engine, s => s.renderPages)
  const pageError = useViewport(engine, s => s.bitmaps[s.page]?.failed)
  const scale = layout.scale
  const frame = layout.frame(width, height, 0)
  const ready = !!display && layout.count > 0
  const fitRef = useRef(true)
  const restoreRef = useRef<{ page: number, ratio: number, left?: number } | null>(null)
  const [beforeFocus, setBeforeFocus] = useState<{ fit: boolean, scale: number } | null>(null)
  const focused = beforeFocus !== null
  const focusLabel = focused ? '退出专注预览' : '专注预览'
  const lastJumpRef = useRef<PdfPreviewSynctexPoint | undefined>(undefined)
  const [painted, setPainted] = useState<PdfDocClient | null>(null)
  const [dismissed, setDismissed] = useState<PdfDocClient | null>(null)
  const warning = failure || pageError || ''
  const updating = busy || painted !== display?.client
  const confirmed = showSuccess && !updating && !warning && painted !== dismissed
  if (!display && painted)
    setPainted(null)

  useLayoutEffect(() => {
    const client = display?.client
    if (!client)
      return
    const stop = engine.store.subscribe((state) => {
      if (state.bitmaps[state.page]?.bitmap) {
        stop()
        setPainted(client)
      }
    })
    return stop
  }, [engine, display?.client])
  useEffect(() => {
    if (!confirmed)
      return
    const timer = window.setTimeout(setDismissed, 1200, painted)
    return () => window.clearTimeout(timer)
  }, [confirmed, painted])

  useLayoutEffect(() => {
    const el = viewportRef.current
    if (!el)
      return
    engine.setContainer(el)
    const unsubscribe = engine.previewScale.subscribe((next) => {
      if (next !== null)
        fitRef.current = false
    })
    return () => {
      // 收起预览后视口可能被释放，工作区只保留阅读位置。
      const position = capturePosition(engine, el, documentKey, fitRef.current)
      if (positionRef && position)
        positionRef.current = position
      unsubscribe()
      clientRef.current = null
      engine.setInputs(EMPTY)
      engine.destroy()
    }
  }, [engine, documentKey, positionRef])

  useLayoutEffect(() => {
    engine.syncContainerSize()
  }, [engine, focused])

  useLayoutEffect(() => {
    if (!display) {
      engine.setInputs(EMPTY)
      clientRef.current = null
      return
    }
    const inputs: ViewportInputs = {
      client: display.client,
      pageCount: display.pages.length,
      pageSizes: display.pages.map(page => ({ w: page.width, h: page.height })),
      annotationsVisible: false,
      rasterLimits: { buffer: 4, pixels: 16_000_000, side: 16_384 },
      wheelScale: { min: MIN_SCALE, max: MAX_SCALE },
      spacing: { gap: 28, padding: PADDING },
      toolbarInset: editorPaddingTop,
    }
    if (clientRef.current === display.client) {
      engine.setInputs(inputs)
    }
    else {
      const el = viewportRef.current
      const saved = positionRef?.current
      const position = capturePosition(engine, el, documentKey, fitRef.current)
        ?? (saved?.documentKey === documentKey
          ? saved
          : null)
      if (position) {
        fitRef.current = position.fit
        restoreRef.current = {
          ...position,
          page: Math.min(position.page, inputs.pageCount),
        }
      }
      const initialScale = fitRef.current && el?.clientWidth
        ? fitScale(el.clientWidth, display.pages[0].width, previewInset)
        : position?.scale ?? engine.store.getState().scale
      engine.setInputs(inputs, { page: position?.page ?? 1, ratioY: position?.ratio, scale: initialScale })
    }
    clientRef.current = display.client
  }, [
    display,
    editorPaddingTop,
    previewInset,
    engine,
    documentKey,
    positionRef,
  ])

  useLayoutEffect(() => {
    if (!display || !fitRef.current || !width)
      return
    const liveWidth = viewportRef.current?.clientWidth
    if (liveWidth && liveWidth === width)
      engine.setScale(fitScale(width, display.pages[0].width, previewInset))
  }, [
    display,
    engine,
    width,
    focused,
    previewInset,
  ])

  useLayoutEffect(() => {
    if (!display || layout !== engine.store.getState().layout)
      return
    engine.applyMeasuredScroll(layout)
    engine.syncPageSlots(layout, 0)
    const anchor = restoreRef.current
    const el = viewportRef.current
    if (anchor && el && width === el.clientWidth && anchor.page <= layout.count) {
      restoreRef.current = null
      const row = layout.row(anchor.page)
      const top = row.offset + row.height * anchor.ratio
      if (anchor.left === undefined) {
        el.scrollTop = top - el.clientHeight / 2
      }
      else {
        el.scrollTop = top
        el.scrollLeft = anchor.left
      }
    }
  }, [
    display,
    engine,
    layout,
    pages,
    width,
    height,
    focused,
  ])

  useLayoutEffect(() => {
    if (!jump) {
      lastJumpRef.current = undefined
      return
    }
    const el = viewportRef.current
    if (!el || !display || jump === lastJumpRef.current || focused
      || jump.pageNumber < 1 || jump.pageNumber > layout.count || layout !== engine.store.getState().layout) {
      return
    }
    lastJumpRef.current = jump
    const page = display.pages[jump.pageNumber - 1]
    const pos = layout.frame(el.clientWidth, el.clientHeight, 0).position(jump.pageNumber)
    const x = pos.left + jump.x * scale
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth)
      el.scrollLeft = x - el.clientWidth / 2
    engine.goToPos(jump.pageNumber, jump.y / page.height, el.clientHeight * 0.25, window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 'instant'
      : 'smooth')
  }, [
    display,
    engine,
    focused,
    jump,
    layout,
    scale,
  ])

  const toggleFocus = () => {
    if (beforeFocus) {
      const el = viewportRef.current
      if (el && ready) {
        // 取退出瞬间的屏幕中心，保留刚滚过的段落，避免依赖尚未刷新的页码。
        const center = el.scrollTop + el.clientHeight / 2
        const row = layout.rowAt(center)
        restoreRef.current = { page: row.pages[0], ratio: (center - row.offset) / row.height }
      }
      fitRef.current = beforeFocus.fit
      if (!beforeFocus.fit)
        engine.setScale(beforeFocus.scale)
      setBeforeFocus(null)
    }
    else if (ready) {
      const current = engine.previewScale.getState() ?? scale
      setBeforeFocus({ fit: fitRef.current, scale: current })
      fitRef.current = false
      engine.setScale(current)
    }
  }
  const stepScale = (step: number) => {
    fitRef.current = false
    engine.setScale(value => Math.min(MAX_SCALE, Math.max(MIN_SCALE, value + step)))
  }
  const fitWidth = () => {
    const el = viewportRef.current
    if (!el || !display)
      return
    fitRef.current = true
    engine.setScale(fitScale(el.clientWidth, display.pages[0].width, previewInset))
  }

  const showSkeleton = !!initialPlaceholder && !painted && !warning
  return (
    <div data-preview-focus={focused || undefined} className={cn('relative isolate flex h-full min-h-0 flex-col overflow-hidden', skin.divBgPanelSoft)}>
      {initialPlaceholder && (
        <div
          aria-hidden={!showSkeleton}
          className={cn('pointer-events-none absolute inset-0 z-10 overflow-hidden', skin.divBgPanelSoft2)}
        >
          {initialPlaceholder}
        </div>
      )}
      {(focused || (display && (!initialPlaceholder || painted || warning))) && (
        <div className="latex-pdf-toolbar">
          <ButtonGroup aria-label="PDF 预览工具" backdrop="reading">
            {showSuccess !== undefined && (warning || updating || confirmed) && (
              <span role="status" className={cn('grid place-items-center', skin.label)} title={warning || undefined}>
                {warning
                  ? <CircleAlert size={14} className={skin.CircleAlert} aria-label={warning} />
                  : updating
                    ? <LoaderCircle size={14} className={skin.LoaderCircle} aria-label="正在更新 PDF" />
                    : confirmed && <Check size={14} className={skin.Check} aria-label="编译完成" />}
              </span>
            )}
            <span className={cn('shrink-0', skin.spanBorderR)}>
              {display
                ? `${Math.min(currentPage, display.pages.length)} / ${display.pages.length}`
                : '—'}
            </span>
            <Button type="button" variant="ghost" size="icon-xs" aria-label="缩小 PDF" title="缩小" disabled={!ready || scale <= MIN_SCALE} onClick={() => stepScale(-SCALE_STEP)}>
              <Minus aria-hidden="true" />
            </Button>
            <ZoomLabel engine={engine} scale={ready ? scale : 0} />
            <Button type="button" variant="ghost" size="icon-xs" aria-label="放大 PDF" title="放大" disabled={!ready || scale >= MAX_SCALE} onClick={() => stepScale(SCALE_STEP)}>
              <Plus aria-hidden="true" />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" aria-label="适应宽度" title="适应宽度" disabled={!ready} onClick={fitWidth}>
              <MoveHorizontal aria-hidden="true" />
            </Button>
            {transitionFocus && (
              <Button type="button" variant="ghost" size="icon-xs" aria-label={focusLabel} title={focusLabel} disabled={!focused && !ready} onClick={() => transitionFocus(toggleFocus)}>
                {focused
                  ? <Minimize2 />
                  : <Maximize2 />}
              </Button>
            )}
          </ButtonGroup>
        </div>
      )}
      <ScrollPane viewportRef={viewportRef} horizontal className="isolate min-h-0 min-w-0 flex-1">
        {ready && display
          ? (
              <div className="relative" style={{ width: frame.contentW, height: frame.contentH }}>
                {pages.filter(n => n <= display.pages.length).map(pageNumber => (
                  <div key={pageNumber} data-pdf-slot={pageNumber} className="absolute origin-top-left" style={frame.position(pageNumber)}>
                    <PdfPreviewPage
                      engine={engine}
                      client={display.client}
                      pageInfo={display.pages[pageNumber - 1]}
                      pageNumber={pageNumber}
                      scale={scale}
                      priority={pageNumber === currentPage}
                      onSynctexEdit={focused ? undefined : onSynctexEdit}
                    />
                  </div>
                ))}
              </div>
            )
          : !showSkeleton && empty}
      </ScrollPane>
    </div>
  )
}

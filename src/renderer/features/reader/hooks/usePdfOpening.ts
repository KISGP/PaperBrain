import type { PageLayout, PdfViewportEngine } from '@renderer/features/pdf/lib/viewportEngine'
import type { RefObject } from 'react'
import { useViewport } from '@renderer/features/pdf/hooks/useViewport'
import { useLayoutEffect, useReducer, useRef } from 'react'

/**
 * @description 监测首次显示所需的定位、尺寸、位图和批注卡排布。
 */
export function usePdfOpening({
  engine,
  pagesRef,
  layout,
  positionReady,
  opened,
  onOpened,
  annotationsReady,
  measuredPages,
  measureOpeningPages,
}: {
  engine: PdfViewportEngine
  pagesRef: RefObject<HTMLDivElement | null>
  layout: PageLayout
  positionReady: boolean
  opened: boolean
  onOpened: () => void
  annotationsReady: boolean
  measuredPages: ReadonlySet<number> | null | undefined
  measureOpeningPages: (pages: number[]) => Promise<void>
}) {
  const [cardLayoutVersion, notifyCardLayout] = useReducer((version: number) => version + 1, 0)
  const requestedRef = useRef(new Set<number>())
  const bitmaps = useViewport(engine, state => opened ? null : state.bitmaps)
  const currentPage = useViewport(engine, state => opened ? null : state.page)
  const renderPages = useViewport(engine, state => opened ? null : state.renderPages)
  const layoutPending = useViewport(engine, state => !opened && state.layoutPending)

  useLayoutEffect(() => {
    const container = pagesRef.current
    const state = engine.store.getState()
    if (opened || !positionReady || !container || !bitmaps || !renderPages
      || state.layout !== layout || !container.clientWidth || !container.clientHeight) {
      return
    }

    const { left, top } = container.getBoundingClientRect()
    const right = left + container.clientWidth
    const bottom = top + container.clientHeight
    const elements = Array.from(container.querySelectorAll<HTMLElement>('[data-page]'))
    const visible = elements.filter((element) => {
      const rect = element.getBoundingClientRect()
      return rect.right > left && rect.left < right && rect.bottom > top && rect.top < bottom
    })
    if (!visible.length) {
      const current = container.querySelector<HTMLElement>(`[data-page="${currentPage}"]`)
      if (current)
        visible.push(current)
    }
    if (!visible.length)
      return

    const visiblePages = visible.map(element => Number(element.dataset.page))
    engine.setOpeningPages(visiblePages)
    const missing = measuredPages
      ? visiblePages.filter(page => !measuredPages.has(page))
      : []
    const unrequested = missing.filter(page => !requestedRef.current.has(page))
    if (unrequested.length) {
      for (const page of unrequested)
        requestedRef.current.add(page)
      void measureOpeningPages(unrequested)
    }
    if (layoutPending || state.layoutPending || state.containerW !== container.clientWidth || !annotationsReady || missing.length)
      return

    const ready = visible.every((element, i) => {
      const raster = bitmaps[visiblePages[i]]
      return element.dataset.cardsReady === 'true' && (raster?.failed !== undefined || !!raster?.bitmap?.width)
    })
    if (!ready)
      return
    // 位于首屏上方的来源页仍可能有卡片伸入视口。
    const pendingGutters = container.querySelectorAll<HTMLElement>('[data-annotation-cards-pending="true"]')
    if (Array.from(pendingGutters).some((element) => {
      const rect = element.getBoundingClientRect()
      return rect.right > left && rect.left < right && rect.top < bottom && rect.bottom > top
    })) {
      return
    }
    engine.setOpeningPages([])
    onOpened()
  }, [
    annotationsReady,
    bitmaps,
    cardLayoutVersion,
    currentPage,
    engine,
    layout,
    layoutPending,
    measuredPages,
    measureOpeningPages,
    onOpened,
    opened,
    pagesRef,
    positionReady,
    renderPages,
  ])

  return opened ? undefined : notifyCardLayout
}

import type usePdfDoc from '@renderer/features/pdf/hooks/usePdfDoc'
import type React from 'react'
import { writePdfReadingState } from '@renderer/features/pdf/lib/pdfReadingState'
import { type PdfViewportEngine } from '@renderer/features/pdf/lib/viewportEngine'
import { useEffect } from 'react'

/**
 * @description 保存滚动位置与缩放比例，在页面隐藏或卸载时写入最新位置。
 */
export function usePdfReadingState(docInfo: ReturnType<typeof usePdfDoc>['docInfo'], engine: PdfViewportEngine, pagesRef: React.RefObject<HTMLDivElement | null>, opened: boolean) {
  useEffect(() => {
    if (!opened || !docInfo.paperId || !docInfo.fileName)
      return
    const pages = pagesRef.current
    if (!pages)
      return

    let timer = 0
    const saveNow = () => {
      if (timer) {
        window.clearTimeout(timer)
        timer = 0
      }
      const position = engine.getReadingPosition()
      if (!position)
        return
      writePdfReadingState(docInfo.paperId, docInfo.fileName, {
        ...position,
        scale: engine.store.getState().scale,
      })
    }
    const scheduleSave = () => {
      if (timer)
        window.clearTimeout(timer)
      timer = window.setTimeout(saveNow, 250)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden')
        saveNow()
    }

    pages.addEventListener('scroll', scheduleSave, { passive: true })
    window.addEventListener('pagehide', saveNow)
    document.addEventListener('visibilitychange', onVisibilityChange)
    const unsubscribe = engine.store.subscribe((next, prev) => {
      if (next.scale !== prev.scale)
        scheduleSave()
    })

    return () => {
      saveNow()
      pages.removeEventListener('scroll', scheduleSave)
      window.removeEventListener('pagehide', saveNow)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      unsubscribe()
    }
  }, [
    docInfo.fileName,
    docInfo.paperId,
    engine,
    opened,
    pagesRef,
  ])
}

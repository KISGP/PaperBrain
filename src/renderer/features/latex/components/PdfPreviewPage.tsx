import useTextLayer from '@renderer/features/pdf/hooks/useTextLayer'
import { useViewport } from '@renderer/features/pdf/hooks/useViewport'
import { type PdfViewportEngine } from '@renderer/features/pdf/lib/viewportEngine'
import { type PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'
import { type PageInfo } from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import { cn } from '@renderer/lib/cn'
import { PdfPreviewPage as skin } from '@renderer/themes/parts/latex'
import { type LatexSynctexPoint } from '@shared/types'
import { memo, useLayoutEffect, useRef } from 'react'

export type PdfPreviewSynctexPoint = LatexSynctexPoint

function PdfPreviewPage({
  engine,
  client,
  pageInfo,
  pageNumber,
  scale,
  priority,
  onSynctexEdit,
}: {
  engine: PdfViewportEngine
  client: PdfDocClient
  pageInfo: PageInfo
  pageNumber: number
  scale: number
  priority: boolean
  onSynctexEdit?: (point: PdfPreviewSynctexPoint) => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textLayerRef = useRef<HTMLDivElement>(null)
  const error = useViewport(engine, state => state.bitmaps[pageNumber]?.failed)
  useLayoutEffect(() => {
    const canvas = canvasRef.current
    const textLayer = textLayerRef.current
    if (!canvas || !textLayer)
      return
    engine.registerSurface(pageNumber, { canvas, textLayer })
    return () => engine.unregisterSurface(pageNumber)
  }, [engine, pageNumber])
  useTextLayer({
    client,
    engine,
    pageInfo,
    pageNumber,
    scale,
    priority,
    textLayerRef,
  })

  return (
    <div
      className={cn('relative overflow-hidden', skin.divBgWhite)}
      style={{ width: pageInfo.width * scale, height: pageInfo.height * scale }}
      onMouseDown={(event) => {
        if (event.detail >= 2)
          event.preventDefault()
      }}
      onDoubleClick={(event) => {
        if (!onSynctexEdit || !(event.target instanceof HTMLElement) || !event.target.closest('.textLayer span'))
          return
        // 滚轮缩放期间槽位使用临时变换，按可见纸张尺寸反推原始坐标。
        const rect = event.currentTarget.getBoundingClientRect()
        if (!rect.width || !rect.height)
          return
        onSynctexEdit({
          pageNumber,
          x: (event.clientX - rect.left) * pageInfo.width / rect.width,
          y: (event.clientY - rect.top) * pageInfo.height / rect.height,
        })
      }}
    >
      <canvas ref={canvasRef} className="block" aria-label={`PDF 第 ${pageNumber} 页`} />
      <div ref={textLayerRef} className="textLayer" />
      {error && (
        <div className={cn('absolute inset-0 z-10', skin.panel)}>
          {`第 ${pageNumber} 页：${error}`}
        </div>
      )}
    </div>
  )
}

export default memo(PdfPreviewPage)

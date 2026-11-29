import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist/types/src/display/api'
import { useEffect, useRef, useState } from 'react'

export default function PdfPreviewPage({
  document,
  pageNumber,
  width,
  maxScale,
  root,
  className,
}: {
  document: PDFDocumentProxy
  pageNumber: number
  width: number
  maxScale: number
  root: HTMLElement | null
  className: string
}) {
  const pageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const renderTaskRef = useRef<RenderTask | null>(null)
  const [page, setPage] = useState<PDFPageProxy | null>(null)
  const [nearViewport, setNearViewport] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    setPage(null)
    setError('')
    void document.getPage(pageNumber).then((nextPage) => {
      if (alive)
        setPage(nextPage)
    }).catch((reason: unknown) => {
      if (alive)
        setError(String((reason as Error)?.message ?? reason))
    })
    return () => {
      alive = false
    }
  }, [document, pageNumber])

  useEffect(() => {
    const element = pageRef.current
    if (!element)
      return
    const observer = new IntersectionObserver(
      entries => setNearViewport(entries[0]?.isIntersecting === true),
      { root, rootMargin: '1200px 0px' },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [root])

  const baseViewport = page?.getViewport({ scale: 1 })
  const scale = baseViewport && width > 0
    ? Math.max(0.2, Math.min(maxScale, width / baseViewport.width))
    : 1
  const pageWidth = baseViewport
    ? Math.ceil(baseViewport.width * scale)
    : undefined
  const pageHeight = baseViewport
    ? Math.ceil(baseViewport.height * scale)
    : undefined

  useEffect(() => {
    const canvas = canvasRef.current
    if (!page || !nearViewport || !canvas || width < 1)
      return
    let alive = true
    let task: RenderTask | null = null
    setError('')
    const render = async (): Promise<void> => {
      const previousTask = renderTaskRef.current
      if (previousTask) {
        previousTask.cancel()
        await previousTask.promise.catch((reason: unknown) => {
          if ((reason as { name?: string })?.name !== 'RenderingCancelledException')
            throw reason
        })
      }
      if (!alive)
        return
      const viewport = page.getViewport({ scale })
      const context = canvas.getContext('2d')
      if (!context)
        throw new Error('无法创建 PDF 画布')
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.ceil(viewport.width * ratio)
      canvas.height = Math.ceil(viewport.height * ratio)
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      task = page.render({ canvasContext: context, viewport })
      renderTaskRef.current = task
      try {
        await task.promise
      }
      finally {
        if (renderTaskRef.current === task)
          renderTaskRef.current = null
      }
    }
    void render().catch((reason: unknown) => {
      if (alive && (reason as { name?: string })?.name !== 'RenderingCancelledException') {
        setError(String((reason as Error)?.message ?? reason))
      }
    })
    return () => {
      alive = false
      task?.cancel()
    }
  }, [nearViewport, page, scale, width])

  return (
    <div ref={pageRef} className={className} style={{ height: pageHeight }}>
      {nearViewport && baseViewport
        ? (
            <canvas
              ref={canvasRef}
              className="block"
              style={{ width: pageWidth, height: pageHeight }}
              aria-label={`PDF 第 ${pageNumber} 页`}
            />
          )
        : null}
      {error
        ? (
            <div className="p-4 text-xs text-danger-text">
              第
              {pageNumber}
              {' '}
              页：
              {error}
            </div>
          )
        : null}
    </div>
  )
}

import { logger } from '@renderer/lib/logger'
import { TextLayer } from 'pdfjs-dist'
import { type PDFDocumentProxy, type PDFPageProxy, type RenderTask } from 'pdfjs-dist/types/src/display/api'
import { useEffect, useRef, useState } from 'react'

const MAX_CANVAS_PIXELS = 16_000_000
const MAX_CANVAS_SIDE = 16_384

/**
 * @description 预览页上的反查请求坐标。
 */
export interface PdfPreviewSynctexPoint {
  pageNumber: number
  /** 页面左上原点的横坐标（PDF bp，已除以渲染缩放）。 */
  x: number
  /** 页面左上原点的纵坐标（PDF bp，已除以渲染缩放）。 */
  y: number
}

export default function PdfPreviewPage({
  document,
  pageNumber,
  scale,
  root,
  className,
  onSynctexEdit,
}: {
  document: PDFDocumentProxy
  pageNumber: number
  scale: number
  root: HTMLElement | null
  className: string
  onSynctexEdit?: (point: PdfPreviewSynctexPoint) => void
}) {
  const pageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textLayerRef = useRef<HTMLDivElement>(null)
  const renderTaskRef = useRef<RenderTask | null>(null)
  const [pageResult, setPageResult] = useState<{
    document: PDFDocumentProxy
    pageNumber: number
    page: PDFPageProxy
  } | null>(null)
  const page = pageResult?.document === document && pageResult.pageNumber === pageNumber
    ? pageResult.page
    : null
  const [nearViewport, setNearViewport] = useState(false)
  const [renderScale, setRenderScale] = useState(scale)
  const [errorResult, setErrorResult] = useState<{
    document: PDFDocumentProxy
    pageNumber: number
    error: string
  } | null>(null)
  const error = errorResult?.document === document && errorResult.pageNumber === pageNumber
    ? errorResult.error
    : ''

  useEffect(() => {
    let alive = true
    void document.getPage(pageNumber).then((nextPage) => {
      if (alive) {
        setPageResult({ document, pageNumber, page: nextPage })
      }
    }).catch((reason: unknown) => {
      if (alive) {
        setErrorResult({
          document,
          pageNumber,
          error: String((reason as Error)?.message ?? reason),
        })
      }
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
  const pageWidth = baseViewport
    ? Math.ceil(baseViewport.width * scale)
    : undefined
  const pageHeight = baseViewport
    ? Math.ceil(baseViewport.height * scale)
    : undefined

  // 连续缩放时先调整页面尺寸，停稳后重新绘制画布和文字层。
  useEffect(() => {
    if (scale === renderScale)
      return
    const timer = window.setTimeout(setRenderScale, 100, scale)
    return () => window.clearTimeout(timer)
  }, [scale, renderScale])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!page || !nearViewport || !canvas || renderScale <= 0)
      return
    let alive = true
    let task: RenderTask | null = null
    setErrorResult({ document, pageNumber, error: '' })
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
      const viewport = page.getViewport({ scale: renderScale })
      const context = canvas.getContext('2d')
      if (!context)
        throw new Error('无法创建 PDF 画布')
      // 高倍缩放时限制画布像素，避免单页占用过多内存。
      const ratio = Math.min(
        window.devicePixelRatio || 1,
        2,
        Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height)),
        MAX_CANVAS_SIDE / viewport.width,
        MAX_CANVAS_SIDE / viewport.height,
      )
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
        setErrorResult({
          document,
          pageNumber,
          error: String((reason as Error)?.message ?? reason),
        })
      }
    })
    return () => {
      alive = false
      task?.cancel()
    }
  }, [
    document,
    nearViewport,
    page,
    pageNumber,
    renderScale,
  ])

  // 文本层跟随可视范围与缩放重建，为原生拖选和双击反查提供文字目标
  useEffect(() => {
    const container = textLayerRef.current
    if (!page || !nearViewport || !container || renderScale <= 0)
      return
    let alive = true
    let layer: TextLayer | null = null
    const build = async (): Promise<void> => {
      try {
        const textContent = await page.getTextContent()
        if (!alive)
          return
        const viewport = page.getViewport({ scale: renderScale })
        container.innerHTML = ''
        container.style.width = `${viewport.width}px`
        container.style.height = `${viewport.height}px`
        container.style.setProperty('--scale-factor', String(renderScale))
        layer = new TextLayer({ textContentSource: textContent as never, container, viewport })
        await layer.render()
      }
      catch (reason: unknown) {
        if (alive)
          logger().warn(`预览文本层构建失败 page=${pageNumber}: ${String((reason as Error)?.message ?? reason)}`)
      }
    }
    void build()
    return () => {
      alive = false
      try {
        layer?.cancel()
      }
      catch {
        /* 在途构建被取消属常规路径 */
      }
    }
  }, [
    page,
    nearViewport,
    renderScale,
    pageNumber,
  ])

  return (
    <div
      ref={pageRef}
      className={className}
      style={{ width: pageWidth, height: pageHeight }}
      onMouseDown={(event) => {
        // 双击反查不走浏览器默认选词，拦截 detail>=2 的按下即可保留第一次按下的拖选起点
        if (event.detail >= 2)
          event.preventDefault()
      }}
      onDoubleClick={(event) => {
        const target = event.target
        // 只在命中文字时反查；空白与图片区域保持静默
        if (!(target instanceof HTMLElement) || !target.closest('.textLayer span'))
          return
        const canvas = canvasRef.current
        if (!canvas)
          return
        const rect = canvas.getBoundingClientRect()
        if (rect.width < 1 || rect.height < 1)
          return
        onSynctexEdit?.({
          pageNumber,
          x: (event.clientX - rect.left) / scale,
          y: (event.clientY - rect.top) / scale,
        })
      }}
    >
      {nearViewport && baseViewport
        ? (
            <div className="relative flex-none" style={{ width: pageWidth, height: pageHeight }}>
              <canvas
                ref={canvasRef}
                className="block"
                style={{ width: pageWidth, height: pageHeight }}
                aria-label={`PDF 第 ${pageNumber} 页`}
              />
              <div
                className="absolute top-0 left-0"
                style={{
                  width: baseViewport.width * renderScale,
                  height: baseViewport.height * renderScale,
                  transformOrigin: 'top left',
                  transform: `scale(${scale / renderScale})`,
                }}
              >
                <div ref={textLayerRef} className="textLayer" />
              </div>
            </div>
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

import { cn } from '@renderer/lib/cn'
import { type DragEventHandler, type HTMLAttributes, type KeyboardEventHandler, type PointerEventHandler, type Ref, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'

/**
 * @description Mermaid 舞台的视图操作句柄。
 */
export interface MermaidStageHandle {
  // 重置到原始比例并居中。
  reset: () => void
  // 按当前视口适应并居中。
  fit: () => void
  // 放大图表。
  zoomIn: () => void
  // 缩小图表。
  zoomOut: () => void
}

interface MermaidStageProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'onLostPointerCapture' | 'onPointerCancel' | 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onWheel' | 'style'> {
  // 已渲染的 Mermaid SVG。
  svg: string
  // width 按容器宽度适配，contain 将整图放入视口。
  fitMode: 'width' | 'contain'
  // 允许开始平移的区域。
  panMode?: 'all' | 'background'
  // 手动调整后是否在 SVG 更新时保持当前位置和比例。
  preserveViewOnChange?: boolean
  // 舞台外框样式。
  className?: string
  // SVG 宿主元素样式。
  contentClassName?: string
  // SVG 宿主元素引用。
  svgRef?: Ref<HTMLDivElement>
  // SVG 内容的指针按下回调。
  onSvgPointerDown?: PointerEventHandler<HTMLDivElement>
  // SVG 内容的键盘回调。
  onSvgKeyDown?: KeyboardEventHandler<HTMLDivElement>
  // SVG 内容的原生拖动回调。
  onSvgDragStart?: DragEventHandler<HTMLDivElement>
  // 缩放比例变化回调。
  onScaleChange?: (scale: number) => void
  // 视图操作句柄引用。
  ref?: Ref<MermaidStageHandle>
}

interface View {
  scale: number
  x: number
  y: number
}

interface PointerDrag {
  pointerId: number
  x: number
  y: number
}

// 缩放倍率钳制范围。
const SCALE_MIN = 0.1
const SCALE_MAX = 8
const ZOOM_STEP = 1.2

/**
 * @description 读取 Mermaid SVG 的原始像素尺寸。
 * @param svg 已渲染的 Mermaid SVG。
 * @returns SVG 像素宽高；无有效尺寸信息时返回 null。
 */
function readSvgSize(svg: string): { width: number, height: number } | null {
  const openTag = /<svg\b[^>]*>/.exec(svg)?.[0]
  if (!openTag)
    return null
  const attributes = new Map<string, string>()
  for (const [, name, value] of openTag.matchAll(/\s([\w:-]+)="([^"]*)"/g))
    attributes.set(name, value)
  const width = Number(attributes.get('width'))
  const height = Number(attributes.get('height'))
  if (width > 0 && height > 0)
    return { width, height }
  const viewBox = (attributes.get('viewBox') ?? '').split(/[\s,]+/).map(Number)
  if (viewBox.length !== 4 || viewBox[2] <= 0 || viewBox[3] <= 0)
    return null
  return { width: viewBox[2], height: viewBox[3] }
}

export default function MermaidStage({
  svg,
  fitMode,
  panMode = 'all',
  preserveViewOnChange = false,
  className,
  contentClassName,
  svgRef,
  onSvgPointerDown,
  onSvgKeyDown,
  onSvgDragStart,
  onScaleChange,
  ref,
  ...props
}: MermaidStageProps) {
  const boxRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const size = useMemo(() => readSvgSize(svg), [svg])
  const viewRef = useRef<View>({ scale: 1, x: 0, y: 0 })
  const dragRef = useRef<PointerDrag | null>(null)
  const adjustedRef = useRef(false)
  const [dragging, setDragging] = useState(false)

  const writeView = useCallback((view: View) => {
    const previousScale = viewRef.current.scale
    viewRef.current = view
    const content = contentRef.current
    if (content)
      content.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`
    const box = boxRef.current
    if (fitMode === 'width' && size && box)
      box.style.height = `${size.height * view.scale}px`
    if (view.scale !== previousScale)
      onScaleChange?.(view.scale)
  }, [fitMode, onScaleChange, size])

  const applyFit = useCallback((force = false) => {
    if (adjustedRef.current && !force)
      return
    const box = boxRef.current
    const width = box?.clientWidth ?? 0
    const height = box?.clientHeight ?? 0
    if (!size || width <= 0 || (fitMode === 'contain' && height <= 0))
      return
    const scale = Math.min(1, width / size.width, fitMode === 'contain'
      ? height / size.height
      : Number.POSITIVE_INFINITY)
    adjustedRef.current = false
    writeView({
      scale,
      x: (width - size.width * scale) / 2,
      y: fitMode === 'contain'
        ? (height - size.height * scale) / 2
        : 0,
    })
  }, [fitMode, size, writeView])

  const zoomTo = useCallback((requestedScale: number, anchorX: number, anchorY: number) => {
    const current = viewRef.current
    const scale = Math.min(SCALE_MAX, Math.max(SCALE_MIN, requestedScale))
    if (scale === current.scale)
      return
    adjustedRef.current = true
    const ratio = scale / current.scale
    writeView({
      scale,
      x: anchorX - (anchorX - current.x) * ratio,
      y: anchorY - (anchorY - current.y) * ratio,
    })
  }, [writeView])

  const zoomBy = useCallback((factor: number) => {
    const box = boxRef.current
    if (!box)
      return
    zoomTo(viewRef.current.scale * factor, box.clientWidth / 2, box.clientHeight / 2)
  }, [zoomTo])

  const zoomIn = useCallback(() => zoomBy(ZOOM_STEP), [zoomBy])
  const zoomOut = useCallback(() => zoomBy(1 / ZOOM_STEP), [zoomBy])

  useImperativeHandle(ref, () => ({
    reset: () => {
      const box = boxRef.current
      if (!box)
        return
      const width = box.clientWidth
      const height = box.clientHeight
      adjustedRef.current = true
      const x = size
        ? Math.max(0, (width - size.width) / 2)
        : 0
      const y = fitMode === 'contain' && size
        ? Math.max(0, (height - size.height) / 2)
        : 0
      writeView({
        scale: 1,
        x,
        y,
      })
    },
    fit: () => applyFit(true),
    zoomIn,
    zoomOut,
  }), [
    applyFit,
    fitMode,
    size,
    writeView,
    zoomIn,
    zoomOut,
  ])

  useLayoutEffect(() => {
    applyFit(!preserveViewOnChange)
  }, [applyFit, preserveViewOnChange, svg])

  useLayoutEffect(() => {
    const box = boxRef.current
    if (!box)
      return
    const observer = new ResizeObserver(() => applyFit())
    observer.observe(box)
    return () => observer.disconnect()
  }, [applyFit])

  useEffect(() => {
    const box = boxRef.current
    if (!box)
      return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const rect = box.getBoundingClientRect()
      const scale = viewRef.current.scale * Math.exp(-event.deltaY * 0.0015)
      zoomTo(scale, event.clientX - rect.left, event.clientY - rect.top)
    }
    box.addEventListener('wheel', onWheel, { passive: false })
    return () => box.removeEventListener('wheel', onWheel)
  }, [zoomTo])

  return (
    <div
      {...props}
      ref={boxRef}
      data-dragging={dragging}
      className={cn('relative touch-none overflow-hidden select-none', dragging ? 'cursor-grabbing' : 'cursor-grab', className)}
      onPointerDown={(event) => {
        if (event.button !== 0 || event.defaultPrevented)
          return
        if (!(event.target instanceof Element))
          return
        if (event.target.closest('button'))
          return
        if (panMode === 'background' && event.target.closest('g.mindmap-node'))
          return
        dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
        setDragging(true)
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current
        if (!drag || drag.pointerId !== event.pointerId)
          return
        const deltaX = event.clientX - drag.x
        const deltaY = event.clientY - drag.y
        if (deltaX === 0 && deltaY === 0)
          return
        adjustedRef.current = true
        const current = viewRef.current
        writeView({ ...current, x: current.x + deltaX, y: current.y + deltaY })
        dragRef.current = { pointerId: drag.pointerId, x: event.clientX, y: event.clientY }
      }}
      onPointerUp={(event) => {
        const drag = dragRef.current
        if (!drag || drag.pointerId !== event.pointerId)
          return
        dragRef.current = null
        setDragging(false)
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          event.currentTarget.releasePointerCapture(event.pointerId)
      }}
      onPointerCancel={() => {
        dragRef.current = null
        setDragging(false)
      }}
      onLostPointerCapture={(event) => {
        if (dragRef.current?.pointerId !== event.pointerId)
          return
        dragRef.current = null
        setDragging(false)
      }}
    >
      <div
        ref={(element) => {
          contentRef.current = element
          if (typeof svgRef === 'function')
            svgRef(element)
          else if (svgRef)
            svgRef.current = element
        }}
        className={cn('absolute top-0 left-0 origin-top-left [&_svg]:block', contentClassName)}
        onPointerDown={onSvgPointerDown}
        onKeyDown={onSvgKeyDown}
        onDragStart={onSvgDragStart}
        // Mermaid 输出经内置 DOMPurify 清洗（securityLevel strict），仅来自附件源码。
        // eslint-disable-next-line react/dom-no-dangerously-set-innerhtml
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </div>
  )
}

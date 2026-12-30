import { Response } from '@renderer/features/agent/components/ai/response'
import { cn } from '@renderer/lib/cn'
import { streamingResponse as skin } from '@renderer/themes/parts/agent'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'

const CHARACTER_MS = 14
const MAX_LAG_MS = 240
const FINISH_MS = 180
const PAINT_INTERVAL_MS = 32
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

function findTextEdge(node: Node): { rect: DOMRect, rtl: boolean } | null | undefined {
  if (node instanceof Text) {
    const end = node.data.trimEnd().length
    if (!end || !node.parentElement)
      return undefined
    const segment = graphemes.segment(node.data).containing(end - 1)
    const range = document.createRange()
    range.setStart(node, segment?.index ?? end - 1)
    range.setEnd(node, end)
    const rect = range.getBoundingClientRect()
    if (!rect.width || !rect.height)
      return null
    const codeBody = node.parentElement.closest('[data-streamdown="code-block-body"]')
    if (codeBody) {
      const bounds = codeBody.getBoundingClientRect()
      if (rect.right <= bounds.left || rect.left >= bounds.right || rect.bottom <= bounds.top || rect.top >= bounds.bottom)
        return null
    }
    return { rect, rtl: getComputedStyle(node.parentElement).direction === 'rtl' }
  }
  if (!(node instanceof Element))
    return undefined
  if (node.matches('button:not([data-streamdown="link"]), [role="button"]:not([data-streamdown="link"]), [aria-hidden="true"], [hidden], script, style, annotation, [data-streamdown="code-block-header"], [data-streamdown="code-block-actions"]'))
    return undefined
  // 公式和图表作为整体显示，内部的文字节点不能表示正文末尾。
  if (node.matches('.katex, .katex-display, svg, img, hr, [data-streamdown="mermaid-block"], [data-streamdown="mermaid"]'))
    return null
  for (let child = node.lastChild; child; child = child.previousSibling) {
    const edge = findTextEdge(child)
    if (edge !== undefined)
      return edge
  }
  return undefined
}

// 不把 UTF-16 代理对拆开显示，避免流式过程中出现替换字符。
function visibleBoundary(text: string, progress: number): number {
  const end = Math.min(text.length, Math.floor(progress))
  const previous = text.charCodeAt(end - 1)
  return previous >= 0xD800 && previous <= 0xDBFF
    ? end - 1
    : end
}

export function StreamingResponse({
  text,
  className,
  streaming,
  interrupted,
}: {
  text: string
  className?: string
  streaming: boolean
  interrupted: boolean
}) {
  const initialLength = streaming && !interrupted
    ? 0
    : text.length
  const [visibleLength, setVisibleLength] = useState(initialLength)
  const [revealing, setRevealing] = useState(streaming && !interrupted)
  const animationRef = useRef({
    progress: initialLength,
    previousText: text,
    wasStreaming: streaming,
    finishAt: null as number | null,
    lastTick: null as number | null,
    lastPaint: 0,
  })
  const containerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const caretRef = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => {
    const animation = animationRef.current
    const previouslyStreaming = animation.wasStreaming
    animation.wasStreaming = streaming
    if (!text.startsWith(animation.previousText)) {
      animation.progress = streaming && !interrupted
        ? 0
        : text.length
      setVisibleLength(animation.progress)
      animation.finishAt = null
      animation.lastTick = null
    }
    animation.previousText = text

    const reduceMotion = document.documentElement.dataset.motion === 'reduce'
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (interrupted || reduceMotion || (!streaming && !previouslyStreaming && animation.finishAt === null)) {
      animation.progress = text.length
      animation.finishAt = null
      animation.lastTick = null
      setVisibleLength(text.length)
      setRevealing(false)
      return
    }

    const now = performance.now()
    if (streaming)
      animation.finishAt = null
    else if (animation.finishAt === null)
      animation.finishAt = now + FINISH_MS
    if (animation.progress >= text.length) {
      setVisibleLength(text.length)
      setRevealing(streaming)
      animation.lastTick = null
      if (!streaming)
        animation.finishAt = null
      return
    }

    setRevealing(true)
    animation.lastTick ??= now
    let frame: number
    const tick = (time: number) => {
      const previous = animation.lastTick ?? time
      const remaining = text.length - animation.progress
      // 大片段加快显示，结束阶段在有限时间内补齐，避免光标停留过久。
      const budget = streaming
        ? MAX_LAG_MS
        : Math.max(1, (animation.finishAt ?? time) - previous)
      animation.progress = Math.min(text.length, animation.progress + Math.max(0, time - previous) * Math.max(1 / CHARACTER_MS, remaining / budget))
      if (!streaming && time >= (animation.finishAt ?? time))
        animation.progress = text.length
      animation.lastTick = time
      const complete = animation.progress >= text.length
      if (complete || time - animation.lastPaint >= PAINT_INTERVAL_MS) {
        setVisibleLength(complete
          ? text.length
          : visibleBoundary(text, animation.progress))
        animation.lastPaint = time
      }
      if (complete) {
        animation.lastTick = null
        if (!streaming) {
          animation.finishAt = null
          setRevealing(false)
        }
      }
      else {
        frame = requestAnimationFrame(tick)
      }
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [text, streaming, interrupted])

  const visibleText = interrupted || (!streaming && !revealing)
    ? text
    : text.slice(0, visibleLength)
  const showCaret = !interrupted && (streaming || (revealing && visibleLength < text.length))
  const positionCaret = useCallback(() => {
    const outer = containerRef.current
    const body = contentRef.current
    const marker = caretRef.current
    if (!outer || !body || !marker)
      return
    const edge = findTextEdge(body)
    if (!edge) {
      marker.style.visibility = 'hidden'
      return
    }
    const bounds = outer.getBoundingClientRect()
    const x = edge.rtl
      ? edge.rect.left - bounds.left - marker.offsetWidth
      : edge.rect.right - bounds.left
    const y = edge.rect.top - bounds.top + (edge.rect.height - marker.offsetHeight) / 2
    marker.style.transform = `translate(${Math.max(0, Math.min(x, bounds.width - marker.offsetWidth))}px, ${y}px)`
    marker.style.visibility = 'visible'
  }, [])

  useLayoutEffect(positionCaret, [positionCaret, visibleText, showCaret])
  useLayoutEffect(() => {
    const body = contentRef.current
    if (!showCaret || !body)
      return
    let frame = 0
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(positionCaret)
    }
    const resize = new ResizeObserver(schedule)
    const mutations = new MutationObserver(schedule)
    resize.observe(body)
    mutations.observe(body, { subtree: true, childList: true, characterData: true })
    body.addEventListener('scroll', schedule, true)
    window.addEventListener('resize', schedule)
    document.fonts.addEventListener('loadingdone', schedule)
    return () => {
      cancelAnimationFrame(frame)
      resize.disconnect()
      mutations.disconnect()
      body.removeEventListener('scroll', schedule, true)
      window.removeEventListener('resize', schedule)
      document.fonts.removeEventListener('loadingdone', schedule)
    }
  }, [positionCaret, showCaret])

  return (
    <div ref={containerRef} className="relative min-w-0">
      <div ref={contentRef}>
        <Response className={className} mode={showCaret ? 'streaming' : 'static'}>{visibleText}</Response>
      </div>
      {showCaret && (
        <span
          ref={caretRef}
          aria-hidden="true"
          className={cn('pointer-events-none absolute top-0 left-0 h-3.5 w-0.5', skin.spanAnimatePulse)}
          style={{ visibility: 'hidden' }}
        />
      )}
    </div>
  )
}

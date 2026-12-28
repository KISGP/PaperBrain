import { MarkdownCardInput } from '@renderer/features/markdown/components/MarkdownCardInput'
import { WhiteboardActionsContext } from '@renderer/features/whiteboard/context'
import { colorValue } from '@renderer/features/whiteboard/lib/colors'
import { CARD_SUMMARY_MAX_ZOOM, MIN_TEXT_HEIGHT, MIN_TEXT_WIDTH, SIDE_NAMES, WHITEBOARD_MARKDOWN_CLASS } from '@renderer/features/whiteboard/lib/constants'
import { getHandlePosition, getNearestCardSide } from '@renderer/features/whiteboard/lib/geometry'
import { type CanvasSide, type WhiteboardNode } from '@renderer/features/whiteboard/types'
import { cn } from '@renderer/lib/cn'
import { logger } from '@renderer/lib/logger'
import { pastedImageUrl } from '@shared/lib/pbimg'
import { Handle, type NodeProps, NodeResizer, useViewportStore } from '@xyflow/react'
import { type CSSProperties, use, useEffect, useRef, useState } from 'react'

const cardVisibilityCallbacks = new WeakMap<Element, (visible: boolean) => void>()
let cardVisibilityObserver: IntersectionObserver | null = null

/**
 * @description 共享观察白板卡片与视口的相交状态。
 * @param element 卡片根元素。
 * @param onChange 可视状态变化回调。
 * @returns 停止观察卡片的函数。
 */
function observeCardVisibility(element: Element, onChange: (visible: boolean) => void): () => void {
  cardVisibilityObserver ??= new IntersectionObserver((entries) => {
    for (const entry of entries)
      cardVisibilityCallbacks.get(entry.target)?.(entry.isIntersecting)
  })
  cardVisibilityCallbacks.set(element, onChange)
  cardVisibilityObserver.observe(element)
  return () => {
    cardVisibilityObserver?.unobserve(element)
    cardVisibilityCallbacks.delete(element)
  }
}

function WhiteboardCardSummary() {
  return (
    <div className="pointer-events-none flex h-full flex-col justify-center gap-[0.7rem] p-4 [&>span]:h-[0.45rem] [&>span]:rounded-full [&>span]:bg-[color-mix(in_srgb,var(--color-muted)_16%,transparent)]" aria-hidden="true">
      <span className="w-2/5" />
      <span className="w-3/4" />
      <span className="w-1/2" />
    </div>
  )
}

function CardControls({ id, selected, hoveredSide, image = false }: { id: string, selected: boolean, hoveredSide: CanvasSide | null, image?: boolean }) {
  const actions = use(WhiteboardActionsContext)!
  return (
    <>
      <NodeResizer
        isVisible={selected}
        keepAspectRatio={image}
        minWidth={image ? 1 : MIN_TEXT_WIDTH}
        minHeight={image ? 1 : MIN_TEXT_HEIGHT}
        color="var(--color-accent)"
        handleClassName="pb-whiteboard-resize-handle"
        lineClassName="pb-whiteboard-resize-line"
        onResizeStart={(event, params) => actions.resizeStart(id, event, params)}
        onResize={(event, params) => actions.resize(id, event, params)}
        onResizeEnd={() => actions.resizeEnd(id)}
      />
      {SIDE_NAMES.map(side => (
        <Handle
          key={side}
          id={side}
          type="source"
          position={getHandlePosition(side)}
          className="pb-whiteboard-handle"
          data-visible={hoveredSide === side}
          aria-label="创建或连接卡片"
        />
      ))}
    </>
  )
}

export function WhiteboardImage({ id, selected, data }: NodeProps<WhiteboardNode>) {
  const actions = use(WhiteboardActionsContext)!
  const [hoveredSide, setHoveredSide] = useState<CanvasSide | null>(null)
  const [failed, setFailed] = useState(false)
  const border = data.borderStyle ?? 'none'
  return (
    <div
      className="pb-whiteboard-card relative size-full cursor-grab active:cursor-grabbing"
      style={{
        '--pb-whiteboard-card-border-width': '0px',
        'outline': selected
          ? '2px solid var(--color-accent)'
          : `1px ${border} ${colorValue(data.color) ?? 'var(--color-hairline)'}`,
      } as CSSProperties}
      onPointerMove={(event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        const { side, distance } = getNearestCardSide(rect, event.clientX, event.clientY)
        setHoveredSide(distance <= Math.min(24, rect.width / 5, rect.height / 5)
          ? side
          : null)
      }}
      onPointerLeave={() => setHoveredSide(null)}
    >
      <CardControls id={id} selected={selected} hoveredSide={hoveredSide} image />
      {failed
        ? <div className="grid size-full place-items-center overflow-hidden bg-panel text-xs text-muted">图片无法加载</div>
        : (
            <img
              src={pastedImageUrl(actions.paperId, data.file!)}
              alt="白板图片"
              draggable={false}
              className="pointer-events-none size-full object-contain select-none"
              onError={() => {
                logger().warn('[canvas] 图片加载失败', data.file)
                setFailed(true)
              }}
            />
          )}
    </div>
  )
}

export function WhiteboardCard({ id, data, selected }: NodeProps<WhiteboardNode>) {
  const actions = use(WhiteboardActionsContext)!
  const [hoveredSide, setHoveredSide] = useState<CanvasSide | null>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const initialFocusRef = useRef<{ clientX: number, clientY: number, scrollTop: number } | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const pointerStartRef = useRef<{ pointerId: number, x: number, y: number } | null>(null)
  const pointerMovedRef = useRef(false)
  const pointerCleanupRef = useRef<(() => void) | null>(null)
  const [inViewport, setInViewport] = useState(actions.editingId === null)
  const [hasEdited, setHasEdited] = useState(false)
  const active = actions.activeCardId === id
  const editing = actions.editingId === id
  const expanded = actions.expandedCardId === id
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded
  const summary = useViewportStore(state => state.transform[2] <= CARD_SUMMARY_MAX_ZOOM)
  if (editing && !hasEdited)
    setHasEdited(true)
  useEffect(() => {
    if (editing)
      actions.retainCardEditors()
  }, [actions, editing])
  const tint = colorValue(data.color)
  const borderStyle = data.borderStyle ?? 'solid'
  const cardShadowClass = selected
    ? active
      ? 'shadow-[0_0_0_2px_var(--pb-whiteboard-card-highlight-color),var(--shadow-pb-float)]'
      : 'shadow-[0_0_0_1px_var(--pb-whiteboard-card-highlight-color),var(--shadow-pb-float)]'
    : active
      ? 'shadow-[0_0_0_2px_var(--color-accent),var(--shadow-pb-float)]'
      : 'shadow-pb-float'
  const tintStyle = {
    '--pb-whiteboard-card-border-width': '1px',
    '--pb-whiteboard-card-highlight-color': tint ?? 'var(--color-hairline)',
    'borderColor': borderStyle === 'none'
      ? 'transparent'
      : tint,
    'backgroundColor': tint
      ? `color-mix(in srgb, ${tint} 14%, var(--color-panel))`
      : undefined,
  } as CSSProperties
  useEffect(() => () => pointerCleanupRef.current?.(), [])
  useEffect(() => {
    const element = cardRef.current
    if (!element)
      return
    return observeCardVisibility(element, setInViewport)
  }, [])
  useEffect(() => {
    const element = scrollRef.current
    if (!element || !active || summary || !data.text.trim())
      return

    const scrollCard = (event: WheelEvent) => {
      if (event.ctrlKey)
        return
      const horizontal = event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)
      const delta = horizontal
        ? event.deltaX || event.deltaY
        : event.deltaY
      let target = event.target instanceof HTMLElement
        ? event.target
        : element
      while (element.contains(target)) {
        const offset = horizontal ? target.scrollLeft : target.scrollTop
        const limit = horizontal
          ? target.scrollWidth - target.clientWidth
          : target.scrollHeight - target.clientHeight
        if ((delta < 0 && offset > 0) || (delta > 0 && offset < limit - 1)) {
          const style = getComputedStyle(target)
          const overflow = horizontal ? style.overflowX : style.overflowY
          if (overflow === 'scroll' || overflow === 'auto') {
            event.stopPropagation()
            return
          }
        }
        if (target === element || !target.parentElement)
          return
        target = target.parentElement
      }
    }

    element.addEventListener('wheel', scrollCard, { passive: true })
    return () => element.removeEventListener('wheel', scrollCard)
  }, [active, data.text, summary])
  return (
    <div
      ref={cardRef}
      className={cn(
        'pb-whiteboard-card relative box-border size-full rounded-xl border border-hairline bg-panel text-text',
        'data-[border-style=dashed]:border-dashed data-[border-style=none]:border-solid data-[border-style=solid]:border-solid',
        editing ? 'cursor-text' : 'cursor-grab active:cursor-grabbing',
        cardShadowClass,
      )}
      data-active={active}
      data-border-style={borderStyle}
      style={tintStyle}
      onPointerDown={(event) => {
        if (expanded || !event.isPrimary || event.button !== 0)
          return
        pointerCleanupRef.current?.()
        pointerStartRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
        pointerMovedRef.current = false
        const trackMove = (pointerEvent: PointerEvent) => {
          const start = pointerStartRef.current
          if (start?.pointerId === pointerEvent.pointerId && Math.hypot(pointerEvent.clientX - start.x, pointerEvent.clientY - start.y) > 4)
            pointerMovedRef.current = true
        }
        const stopTracking = (pointerEvent: PointerEvent) => {
          if (pointerStartRef.current?.pointerId !== pointerEvent.pointerId)
            return
          if (pointerEvent.type === 'pointercancel')
            pointerMovedRef.current = false
          pointerStartRef.current = null
          window.removeEventListener('pointermove', trackMove, true)
          window.removeEventListener('pointerup', stopTracking, true)
          window.removeEventListener('pointercancel', stopTracking, true)
          pointerCleanupRef.current = null
        }
        pointerCleanupRef.current = () => {
          window.removeEventListener('pointermove', trackMove, true)
          window.removeEventListener('pointerup', stopTracking, true)
          window.removeEventListener('pointercancel', stopTracking, true)
          pointerStartRef.current = null
        }
        window.addEventListener('pointermove', trackMove, true)
        window.addEventListener('pointerup', stopTracking, true)
        window.addEventListener('pointercancel', stopTracking, true)
      }}
      onClick={(event) => {
        if (expanded)
          return
        const dragged = pointerMovedRef.current
        pointerMovedRef.current = false
        if (!selected || editing || dragged)
          return
        if (event.target instanceof Element && event.target.closest('a, button, input, textarea, [contenteditable="true"], .react-flow__handle, .react-flow__resize-control'))
          return
        const preview = event.currentTarget.querySelector<HTMLElement>('.pb-whiteboard-card-editor-scroll')
        initialFocusRef.current = {
          clientX: event.clientX,
          clientY: event.clientY,
          scrollTop: preview?.scrollTop ?? 0,
        }
        actions.beginEdit(id)
      }}
      onPointerMove={(event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        const { side, distance } = getNearestCardSide(rect, event.clientX, event.clientY)
        const edgeThreshold = Math.min(24, Math.min(rect.width, rect.height) / 5)
        const nextSide = distance <= edgeThreshold
          ? side
          : null
        setHoveredSide((current) => {
          if (current === nextSide)
            return current
          return nextSide
        })
      }}
      onPointerLeave={() => setHoveredSide(null)}
      title={selected ? '单击编辑文本' : '单击选中卡片，再次单击编辑'}
    >
      <CardControls id={id} selected={selected} hoveredSide={hoveredSide} />
      {inViewport && summary && !editing && <WhiteboardCardSummary />}
      {(inViewport || editing || hasEdited) && (
        <div
          ref={scrollRef}
          className={cn(
            'h-full min-h-0 overflow-hidden',
            inViewport && (!summary || editing)
              ? ''
              : 'hidden',
            editing && 'nodrag nopan nowheel',
          )}
          onBlur={(event) => {
            const container = event.currentTarget
            const next = event.relatedTarget
            if (expanded || container.contains(next))
              return
            if (next instanceof Element && next.closest('[data-whiteboard-expand-card]')?.getAttribute('data-whiteboard-expand-card') === id)
              return
            queueMicrotask(() => {
              if (expandedRef.current || container.contains(document.activeElement))
                return
              initialFocusRef.current = null
              actions.endEdit(id)
            })
          }}
        >
          <MarkdownCardInput
            value={actions.getText(id, data.text)}
            paperId={actions.paperId}
            documentName={actions.fileName}
            cardId={id}
            editable={editing}
            expanded={expanded}
            overlayHost={actions.editorOverlayHost}
            onCollapse={() => actions.collapseCard(id)}
            initialFocus={initialFocusRef.current ?? undefined}
            className={`pb-whiteboard-card-editor-scroll h-full min-h-0 overflow-y-auto overscroll-contain ${editing ? 'nodrag nopan nowheel' : ''}`}
            contentClassName={`min-h-full px-4 py-3 text-sm leading-6 ${WHITEBOARD_MARKDOWN_CLASS}`}
            onChange={markdown => actions.changeText(id, markdown)}
          />
        </div>
      )}
    </div>
  )
}
